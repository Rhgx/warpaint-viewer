import fs from 'node:fs';
import path from 'node:path';

import { kvGet, parseKV } from '../lib/kv.mjs';
import { texturePublicPath } from '../lib/resolve.mjs';
import { extractBatch, listVPK, MISC_VPK } from '../lib/vpk.mjs';
import { parseMDL, resolveMaterialName } from '../models/lib/mdl.mjs';
import { ensureMdl } from './attachments.mjs';

export function resolveWeaponMaterials({
  weaponRegistry, allTextureRefs, weaponModels, manifestPaintkits, stagingPath,
}) {
  const misc = listVPK(MISC_VPK);
  const vmtDirectory = path.join(stagingPath, 'vmt');
  fs.mkdirSync(vmtDirectory, { recursive: true });
  const toExtract = [];
  const weaponVmts = new Map();
  const overrideVmts = new Map();

  for (const weapon of weaponRegistry.values()) {
    weaponModels[weapon.key] = [weapon.modelPath.replace(/\\/g, '/')];
    // Read from the model, because some name their material differently (c_degreaser uses c_degreaser_red).
    const vmtPath = `materials/${resolveMaterialName(parseMDL(ensureMdl(weapon.modelPath)), 0)}.vmt`.toLowerCase();
    if (!misc.has(vmtPath)) throw new Error(`${weapon.key}: ${vmtPath} is not in ${MISC_VPK}`);
    weaponVmts.set(weapon.key, vmtPath);
    toExtract.push(vmtPath);
  }

  for (const paintkit of manifestPaintkits) {
    for (const materialId of Object.values(paintkit.materialOverrides || {})) {
      // items_game writes some overrides with backslashes (Dragon Slayer's gold finish), but the VPK listing uses forward slashes.
      const vmtPath = `materials/${materialId.replace(/\\/g, '/').replace(/\.vmt$/i, '')}.vmt`.toLowerCase();
      if (!misc.has(vmtPath)) continue;
      overrideVmts.set(materialId, vmtPath);
      toExtract.push(vmtPath);
    }
  }
  extractBatch(MISC_VPK, toExtract, vmtDirectory);

  for (const weapon of weaponRegistry.values()) {
    const body = readVmtBody(path.join(vmtDirectory, weaponVmts.get(weapon.key)));
    weapon.compositeTexture = publicTexture(body, '$basetexture');
    weapon.material = parseMaterialBody(body, allTextureRefs);
  }

  const overrides = {};
  for (const [materialId, vmtPath] of overrideVmts) {
    overrides[materialId] = parseMaterialBody(readVmtBody(path.join(vmtDirectory, vmtPath)), allTextureRefs);
  }
  return overrides;
}

export function readVmtBody(fullPath) {
  const parsed = parseKV(fs.readFileSync(fullPath, 'utf8'));
  return parsed[Object.keys(parsed)[0]] || {};
}

function parseVector(value) {
  if (value == null) return null;
  const numbers = String(value).replace(/[[\]{}]/g, ' ').trim().split(/\s+/).map(Number).filter(Number.isFinite);
  return numbers.length ? numbers : null;
}

function bool(body, key) {
  const value = parseVector(kvGet(body, key));
  return value ? value[0] !== 0 : false;
}

function color(body, key, fallback = null) {
  const value = parseVector(kvGet(body, key));
  if (!value) return fallback;
  if (value.length === 1) return [value[0], value[0], value[0]];
  return value.length >= 3 ? value.slice(0, 3) : fallback;
}

function scalar(body, key, fallback = null) {
  return parseVector(kvGet(body, key))?.[0] ?? fallback;
}

export function parseMaterialBody(body, textureRefs) {
  const normalMap = publicTexture(body, '$bumpmap');
  const phongExponentTexture = publicTexture(body, '$phongexponenttexture');
  const lightwarpTexture = publicTexture(body, '$lightwarptexture');
  for (const ref of [normalMap, phongExponentTexture, lightwarpTexture]) if (ref) textureRefs.add(ref);
  // env_cubemap is the map's own probe, which the viewer already supplies, so only a named cubemap is kept.
  const envmap = kvGet(body, '$envmap');
  const envmapTexture = envmap && String(envmap).trim().toLowerCase() !== 'env_cubemap' ? texturePublicPath(envmap) : null;

  const material = {
    phongExponent: scalar(body, '$phongexponent'),
    phongBoost: scalar(body, '$phongboost', 1),
    envmapTint: color(body, '$envmaptint', [0, 0, 0]),
    normalMap,
    phong: bool(body, '$phong'),
    phongExponentFactor: scalar(body, '$phongexponentfactor'),
    phongExponentTexture,
    lightwarpTexture,
    halfLambert: bool(body, '$halflambert'),
    baseMapAlphaPhongMask: bool(body, '$basemapalphaphongmask'),
    baseMapAlphaEnvmapMask: bool(body, '$basealphaenvmapmask'),
    normalMapAlphaEnvmapMask: bool(body, '$normalmapalphaenvmapmask'),
    phongAlbedoTint: bool(body, '$phongalbedotint'),
    phongTint: color(body, '$phongtint'),
    phongFresnelRanges: color(body, '$phongfresnelranges', [0, 0.5, 1]),
    rimLight: bool(body, '$rimlight'),
    rimLightExponent: scalar(body, '$rimlightexponent', 4),
    rimLightBoost: scalar(body, '$rimlightboost', 1),
    rimMask: bool(body, '$rimmask'),
    ...(envmapTexture ? { envmapTexture } : {}),
  };
  if (!bool(body, '$selfillum')) return material;
  const selfIllumMask = publicTexture(body, '$selfillummask');
  if (selfIllumMask) textureRefs.add(selfIllumMask);
  return {
    ...material,
    selfIllum: true,
    selfIllumMask,
    selfIllumTint: color(body, '$selfillumtint', [1, 1, 1]),
    selfIllumFresnel: bool(body, '$selfillumfresnel'),
    selfIllumFresnelMinMaxExp: color(body, '$selfillumfresnelminmaxexp', [0, 1, 1]),
    modelGlowColor: !!kvGet(kvGet(body, 'proxies') || {}, 'modelglowcolor'),
  };
}

function publicTexture(body, key) {
  const value = kvGet(body, key);
  return value ? texturePublicPath(value) : null;
}
