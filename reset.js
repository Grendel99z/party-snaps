// Wipes the database and photos so you can start a fresh party.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
fs.rmSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'data'), { recursive: true, force: true });
console.log('Party data cleared. Run "npm start" to begin a new party.');
