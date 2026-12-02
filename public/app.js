const $ = (id) => document.getElementById(id);
const POLL_MS = 10000;
let me = null,
  party = null,
  pollTimer = null;
let photosReq = null,
  pollFails = 0,
  uploading = false;
const cards = new Map(); // photo id -> <figure>, so the wall is updated in place
// Our own changes win over a poll that was already in flight when we made them.
// Each entry is dropped once a fresh response no longer lists the photo (deleted)
// or agrees with the caption (edited).
const deletedIds = new Set(),
  localCaption = new Map();
let msgTimer = null;

async function api(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && me) {
    me = null;
    show();
  }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
const jsonOpts = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

// ---------- views ----------
async function show() {
  try {
    party = await api('/api/party');
  } catch {
    // Can't reach the server: say so instead of leaving a blank page.
    $('auth').hidden = true;
    $('wall').hidden = true;
    $('who').hidden = true;
    $('down').hidden = false;
    stopPolling();
    return;
  }
  $('down').hidden = true;
  $('partyName').textContent = party.name;
  document.title = party.name + ' · Party Snaps';
  $('auth').hidden = !!me;
  $('wall').hidden = !me;
  $('who').hidden = !me;
  if (me) {
    $('whoName').textContent = me.name;
    renderBanner();
    startPolling();
    await loadPhotos();
  } else {
    stopPolling();
    cards.clear();
    $('grid').replaceChildren();
    $('partyInfo').textContent =
      `${party.guests} of ${party.maxGuests} guests have joined. Ask the host for the password and party code. Pick a 4-digit PIN when you join; use the same name and PIN to sign back in.`;
  }
}

function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = null;
}
function startPolling() {
  stopPolling();
  if (me && !document.hidden) pollTimer = setInterval(loadPhotos, POLL_MS); // see new photos from others
}
// No polling in a background tab; catch up as soon as it is visible again.
document.addEventListener('visibilitychange', () => {
  startPolling();
  if (me && !document.hidden) loadPhotos();
});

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
  $('authBtn').disabled = true;
  try {
    me = await api('/api/join', jsonOpts('POST', f));
    $('authErr').textContent = '';
    e.target.reset();
    await show();
  } catch (err) {
    $('authErr').textContent = err.message;
  } finally {
    $('authBtn').disabled = false;
  }
};
$('authForm').oninput = () => {
  $('authErr').textContent = '';
};

$('logout').onclick = async () => {
  await api('/api/logout', { method: 'POST' });
  me = null;
  show();
};
$('retry').onclick = () => init();

// ---------- photos ----------
function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)}h ago`;
}

const PRIZES = ['🥇 1st prize', '🥈 2nd prize', '🥉 3rd prize'];

async function loadBoard() {
  const rows = await api('/api/leaderboard');
  $('boardList').replaceChildren(
    ...(rows.length ? rows : [{ empty: true }]).map((r) => {
      const li = document.createElement('li');
      if (r.empty) {
        li.textContent = 'No photos yet — the first upload takes the lead!';
        li.className = 'muted';
        return li;
      }
      if (r.prize) li.className = 'prize';
      if (me && r.name === me.name) li.classList.add('me');
      const who = document.createElement('span');
      who.textContent = `${r.rank}. ${r.name}${me && r.name === me.name ? ' (you)' : ''}`;
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = r.prize ? PRIZES[r.rank - 1] : '';
      const n = document.createElement('b');
      n.textContent = `${r.photos} photo${r.photos === 1 ? '' : 's'}`;
      li.append(who, tag, n);
      return li;
    }),
  );
}

// If the previous request is still in flight, skip this tick (return the same
// promise), so an older response can't land after a newer one.
function loadPhotos() {
  if (photosReq) return photosReq;
  photosReq = (async () => {
    try {
      loadBoard().catch(() => {});
      renderGrid(await api('/api/photos'));
      if (party) {
        party = await api('/api/party');
        renderBanner();
      }
      pollFails = 0;
      $('offline').hidden = true;
    } catch {
      if (++pollFails >= 2) $('offline').hidden = false;
    } finally {
      photosReq = null;
    }
  })();
  return photosReq;
}

// After our own change: wait out any poll already in flight (it may predate the
// change), then fetch fresh data.
async function refreshAfterChange() {
  if (photosReq) await photosReq;
  return loadPhotos();
}

// Update the wall by photo id: keep existing cards (so keyboard focus survives),
// add new ones, remove deleted ones.
function renderGrid(fresh) {
  const grid = $('grid');
  for (const id of [...deletedIds]) if (!fresh.some((p) => p.id === id)) deletedIds.delete(id);
  for (const [id, cap] of [...localCaption])
    if (!fresh.some((p) => p.id === id && p.caption === cap)) localCaption.delete(id);
  const photos = fresh
    .filter((p) => !deletedIds.has(p.id))
    .map((p) => (localCaption.has(p.id) ? { ...p, caption: localCaption.get(p.id) } : p));
  const ids = new Set(photos.map((p) => p.id));
  for (const [id, el] of cards)
    if (!ids.has(id)) {
      el.remove();
      cards.delete(id);
    }
  photos.forEach((p, i) => {
    let el = cards.get(p.id);
    if (!el) {
      el = card(p);
      cards.set(p.id, el);
    }
    paint(el, p);
    if (grid.children[i] !== el) grid.insertBefore(el, grid.children[i] || null);
  });
  $('empty').hidden = photos.length > 0;
}

// Refresh the text parts of a card from fresh data.
function paint(el, p) {
  el.photo = p;
  el.querySelector('img').alt = p.caption || `Photo by ${p.author}`;
  const cap = el.querySelector('figcaption');
  const by = document.createElement('b');
  by.textContent = p.author;
  cap.replaceChildren(by, ' · ' + ago(p.createdAt));
  if (p.caption) {
    const c = document.createElement('div');
    c.textContent = p.caption;
    cap.append(c);
  }
}

function card(p) {
  const el = document.createElement('figure');
  const img = document.createElement('img');
  img.src = `/api/photos/${p.id}/file`;
  img.loading = 'lazy';
  // A real button around the image, so keyboard users can open the full-size view.
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'open';
  open.append(img);
  open.onclick = () => {
    $('viewerImg').src = img.src;
    $('viewerImg').alt = img.alt;
    $('viewerCap').textContent = `${el.photo.author}${el.photo.caption ? ' — ' + el.photo.caption : ''}`;
    $('viewer').showModal();
  };
  el.append(open, document.createElement('figcaption'));
  if (p.mine) {
    const bar = document.createElement('div');
    bar.className = 'mine';
    const ed = document.createElement('button');
    ed.type = 'button';
    ed.className = 'link';
    ed.textContent = 'Edit caption';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'link';
    del.textContent = 'Delete';
    const editor = document.createElement('form');
    editor.className = 'editor';
    editor.hidden = true;
    const input = document.createElement('input');
    input.maxLength = 140;
    input.setAttribute('aria-label', 'Caption');
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = 'Save';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'link';
    cancel.textContent = 'Cancel';
    editor.append(input, save, cancel);

    ed.onclick = () => {
      input.value = el.photo.caption;
      editor.hidden = false;
      input.focus();
    };
    cancel.onclick = () => {
      editor.hidden = true;
      ed.focus();
    };
    input.onkeydown = (e) => {
      if (e.key === 'Escape') cancel.click();
    };
    editor.onsubmit = async (e) => {
      e.preventDefault();
      save.disabled = true;
      try {
        const caption = input.value.trim();
        await api(`/api/photos/${el.photo.id}`, jsonOpts('PATCH', { caption }));
        localCaption.set(el.photo.id, caption);
        paint(el, { ...el.photo, caption });
        editor.hidden = true;
        ed.focus();
        await refreshAfterChange();
      } catch (err) {
        $('wallErr').textContent = err.message;
      } finally {
        save.disabled = false;
      }
    };
    del.onclick = async () => {
      if (!confirm('Delete this photo for everyone?')) return;
      try {
        const id = el.photo.id;
        await api(`/api/photos/${id}`, { method: 'DELETE' });
        deletedIds.add(id);
        cards.delete(id);
        el.remove();
        $('empty').hidden = cards.size > 0;
        $('grid').focus();
        await refreshAfterChange();
      } catch (err) {
        $('wallErr').textContent = err.message;
      }
    };
    bar.append(ed, del);
    el.append(bar, editor);
  }
  return el;
}

// Shrink big phone photos in the browser before uploading (faster, smaller).
function shrink(file, max = 1600) {
  return new Promise((resolve) => {
    if (file.type === 'image/gif') return resolve(file);
    const img = new Image(),
      url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s);
      c.height = Math.round(img.height * s);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height); // transparent PNGs would turn black as JPEG
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob((b) => resolve(b || file), 'image/jpeg', 0.85);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

// Show what is picked: file name, or count plus the one-caption note for batches.
function updateSelection() {
  const files = $('file').files;
  $('fileName').textContent = files.length > 1 ? `${files.length} photos selected` : files[0]?.name || '';
  $('batchHint').hidden = files.length < 2;
  $('batchHint').textContent = `This caption will be used for all ${files.length} photos.`;
  $('postBtn').disabled = uploading || !files.length;
}

$('file').onchange = () => {
  clearTimeout(msgTimer);
  $('uploadMsg').textContent = ''; // a new pick clears the last "Posted!"
  updateSelection();
};

function setUploading(on) {
  uploading = on;
  $('file').disabled = on;
  $('caption').disabled = on;
  $('postBtn').disabled = on || !$('file').files.length;
  $('postBtn').textContent = on ? 'Uploading...' : 'Post';
  $('uploadForm').classList.toggle('busy', on);
}

$('uploadForm').onsubmit = async (e) => {
  e.preventDefault();
  const files = Array.from($('file').files);
  if (uploading || !files.length) return;
  setUploading(true);
  clearTimeout(msgTimer);
  $('wallErr').textContent = '';
  $('uploadMsg').textContent = '';
  let done = 0;
  try {
    for (const f of files) {
      $('uploadMsg').textContent = files.length > 1 ? `Uploading ${done + 1} of ${files.length}...` : 'Uploading...';
      const fd = new FormData();
      fd.append('caption', $('caption').value);
      fd.append('photo', await shrink(f), 'photo.jpg');
      await api('/api/photos', { method: 'POST', body: fd });
      done++;
      await refreshAfterChange(); // the wall and leaderboard move with each photo
    }
    $('uploadMsg').textContent = done === 1 ? 'Posted!' : `Posted ${done} photos!`;
    msgTimer = setTimeout(() => {
      $('uploadMsg').textContent = '';
    }, 4000);
    e.target.reset();
  } catch (err) {
    $('wallErr').textContent = (done ? `Posted ${done} of ${files.length}. ` : '') + err.message;
    $('file').value = ''; // pick the rest again; the caption stays
    $('uploadMsg').textContent = '';
  } finally {
    setUploading(false);
    updateSelection();
    $('file').focus();
  }
};

$('viewerClose').onclick = () => $('viewer').close();
$('viewer').onclick = (e) => {
  if (e.target === $('viewer')) $('viewer').close();
};

async function init() {
  try {
    me = await api('/api/me');
  } catch {
    me = null;
  }
  show();
}
init();
