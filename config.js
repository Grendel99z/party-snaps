// Where a party's data lives. Shared by server.js and reset.js so both always agree.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// DATA_DIR lets you run a second, separate party. Resolved so a relative value means the same folder everywhere.
export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const DB_PATH = path.join(DATA_DIR, 'party.db');
