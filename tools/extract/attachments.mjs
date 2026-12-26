#!/usr/bin/env node
// Extracts MDL attachment points ("unusual_0".."unusual_5") per weapon in
// staging/weapon_models.json, in the published GLB's frame (see rootFrameTransforms in
// models/lib/mdl.mjs). Writes public/data/effects/attachments.json and hitboxes.json.
// attachments.json is keyed by weapon, then attachment name. pos is in glb geometry space;
// quat is the 3x3 rotation of mstudioattachment_t.local, re-orthonormalized.
// Usage: node tools/extract/attachments.mjs (also invoked from tools/extract/effects.mjs)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Matrix4, Quaternion, Vector3 } from 'three';

import { extractBatch, MISC_VPK } from '../lib/vpk.mjs';
import { parseMDL, invertAffine3x4, multiplyAffine3x4, rootFrameTransforms } from '../models/lib/mdl.mjs';
import { readGLB } from '../models/lib/glb.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..', '..');
const STAGING = path.join(REPO, 'staging', 'models'); // shared with mdl2gltf.mjs's cache
const MANIFEST = path.join(REPO, 'staging', 'weapon_models.json');
const OUT = path.join(REPO, 'public', 'data', 'effects');

function log(...a) { console.log('[attachments]', ...a); }

// Make sure a weapon's .mdl is in staging, extracting it from the misc VPK if needed.
export function ensureMdl(vpkRel) {
  vpkRel = vpkRel.replace(/\\/g, '/').replace(/^\/+/, '');
  const dest = path.join(STAGING, vpkRel);
  if (!fs.existsSync(dest)) {
    extractBatch(MISC_VPK, [vpkRel], STAGING);
  }
  if (!fs.existsSync(dest)) throw new Error(`could not extract ${vpkRel} from ${MISC_VPK}`);
  return dest;
}

// Attachment origin and orientation in the root-bone frame, using the same transform as the
// vertices: xform.pos for the origin, xform.nrm for directions (no translation).
function attachmentFrame(mdl, xform, attachment) {
  const bone = mdl.bones[attachment.localbone];
  if (!bone) {
    throw new Error(`attachment "${attachment.name}" references unknown bone ${attachment.localbone}`);
  }
  const m = multiplyAffine3x4(invertAffine3x4(bone.poseToBone), attachment.local);
  const axis = (column) => new Vector3(...xform.nrm([m[column], m[4 + column], m[8 + column]]));
  // Gram-Schmidt X and Y, with Z = X x Y, to keep a right-handed frame after float drift.
  const x = axis(0).normalize();
  const y = axis(1);
  y.addScaledVector(x, -x.dot(y)).normalize();
  const z = new Vector3().crossVectors(x, y);
  return {
    pos: xform.pos([m[3], m[7], m[11]]),
    quat: new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z)).toArray(),
    forward: x.toArray(),
    up: z.toArray(),
  };
}

/** Resolve one authored attachment in the published GLB coordinate frame. */
export function extractModelAttachment(vpkRel, attachmentName) {
  const mdl = parseMDL(ensureMdl(vpkRel));
  const attachment = mdl.attachments.find((entry) => entry.name === attachmentName);
  return attachment ? attachmentFrame(mdl, rootFrameTransforms(mdl), attachment) : null;
}

export function round(v) {
  return v.map((n) => Math.round(n * 1e5) / 1e5);
}

export function extractAttachments() {
  if (!fs.existsSync(MANIFEST)) throw new Error(`Manifest not found: ${MANIFEST}`);
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));

  const result = {};
  const hitboxResult = {};
  for (const [key, [vpkRel]] of Object.entries(manifest)) {
    const mdl = parseMDL(ensureMdl(vpkRel));
    const xform = rootFrameTransforms(mdl);

    const entry = {};
    for (const attachment of mdl.attachments) {
      if (!attachment.name.startsWith('unusual')) continue;
      const { pos, quat } = attachmentFrame(mdl, xform, attachment);
      entry[attachment.name] = {
        pos: round(pos),
        quat: round(quat),
        bone: mdl.bones[attachment.localbone].name,
      };
    }
    result[key] = entry;
    const rootToGeometry = mdl.bones[0].poseToBone;
    const hitboxes = mdl.hitboxes.map((hitbox) => ({
      min: round(hitbox.min),
      max: round(hitbox.max),
      transform: round(multiplyAffine3x4(rootToGeometry, invertAffine3x4(mdl.bones[hitbox.bone].poseToBone))),
    }));
    hitboxResult[key] = hitboxes.length ? hitboxes : [{
      min: round(mdl.hullMin),
      max: round(mdl.hullMax),
      transform: round(rootToGeometry),
      fallback: 'hull',
    }];
    log(`${key}: ${Object.keys(entry).length} unusual attachment(s)`);
  }

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'attachments.json'), JSON.stringify(result, null, 1));
  fs.writeFileSync(path.join(OUT, 'hitboxes.json'), JSON.stringify(hitboxResult));
  return result;
}

function parseGLBBoundingBox(glbPath) {
  const buf = fs.readFileSync(glbPath);
  if (buf.toString('ascii', 0, 4) !== 'glTF') throw new Error(`${glbPath}: bad GLB magic`);
  const { json } = readGLB(buf);
  if (!json) throw new Error(`${glbPath}: no JSON chunk`);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const acc of json.accessors) {
    if (acc.type !== 'VEC3' || !acc.min || !acc.max) continue;
    for (let i = 0; i < 3; i++) {
      if (acc.min[i] < min[i]) min[i] = acc.min[i];
      if (acc.max[i] > max[i]) max[i] = acc.max[i];
    }
  }
  return { min, max };
}

// Basis check: c_rocketlauncher's unusual_1 local +X (Source forward) must map near the glb Z axis
// (|dot| > 0.7).
function checkBasisConvention(attachments) {
  const mappedX = new Vector3(1, 0, 0).applyQuaternion(new Quaternion(...attachments.c_rocketlauncher.unusual_1.quat));
  const pass = Math.abs(mappedX.z) > 0.7;
  log(`  BASIS c_rocketlauncher.unusual_1: local +X -> glb [${mappedX.toArray().map((n) => n.toFixed(3)).join(', ')}] ${pass ? 'OK' : 'FAIL'}`);
  return pass;
}

// Checks unusual_* points against each GLB bounding box grown by 25%, then the basis check.
// Returns false rather than throwing when a check fails.
export function validateAgainstGLB(attachments) {
  let allOk = true;
  for (const key of ['c_rocketlauncher', 'c_flamethrower', 'c_scattergun']) {
    const glbPath = path.join(REPO, 'public', 'data', 'models', `${key}.glb`);
    if (!fs.existsSync(glbPath)) {
      log(`  VALIDATION SKIP ${key}: no glb at ${path.relative(REPO, glbPath)}`);
      continue;
    }
    const { min, max } = parseGLBBoundingBox(glbPath);
    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const emin = min.map((v, i) => v - size[i] * 0.25);
    const emax = max.map((v, i) => v + size[i] * 0.25);

    log(`  ${key}: bbox=[${min.map((n) => n.toFixed(1))}]..[${max.map((n) => n.toFixed(1))}]`);
    for (const [name, a] of Object.entries(attachments[key])) {
      const p = a.pos;
      const inside = p.every((c, i) => c >= emin[i] && c <= emax[i]);
      log(`    ${name}=[${p.map((n) => n.toFixed(2))}] ${inside ? 'OK' : 'OUT OF BOUNDS'}`);
      if (!inside) allOk = false;
    }
  }

  log('  -- basis convention check --');
  if (!checkBasisConvention(attachments)) allOk = false;

  return allOk;
}

function main() {
  const attachments = extractAttachments();

  log('\n===== VALIDATION (bbox +/-25%, basis convention) =====');
  const ok = validateAgainstGLB(attachments);
  log(`validation ${ok ? 'PASSED' : 'FAILED'}`);
  log('========================================================\n');
  if (!ok) throw new Error('attachment validation failed (bbox or basis convention) - transform is likely wrong');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
