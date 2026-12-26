import { many, type VarFieldMsg } from '../../../protodefs/messages';
import type { OperationGraph, OperationGraphNode } from '../types';
import { findOperationGraphNode } from '../operationGraph';
import { isRecordValue } from '../graphBoundary';
import {
  diagnosticResult,
  editFailure,
  editSuccess,
  mutableGraph,
  type MutableGraph,
  type OperationGraphEditDiagnostic,
  type OperationGraphEditResult,
} from './core';

/** Scalar fields exposed by operation stages. Nested operation_node fields are intentionally excluded. */
export type OperationGraphParameterField =
  | 'texture'
  | 'texture_red'
  | 'texture_blue'
  | 'adjust_black'
  | 'adjust_offset'
  | 'adjust_gamma'
  | 'rotation'
  | 'translate_u'
  | 'translate_v'
  | 'scale_uv'
  | 'flip_u'
  | 'flip_v'
  | 'groups'
  | 'select'
  | 'dest_tl'
  | 'dest_tr'
  | 'dest_bl';

export interface OperationGraphParameterAddress {
  readonly field: OperationGraphParameterField;
  /** Required for a select field because it is a repeated Many<VarFieldMsg>. */
  readonly index?: number;
}

export type OperationGraphParameterValue =
  | {
    readonly mode: 'literal';
    readonly value: string | number | boolean;
    /** Defaults to true: variable-backed fields update their declaration and keep the reference. */
    readonly preserveVariable?: boolean;
  }
  | {
    readonly mode: 'variable';
    readonly name: string;
  };

export interface SetOperationGraphParameterRequest {
  readonly nodeId: string;
  readonly address: OperationGraphParameterAddress;
  readonly value: OperationGraphParameterValue;
}

const VAR_FIELD_KEYS = ['string', 'bool', 'float', 'double', 'uint32', 'uint64', 'sint32', 'sint64'] as const;
export type OperationGraphVarFieldScalarKey = typeof VAR_FIELD_KEYS[number];

export function operationGraphVarFieldScalarKey(
  field: VarFieldMsg | undefined,
): OperationGraphVarFieldScalarKey | undefined {
  if (!field) return undefined;
  return VAR_FIELD_KEYS.find((key) => field[key] !== undefined);
}

interface ParameterLocation {
  readonly field?: VarFieldMsg;
  readonly write: (field: VarFieldMsg) => void;
}

function parameterLocation(
  node: OperationGraphNode,
  address: OperationGraphParameterAddress,
): ParameterLocation | OperationGraphEditDiagnostic {
  const field = address.field;
  const isSelectArray = node.kind === 'select' && field === 'select';
  if (isSelectArray) {
    if (!Number.isInteger(address.index) || (address.index ?? -1) < 0) {
      return { code: 'invalid-parameter', severity: 'error', message: 'A select parameter requires a non-negative integer index.', nodeId: node.id };
    }
    const stage = node.raw.stage?.select;
    if (!stage) return { code: 'invalid-stage', severity: 'error', message: `${node.label} has no select stage.`, nodeId: node.id };
    const prior = stage.select;
    const fields = many(prior);
    const index = address.index as number;
    if (index >= fields.length && !(prior === undefined && index === 0)) {
      return { code: 'invalid-parameter', severity: 'error', message: `Select parameter index ${index} does not exist.`, nodeId: node.id };
    }
    const existing = fields[index];
    if (existing !== undefined && !isRecordValue(existing)) {
      return { code: 'invalid-parameter', severity: 'error', message: `Select parameter ${index} is not a variable field.`, nodeId: node.id };
    }
    return {
      field: existing,
      write: (next) => {
        if (Array.isArray(prior)) {
          const replacement = prior.map((entry, entryIndex) => entryIndex === index ? next : entry);
          stage.select = replacement;
        } else {
          // Undefined and singleton fields both become a singleton, keeping the compact proto shape.
          stage.select = next;
        }
      },
    };
  }
  if (address.index !== undefined) {
    return { code: 'invalid-parameter', severity: 'error', message: `${field} is not an indexed parameter.`, nodeId: node.id };
  }

  const stage = node.raw.stage;
  const record = isRecordValue(stage) ? stage[node.kind] : undefined;
  if (!isRecordValue(record)) return { code: 'invalid-stage', severity: 'error', message: `${node.label} has no authored stage.`, nodeId: node.id };
  const existingValue = record[field];
  if (existingValue !== undefined && !isRecordValue(existingValue)) {
    return { code: 'invalid-parameter', severity: 'error', message: `${field} is not a variable field.`, nodeId: node.id };
  }
  return {
    field: existingValue as VarFieldMsg | undefined,
    write: (next) => { record[field] = next; },
  };
}

function literalParameterField(
  existing: VarFieldMsg | undefined,
  value: string | number | boolean,
): VarFieldMsg {
  const next: VarFieldMsg = existing ? structuredClone(existing) : {};
  for (const key of VAR_FIELD_KEYS) delete next[key];
  delete next.variable;
  let key = operationGraphVarFieldScalarKey(existing) ?? 'string';
  // An unlinked variable can hold a range such as "0 360", which only a string field can carry.
  if (existing?.variable && key !== 'bool' && !Number.isFinite(Number(value))) key = 'string';
  switch (key) {
    case 'float':
    case 'double':
    case 'uint32':
    case 'uint64':
    case 'sint32':
    case 'sint64': {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) throw new TypeError(`Operation parameter ${key} requires a finite number.`);
      next[key] = numeric;
      break;
    }
    case 'bool':
      next.bool = typeof value === 'boolean' ? value : value === 'true' || value === '1';
      break;
    case 'string':
      next.string = String(value);
      break;
  }
  return next;
}

function writeOperationVariable(graph: MutableGraph, name: string, value: string): OperationGraphEditDiagnostic | undefined {
  const header = graph.operationSnapshot?.header;
  const matches = many(header?.variables).filter((variable) => variable.name === name);
  if (!header || matches.length === 0) return { code: 'unresolved-variable', severity: 'error', message: `Variable “${name}” is not declared in the operation snapshot.` };
  if (matches.length > 1) return { code: 'ambiguous-variable', severity: 'error', message: `Variable “${name}” is declared more than once in the operation header.` };
  const written = { ...matches[0], value };
  header.variables = Array.isArray(header.variables)
    ? header.variables.map((variable) => variable.name === name ? written : variable)
    : written;
  return undefined;
}

/** Set one authored scalar stage parameter while preserving unknown fields and variable semantics. */
export function setOperationGraphParameter(
  graph: OperationGraph,
  request: SetOperationGraphParameterRequest,
): OperationGraphEditResult<undefined> {
  const mutable = mutableGraph(graph);
  const node = findOperationGraphNode(mutable, request.nodeId);
  if (!node) return editFailure(graph, 'missing-node', `Node ${request.nodeId} does not exist.`, request.nodeId);
  if (node.kind === 'output' || node.locked) return editFailure(graph, 'locked-node', `${node.label} is locked and cannot be edited in place.`, node.id);
  const location = parameterLocation(node, request.address);
  if ('code' in location) return diagnosticResult(graph, location);

  if (request.value.mode === 'literal' && location.field?.variable && request.value.preserveVariable !== false) {
    const diagnostic = writeOperationVariable(mutable, location.field.variable, String(request.value.value));
    if (diagnostic) return diagnosticResult(graph, { ...diagnostic, nodeId: node.id });
    return editSuccess(mutable, undefined);
  }

  let nextField: VarFieldMsg;
  if (request.value.mode === 'literal') {
    nextField = literalParameterField(location.field, request.value.value);
  } else {
    const name = request.value.name.trim();
    if (!name) return editFailure(graph, 'invalid-parameter', 'A variable-backed parameter requires a non-empty variable name.', node.id);
    nextField = {
      ...(location.field ? structuredClone(location.field) : {}),
      variable: name,
    };
  }
  location.write(nextField);
  return editSuccess(mutable, undefined);
}
