import type { TextureMetadata } from '../data/types';
import type { ProtoDefKitBundle } from '../protodefs/types';
import type { ExportOptions } from '../export/bundle';
import type { ExportTextureKind } from '../export/plan';

export interface ExportItem {
  ref: string;
  kind: ExportTextureKind;
  output: string;
  size?: { width: number; height: number };
}

export interface ExportDefinitionsContext {
  kitId: number | null;
  isImported: boolean;
  builtInKits: { defindex: number; name: string }[];
  loadKitBundle: () => Promise<ProtoDefKitBundle | null>;
  packageFiles: () => Promise<{ files: { path: string; data: Uint8Array }[]; failed: string[] }>;
  packageFileCount: number;
  packageMounted: boolean;
  unresolvedTextureRefs: string[];
  materialFiles: (overrides: readonly string[]) => Promise<{
    files: { path: string; data: Uint8Array }[];
    missing: string[];
    repaired: string[];
    /** Textures the package holds but that could not be read. */
    failed: string[];
  }>;
}

export interface WarpaintExportInputs extends Omit<ExportOptions, 'requiresDefinitionBypass'> {
  items: ExportItem[];
  textureMetadata?: Record<string, TextureMetadata>;
  definitions: ExportDefinitionsContext;
  baseContainer?: Uint8Array | null;
  writesDefinitions: boolean;
  definitionsMode: 'overwrite' | 'append';
  targetDefindex: string;
  inGameName: string;
}
