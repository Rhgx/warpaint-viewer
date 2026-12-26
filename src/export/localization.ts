/**
 * Names a spliced war paint. The definition's loc_desctoken resolves through
 * resource/tf_proto_obj_defs_<language>.txt, a UTF-16LE KeyValues file with a BOM.
 * Without an entry the paint shows its raw token.
 *
 * The engine reads one proto_defs file and does not merge them, so a copy in
 * tf/custom/ must be complete or it blanks every other paint name. The edit is
 * textual, so the rest of Valve's file stays byte for byte.
 */

const BOM = 0xfeff;

/** Decodes one of the shipped files. TextDecoder drops the BOM, which encodeLocalization() writes back. */
export function decodeLocalization(bytes: Uint8Array): string {
  return new TextDecoder('utf-16le').decode(bytes);
}

export function encodeLocalization(text: string): Uint8Array {
  const units = new Uint16Array(text.length + 1);
  units[0] = BOM;
  for (let index = 0; index < text.length; index += 1) units[index + 1] = text.charCodeAt(index);
  return new Uint8Array(units.buffer);
}

/** The token a paint kit definition's loc_desctoken points at. */
export function paintkitNameToken(defindex: number): string {
  return `9_${defindex}_field { field_number: 2 }`;
}

function escapeValue(value: string): string {
  // The game reads \" as an escaped quote but has no escape for the backslash itself, so a
  // trailing one would swallow the closing quote. A newline would end the entry.
  return value.replace(/\\+$/, '').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ');
}

/**
 * Adds or replaces one paint kit's name. Everything else in the file stays byte for
 * byte as the game shipped it.
 */
export function setPaintkitName(text: string, defindex: number, name: string): string {
  const token = paintkitNameToken(defindex);
  const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const entry = `"${token}"\t\t"${escapeValue(name)}"`;

  // An existing entry for this defindex wins: overwriting a kit takes over its name too.
  const existing = new RegExp(`^[ \\t]*"${escapedToken}"[ \\t]*"(?:[^"\\\\]|\\\\.)*"[ \\t]*$`, 'm');
  if (existing.test(text)) return text.replace(existing, () => entry);

  // Otherwise append inside the Tokens block, which is the second-to-last brace
  // (the last one closes "lang").
  const lastBrace = text.lastIndexOf('}');
  const tokensBrace = lastBrace < 0 ? -1 : text.lastIndexOf('}', lastBrace - 1);
  if (tokensBrace < 0) {
    throw new Error('This does not look like a localization file: it has no "Tokens" block to add a name to.');
  }
  return `${text.slice(0, tokensBrace)}${entry}${newline}${text.slice(tokensBrace)}`;
}

/** Where the pack has to put it for the game to read it. */
export function localizationPackPath(language: string): string {
  return `resource/tf_proto_obj_defs_${language}.txt`;
}
