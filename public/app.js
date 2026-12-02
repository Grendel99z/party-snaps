const $ = (id) => document.getElementById(id);
let me = null, party = null, pollTimer = null;

async function api(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && me) { me = null; show(); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
const jsonOpts = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// ---------- views ----------
async function show() {
  party = await api('/api/party');
  $('partyName').textContent = party.name;
  document.title = party.name + ' · Party Snaps';
  $('auth').hidden = !!me; $('wall').hidden = !me; $('who').hidden = !me;
  clearInterval(pollTimer);
  if (me) {
    $('whoName').textContent = me.name;
    renderBanner();
    await loadPhotos();
    pollTimer = setInterval(loadPhotos, 10000); // see new photos from others
  } else {
    $('partyInfo').textContent = `${party.guests} of ${party.maxGuests} guests have joined. Ask the host for the password and party code. Using a name that is already on the wall signs you back in as that person.`;
  }
}

function renderBanner() {
  const mins = Math.round((party.closesAt - Date.now()) / 60000);
  $('banner').textContent = party.open
    ? `Wall is open — about ${mins >= 60 ? Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm' : mins + ' min'} left to add photos.`
    : 'The party is over — the wall is view-only now.';
  $('uploadForm').hidden = !party.open;
}

// ---------- auth ----------
$('authForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  try {
    me = await api('/api/join', jsonOpts('POST', f));
    e.target.reset();
    await show();
  } catch (err) { $('authErr').textContent = err.message; }
};

$('logout').onclick = async () => { await api('/api/logout', { method: 'POST' }); me = null; show(); };

// ---------- photos ----------
function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)}h ago`;
}

const PRIZES = ['🥇 1st prize', '🥈 2nd prize', '🥉 3rd prize'];

async function loadBoard() {
  const rows = await api('/api/leaderboard');
  $('boardList').replaceChildren(...(rows.length ? rows : [{ empty: true }]).map((r) => {
    const li = document.createElement('li');
    if (r.empty) { li.textContent = 'No photos yet — the first upload takes the lead!'; li.className = 'muted'; return li; }
    if (r.prize) li.className = 'prize';
    if (me && r.name === me.name) li.classList.add('me');
    const who = document.createElement('span');
    who.textContent = `${r.rank}. ${r.name}${me && r.name === me.name ? ' (you)' : ''}`;
    const tag = document.createElement('span'); tag.className = 'tag';
    tag.textContent = r.prize ? PRIZES[r.rank - 1] : '';
    const n = document.createElement('b'); n.textContent = `${r.photos} photo${r.photos === 1 ? '' : 's'}`;
    li.append(who, tag, n);
    return li;
  }));
}

async function loadPhotos() {
  try {
    loadBoard().catch(() => {});
    const photos = await api('/api/photos');
    const grid = $('grid');
    grid.replaceChildren(...photos.map(card));
    $('empty').hidden = photos.length > 0;
    if (party) { party = await api('/api/party'); renderBanner(); }
  } catch {}
}

function card(p) {
  const el = document.createElement('figure');
  const img = document.createElement('img');
  img.src = `/api/photos/${p.id}/file`; img.loading = 'lazy'; img.alt = p.caption || `Photo by ${p.author}`;
  img.onclick = () => { $('viewerImg').src = img.src; $('viewerCap').textContent = `${p.author}${p.caption ? ' — ' + p.caption : ''}`; $('viewer').showModal(); };
  const cap = document.createElement('figcaption');
  const by = document.createElement('b'); by.textContent = p.author;
  cap.append(by, ' · ' + ago(p.createdAt));
  if (p.caption) { const c = document.createElement('div'); c.textContent = p.caption; cap.append(c); }
  el.append(img, cap);
  if (p.mine) {
    const bar = document.createElement('div'); bar.className = 'mine';
    const ed = document.createElement('button'); ed.className = 'link'; ed.textContent = 'Edit caption';
    ed.onclick = async () => {
      const next = prompt('Caption:', p.caption);
      if (next === null) return;
      try { await api(`/api/photos/${p.id}`, jsonOpts('PATCH', { caption: next })); loadPhotos(); }
      catch (e) { $('wallErr').textContent = e.message; }
    };
    const del = document.createElement('button'); del.className = 'link'; del.textContent = 'Delete';
    del.onclick = async () => {
      if (!confirm('Delete this photo for everyone?')) return;
      try { await api(`/api/photos/${p.id}`, { method: 'DELETE' }); loadPhotos(); }
      catch (e) { $('wallErr').textContent = e.message; }
    };
    bar.append(ed, del); el.append(bar);
  }
  return el;
}

// Shrink big phone photos in the browser before uploading (faster, smaller).
function shrink(file, max = 1600) {
  return new Promise((resolve) => {
    if (file.type === 'image/gif') return resolve(file);
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob((b) => resolve(b || file), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}

$('file').onchange = () => {
  const f = $('file').files[0];
  $('fileName').textContent = f ? f.name : '';
  $('postBtn').disabled = !f;
};

$('uploadForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = $('file').files[0];
  if (!f) return;
  $('postBtn').disabled = true; $('wallErr').textContent = '';
  try {
    const fd = new FormData();
    fd.append('caption', $('caption').value);
    fd.append('photo', await shrink(f), 'photo.jpg');
    await api('/api/photos', { method: 'POST', body: fd });
    e.target.reset(); $('fileName').textContent = '';
    await loadPhotos();
  } catch (err) { $('wallErr').textContent = err.message; $('postBtn').disabled = false; }
};

$('viewerClose').onclick = () => $('viewer').close();
$('viewer').onclick = (e) => { if (e.target === $('viewer')) $('viewer').close(); };

(async () => {
  try { me = await api('/api/me'); } catch { me = null; }
  show();
})();
