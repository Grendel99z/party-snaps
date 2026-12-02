// Wipes the database and photos (the DATA_DIR folder, or ./data) so you can start a fresh party.
import fs from 'node:fs';
import { DATA_DIR } from './config.js';

try {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
} catch (err) {
  if (err.code === 'EPERM' || err.code === 'EBUSY') {
    console.error(`Could not clear ${DATA_DIR}: the party database is in use. Stop the server first (Ctrl+C), then run "npm run reset" again.`);
    process.exit(1);
  }
  throw err;
}
console.log('Party data cleared. Run "npm start" to begin a new party.');
