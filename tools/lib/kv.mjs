// Minimal Valve KeyValues (text) parser: quoted and bare tokens, nested blocks, // comments, #base ignored.
// Duplicate keys in a block collapse into an array, in order.

const PLATFORM_TAG = /\[\s*(!?)([^\]\r\n]*\$\w[^\]\r\n]*)\]/y;

export function parseKV(text) {
  let i = 0;
  const n = text.length;

  function skipWs() {
    while (i < n) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }
      if (c === '/' && text[i + 1] === '/') {
        while (i < n && text[i] !== '\n') i++;
        continue;
      }
      break;
    }
  }

  function readToken() {
    skipWs();
    if (i >= n) return null;
    const c = text[i];
    if (c === '{' || c === '}') { i++; return c; }
    if (c === '"') {
      i++;
      let s = '';
      while (i < n && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < n) {
          const nx = text[i + 1];
          if (nx === '"' || nx === '\\') { s += nx; i += 2; continue; }
        }
        s += text[i++];
      }
      i++; // closing quote
      return { str: s };
    }
    // unquoted token
    let s = '';
    while (i < n) {
      const ch = text[i];
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '{' || ch === '}' || ch === '"') break;
      if (ch === '/' && text[i + 1] === '/') break;
      s += ch;
      i++;
    }
    return { str: s };
  }

  // Skips a platform tag such as [!$X360], and says whether the PC game keeps the key it follows.
  // As in Source, a tag that names $X360 anywhere is decided by that alone, e.g. [$WIN32||$X360].
  function readPlatformTag() {
    skipWs();
    PLATFORM_TAG.lastIndex = i;
    const tag = PLATFORM_TAG.exec(text);
    if (!tag) return true;
    i = PLATFORM_TAG.lastIndex;
    const forPc = !/\$X360/i.test(tag[2]) && /\$WIN(32|DOWS)/i.test(tag[2]);
    return forPc !== (tag[1] === '!');
  }

  function addKey(obj, key, value) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const existing = obj[key];
      if (Array.isArray(existing)) existing.push(value);
      else obj[key] = [existing, value];
    } else {
      obj[key] = value;
    }
  }

  function parseBlock() {
    const obj = {};
    while (true) {
      const tok = readToken();
      if (tok === null) break;
      if (tok === '}') break;
      if (tok === '{') continue; // stray, skip
      // tok is a key
      let key = tok.str;
      // The key's value token; #directives are skipped below.
      const keepsBlock = readPlatformTag();
      const val = readToken();
      if (val === null) break;
      if (val === '{') {
        const block = parseBlock();
        if (keepsBlock) addKey(obj, key, block);
      } else if (val === '}') {
        // key with no value at block end
        addKey(obj, key, '');
        break;
      } else {
        const keepsValue = readPlatformTag();
        if (key[0] === '#') continue; // ignore #base "file"
        if (keepsValue) addKey(obj, key, val.str);
      }
    }
    return obj;
  }

  return parseBlock();
}

// Case-insensitive lookup helper (KeyValues keys are case-insensitive in Source).
export function kvGet(obj, key) {
  if (obj == null || typeof obj !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  const lk = key.toLowerCase();
  for (const k of Object.keys(obj)) {
    if (k.toLowerCase() === lk) return obj[k];
  }
  return undefined;
}
