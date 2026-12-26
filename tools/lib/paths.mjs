import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PUBLIC_DATA = path.join(ROOT, 'public', 'data');
export const STAGING = path.join(ROOT, 'staging');
