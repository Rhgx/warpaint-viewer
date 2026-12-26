// Parse a Valve localization file (UTF-16 with BOM) into a token -> string map. A pair scan is
// more robust than KeyValues against the odd characters these files contain.

import fs from 'node:fs';

export function loadLocalization(filePath) {
  const text = fs.readFileSync(filePath, 'utf16le');
  const map = new Map();
  // Match "key" "value" pairs. Values may contain escaped quotes; keys are simple tokens.
  const re = /"((?:[^"\\]|\\.)*)"\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const key = m[1];
    const val = m[2];
    // store case-insensitively (localization lookups are case-insensitive)
    map.set(key.toLowerCase(), val);
  }
  return map;
}

export function locLookup(map, token) {
  if (!token) return null;
  let t = token;
  if (t[0] === '#') t = t.slice(1);
  const v = map.get(t.toLowerCase());
  return v == null ? null : v;
}
