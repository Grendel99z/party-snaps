// Party Snaps — a tiny shared photo wall for one party (max 10 guests).
// Record: photo. Shared action: add a photo. Rule: only signed-in guests can
// view the wall or add photos; you can edit/delete only your own.
import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPLOADS_DIR, DB_PATH } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const PORT = Number(process.env.PORT || 3000);
const MAX_GUESTS = 10;

// ---------- database ----------
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS party (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL, code TEXT NOT NULL, password TEXT NOT NULL, closes_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pass_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS photos (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename TEXT NOT NULL, caption TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
`);

if (!db.prepare('SELECT 1 FROM party').get()) {
  const hours = Number(process.env.PARTY_HOURS || 2);
  // Trimmed once here so stray spaces in the host's settings can't lock everyone out.
  const code = (process.env.PARTY_CODE || '').trim() || '123';
  const password = (process.env.PARTY_PASSWORD || '').trim() || 'password';
  db.prepare('INSERT INTO party (id, name, code, password, closes_at) VALUES (1, ?, ?, ?, ?)').run(
    process.env.PARTY_NAME || 'Party Snaps',
    code,
    password,
    Date.now() + hours * 3600_000,
  );
}
const party = () => db.prepare('SELECT * FROM party WHERE id = 1').get();

// ---------- passwords & sessions ----------
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)),
    y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const readCookie = (req, name) =>
  (req.headers.cookie || '')
    .split(';')
    .map((c) => c.trim().split('='))
    .find(([k]) => k === name)?.[1];

function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(token, userId, Date.now());
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}`);
}

function requireGuest(req, res, next) {
  const token = readCookie(req, 'sid');
  const user =
    token &&
    db.prepare('SELECT u.id, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(token);
  if (!user) return res.status(401).json({ error: 'Please sign in.' });
  req.user = user;
  next();
}

// Guest PIN: 4 digits, stored as salt:scrypt hash. It stops one guest signing in as another.
const PIN_RE = /^[0-9]{4}$/;
const scrypt = (pin, salt) =>
  new Promise((resolve, reject) =>
    crypto.scrypt(pin, salt, 32, (err, key) => (err ? reject(err) : resolve(key.toString('hex')))),
  );
const hashPin = async (pin) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${await scrypt(pin, salt)}`;
};
const checkPin = async (pin, stored) => {
  const [salt, hash] = stored.split(':');
  return safeEq(await scrypt(pin, salt), hash);
};

// crude brute-force guard: 10 auth attempts / 5 min / IP
const attempts = new Map();
function throttle(req, res, next) {
  const now = Date.now(),
    ip = req.ip;
  const recent = (attempts.get(ip) || []).filter((t) => now - t < 300_000);
  if (recent.length >= 10) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' });
  const mark = Date.now();
  attempts.set(ip, [...recent, mark]); // counted up front so parallel bursts can't slip past
  res.on('finish', () => {
    if (res.statusCode < 400)
      attempts.set(
        ip,
        (attempts.get(ip) || []).filter((t) => t !== mark),
      ); // only failures count
  });
  next();
}

// ---------- app ----------
const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const clean = (s, max) => {
  if (typeof s === 'number' && Number.isFinite(s)) s = String(s); // JSON clients may send numbers
  return typeof s === 'string' ? s.trim().slice(0, max) : '';
};

app.get('/api/party', (req, res) => {
  const p = party();
  res.json({
    name: p.name,
    closesAt: p.closes_at,
    open: Date.now() < p.closes_at,
    guests: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
    maxGuests: MAX_GUESTS,
  });
});

// One step for everyone: a name + a 4-digit PIN + the shared password + the party code.
// A new name joins (up to 10 guests) and sets its PIN; an existing name signs back in with the same PIN.
app.post('/api/join', throttle, async (req, res) => {
  const body = req.body ?? {};
  const name = clean(body.name, 24);
  if (!name) return res.status(400).json({ error: 'Please type your name.' });
  // Trim the typed values (phone keyboards add trailing spaces); no cut-off. Absurdly long input is just a wrong password.
  const password = String(body.password ?? ''),
    code = String(body.code ?? '');
  const pin = String(body.pin ?? '').trim();
  if (!PIN_RE.test(pin)) return res.status(400).json({ error: 'Please choose a 4-digit PIN.' });
  const p = party();
  if (
    password.length > 200 ||
    code.length > 200 ||
    !safeEq(password.trim(), p.password) ||
    !safeEq(code.trim().toUpperCase(), p.code.toUpperCase())
  )
    return res.status(403).json({ error: 'Wrong password or party code.' });
  try {
    // Hash/verify first (async, off the event loop), then a short synchronous transaction.
    const existing = db.prepare('SELECT id, name, pass_hash FROM users WHERE name = ? COLLATE NOCASE').get(name);
    if (existing) {
      if (!existing.pass_hash)
        return res.status(403).json({ error: 'That name predates PINs. Please join under a different name.' });
      if (!(await checkPin(pin, existing.pass_hash)))
        return res.status(403).json({ error: 'That name is taken and the PIN does not match.' });
      startSession(res, existing.id);
      return res.json({ id: existing.id, name: existing.name });
    }
    const newHash = await hashPin(pin);
    db.exec('BEGIN IMMEDIATE');
    if (db.prepare('SELECT 1 FROM users WHERE name = ? COLLATE NOCASE').get(name)) {
      db.exec('ROLLBACK');
      return res.status(403).json({ error: 'That name is taken. Please try signing in again.' });
    }
    if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n >= MAX_GUESTS) {
      db.exec('ROLLBACK');
      return res.status(403).json({ error: `Party is full (${MAX_GUESTS} guests).` });
    }
    const { lastInsertRowid } = db
      .prepare('INSERT INTO users (name, pass_hash, created_at) VALUES (?, ?, ?)')
      .run(name, newHash, Date.now());
    db.exec('COMMIT');
    const id = Number(lastInsertRowid);
    startSession(res, id);
    res.json({ id, name });
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* no active transaction to roll back */
    }
    console.error(e);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

app.post('/api/logout', (req, res) => {
  const token = readCookie(req, 'sid');
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/me', requireGuest, (req, res) => res.json(req.user));

// Leaderboard: guests ranked by number of photos posted. Ties go to whoever
// reached their count first (earliest latest-upload). Top 3 win prizes.
app.get('/api/leaderboard', requireGuest, (req, res) => {
  const rows = db
    .prepare(
      `SELECT u.name, COUNT(p.id) AS photos, MAX(p.created_at) AS lastAt
      FROM users u LEFT JOIN photos p ON p.user_id = u.id GROUP BY u.id
      ORDER BY photos DESC, lastAt ASC, u.name`,
    )
    .all();
  res.json(rows.map((r, i) => ({ rank: i + 1, name: r.name, photos: r.photos, prize: i < 3 && r.photos > 0 })));
});

// Read: every guest sees every photo.
app.get('/api/photos', requireGuest, (req, res) => {
  res.json(
    db
      .prepare(
        `SELECT p.id, p.caption, p.created_at AS createdAt, u.name AS author,
      (p.user_id = ?) AS mine FROM photos p JOIN users u ON u.id = p.user_id
      ORDER BY p.created_at DESC, p.id DESC`,
      )
      .all(req.user.id)
      .map((r) => ({ ...r, mine: !!r.mine })),
  );
});

// Photo bytes are only served to signed-in guests (not as public static files).
app.get('/api/photos/:id/file', requireGuest, (req, res) => {
  const p = db.prepare('SELECT filename FROM photos WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.sendStatus(404);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(path.join(UPLOADS_DIR, p.filename));
});

// Create: any guest can add a photo, while the party is open.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const sniff = (b) =>
  b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    ? '.jpg'
    : b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      ? '.png'
      : b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP'
        ? '.webp'
        : b.subarray(0, 3).toString() === 'GIF'
          ? '.gif'
          : null;
// Re-encode in the same format (GIF/WebP keep every frame, up to MAX_FRAMES). Output has no EXIF/GPS/XMP:
// sharp drops metadata by default, and rotate() bakes EXIF orientation into the pixels.
// limitInputPixels refuses huge images (e.g. a 16000x16000 PNG) before their pixels are decoded.
// Throws if the bytes do not decode or are too big; the caller decides which errors are a 400.
const MAX_FRAMES = 200;
const reencode = async (buf, ext) => {
  const { pages = 1 } = await sharp(buf, { limitInputPixels: 40_000_000 }).metadata();
  if (pages > MAX_FRAMES) throw Object.assign(new Error('Too many frames'), { tooManyFrames: true });
  const img = sharp(buf, { limitInputPixels: 40_000_000, animated: true }).rotate();
  return ext === '.jpg'
    ? img.jpeg({ quality: 85 }).toBuffer()
    : ext === '.png'
      ? img.png().toBuffer()
      : ext === '.webp'
        ? img.webp({ quality: 85 }).toBuffer()
        : img.gif().toBuffer();
};
// sharp's messages for input it cannot decode or that exceeds limitInputPixels.
const BAD_INPUT = /^Input (buffer|image) /;

app.post('/api/photos', requireGuest, async (req, res) => {
  if (Date.now() >= party().closes_at)
    return res.status(403).json({ error: 'The party is over — the wall is view-only now.' });
  try {
    await new Promise((resolve, reject) => upload.single('photo')(req, res, (err) => (err ? reject(err) : resolve())));
  } catch (err) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Photo is over 8 MB.' : 'Upload failed.' });
  }
  // The party may have closed while this upload was in flight.
  if (Date.now() >= party().closes_at)
    return res.status(403).json({ error: 'The party is over — the wall is view-only now.' });
  const ext = req.file && sniff(req.file.buffer);
  const bad = () => res.status(400).json({ error: 'Please choose a JPG, PNG, WebP or GIF image.' });
  if (!ext) return bad();
  let photo;
  try {
    photo = await reencode(req.file.buffer, ext);
  } catch (err) {
    console.error('Photo re-encode failed:', err.message);
    if (err.tooManyFrames) return res.status(400).json({ error: `Animation has more than ${MAX_FRAMES} frames.` });
    if (err.message === 'Input image exceeds pixel limit') {
      return res.status(400).json({ error: 'Photo is too big (over 40 megapixels).' });
    }
    if (BAD_INPUT.test(err.message)) return bad(); // bytes that do not decode
    throw err; // anything else is a server problem: the error middleware answers 500
  }
  if (photo.length > 8 * 1024 * 1024) return res.status(400).json({ error: 'Photo is over 8 MB.' });
  const body = req.body ?? {};
  const filename = crypto.randomBytes(12).toString('hex') + ext;
  const { lastInsertRowid } = db
    .prepare('INSERT INTO photos (user_id, filename, caption, created_at) VALUES (?, ?, ?, ?)')
    .run(req.user.id, filename, clean(body.caption, 140), Date.now());
  try {
    fs.writeFileSync(path.join(UPLOADS_DIR, filename), photo);
  } catch (err) {
    db.prepare('DELETE FROM photos WHERE id = ?').run(Number(lastInsertRowid)); // no row without a file
    throw err;
  }
  res.status(201).json({ id: Number(lastInsertRowid) });
});

// Update / Delete: only the person who posted it.
const own = (req) =>
  db.prepare('SELECT * FROM photos WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);

app.patch('/api/photos/:id', requireGuest, (req, res) => {
  if (!own(req)) return res.status(403).json({ error: 'You can only edit your own photos.' });
  const body = req.body ?? {};
  if (typeof body.caption !== 'string') return res.status(400).json({ error: 'Please send a caption.' });
  db.prepare('UPDATE photos SET caption = ? WHERE id = ?').run(clean(body.caption, 140), Number(req.params.id));
  res.json({ ok: true });
});

app.delete('/api/photos/:id', requireGuest, (req, res) => {
  const p = own(req);
  if (!p) return res.status(403).json({ error: 'You can only delete your own photos.' });
  db.prepare('DELETE FROM photos WHERE id = ?').run(p.id);
  fs.rmSync(path.join(UPLOADS_DIR, p.filename), { force: true });
  res.json({ ok: true });
});

// Last stop for anything that throws: log it server-side, send a generic JSON error (no stack trace).
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const client = err.status >= 400 && err.status < 500; // e.g. malformed JSON body
  if (!client) console.error(err);
  const msg = !client ? 'Something went wrong.' : err.status === 413 ? 'Request too large.' : 'Bad request.';
  res.status(client ? err.status : 500).json({ error: msg });
});

app.listen(PORT, '0.0.0.0', () => {
  const p = party();
  console.log(`\n  ${p.name} — Party Snaps is running`);
  console.log(`  Open:        http://localhost:${PORT}`);
  console.log(`  Party code:  ${p.code}   (share this with your guests)`);
  console.log(`  Password:    ${p.password}`);
  console.log(`  Closes at:   ${new Date(p.closes_at).toLocaleString()}\n`);
});
