export type KvValue = string | KvBlock | (string | KvBlock)[];
export interface KvBlock { [key: string]: KvValue }

// Imported through kv.mjs, which Knip does not connect to this file.
/** @public */
export function parseKV(text: string): KvBlock;
/** @public */
export function kvGet(obj: KvValue | undefined, key: string): KvValue | undefined;
