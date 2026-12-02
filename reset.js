// Wipes the party database and photos so you can start a fresh party.
// Only removes what the app creates in DATA_DIR (or ./data); any other files there are left alone.
import fs from 'node:fs';
import { DATA_DIR, DB_PATH, UPLOADS_DIR } from './config.js';

console.log(`Clearing party data in ${DATA_DIR}`);
try {
  for (const target of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`, UPLOADS_DIR]) {
    fs.rmSync(target, { recursive: true, force: true });
  }
} catch (err) {
  if (err.code === 'EPERM' || err.code === 'EBUSY') {
    console.error(
      `Could not clear ${DATA_DIR}: the party database is in use. Stop the server first (Ctrl+C), then run "npm run reset" again.`,
    );
    process.exit(1);
  }
  throw err;
}
console.log('Party data cleared. Run "npm start" to begin a new party.');
