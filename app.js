'use strict';
(() => {
// Nicht in fremden Seiten (iframes) laufen – Schutz gegen Clickjacking, da GitHub Pages
// keinen frame-ancestors-Header setzen lässt.
if (window.top !== window.self) {
  const p = document.createElement('p');
  p.className = 'hint';
  p.textContent = 'Done läuft nicht eingebettet. Bitte direkt öffnen.';
  document.body.replaceChildren(p);
  return;
}
// ---------- Konstanten ----------
const APP = 'done';
const VERSION = '2026-12-19 14:07';         // Stand des Codes (Europe/Berlin), wird bei jeder Änderung aktualisiert
const ITER = 600000;                       // PBKDF2-Iterationen (OWASP-Empfehlung für SHA-256)
const LS = { data: 'done.data', cfg: 'done.cfg', key: 'done.key', meta: 'done.meta', ui: 'done.ui' };
const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;
const RE_ID = /^[a-z0-9-]{1,40}$/;
const RE_COLOR = /^#[0-9a-fA-F]{6}$/;

// Neutrale Startliste. Die eigenen Kategorien leben verschlüsselt in der Datei im Repo.
// Unbenutzte Start-Kategorien (t = 0) verwirft ein Gerät, sobald es sich mit einer vorhandenen Datei verbindet.
const DEFAULT_CATS = [
  ['sport', 'Sport', '🏃', '#2E9E5B'],
  ['arbeit', 'Arbeit', '💼', '#3B6FD8'],
  ['lesen', 'Lesen', '📚', '#E07B24'],
  ['kochen', 'Kochen', '🍳', '#C8453B'],
  ['freunde', 'Freunde', '🤝', '#D9A400'],
  ['haushalt', 'Haushalt', '🧹', '#0096C7'],
].map(([id, name, emoji, color, implies], o) => ({ id, name, emoji, color, implies: implies || [], archived: false, o, t: 0 }));

// ---------- Speicher ----------
const load = (k, def) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch { return def; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { toast('Lokales Speichern fehlgeschlagen'); return false; } };
const drop = k => { try { localStorage.removeItem(k); } catch {} };

let data = load(LS.data, null);
if (!data || !data.cats) {
  data = { v: 1, cats: {}, days: {} };
  for (const c of DEFAULT_CATS) data.cats[c.id] = { ...c };
}
let cfg = load(LS.cfg, null);              // { owner, repo, path, token }
let keyInfo = load(LS.key, null);          // { raw, salt, iter }
let meta = load(LS.meta, { lastSync: 0, pending: false });
let cryptoKey = null;
let changeSeq = 0;

// ---------- Datum ----------
const pad = n => String(n).padStart(2, '0');
const dkey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const today = () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const dayDiff = (a, b) => Math.round((a - b) / 864e5);
const F = (o) => new Intl.DateTimeFormat('de-DE', o);
const fWeekday = F({ weekday: 'long' });
const fLong = F({ day: 'numeric', month: 'long', year: 'numeric' });
const fFull = F({ weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
const fMon = F({ month: 'short' });
const fMonth = F({ month: 'long' });
const fShort = F({ day: 'numeric', month: 'short' });
const fTime = F({ hour: '2-digit', minute: '2-digit' });
const fNum = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
const fmtSync = ts => { const d = new Date(ts); return dkey(d) === dkey(new Date()) ? fTime.format(d) : fShort.format(d) + ' ' + fTime.format(d); };

// ---------- State ----------
const PERIODS = [['week', 'Woche'], ['month', 'Monat'], ['year', 'Jahr']];
const savedPeriod = load(LS.ui, {}).period;
const TREND_RANGES = [[13, '3 Monate'], [26, '6 Monate'], [52, '12 Monate']];
const savedTrend = load(LS.ui, {}).trendWeeks;
const st = { view: 'today', day: today(), followToday: true, period: PERIODS.some(p => p[0] === savedPeriod) ? savedPeriod : 'week', anchor: today(), trendWeeks: TREND_RANGES.some(r => r[0] === savedTrend) ? savedTrend : 26, trendDetail: null, detail: null, sel: null, sync: 'idle', syncMsg: '' };

// ---------- DOM-Helfer (kein innerHTML → kein XSS) ----------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const k in props) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') for (const s in v) el.style.setProperty(s, v[s]);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const SVGNS = 'http://www.w3.org/2000/svg';
const chev = dir => { const s = document.createElementNS(SVGNS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', dir === 'l' ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'); s.append(p); return s; };
const onColor = hex => { const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255; return (0.299 * r + 0.587 * g + 0.114 * b) > 140 ? '#111114' : '#ffffff'; };

const $view = document.getElementById('view');
const $sheet = document.getElementById('sheet');
const $toast = document.getElementById('toast');
let toastT = 0;
function toast(msg) { $toast.textContent = msg; $toast.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { $toast.hidden = true; }, 2600); }
let sheetAt = 0;
function openSheet(...kids) { $sheet.replaceChildren(h('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true' }, kids)); $sheet.hidden = false; sheetAt = Date.now(); }
function closeSheet() { $sheet.hidden = true; $sheet.replaceChildren(); }
$sheet.addEventListener('click', e => { if (e.target === $sheet && Date.now() - sheetAt > 500) closeSheet(); });
// Nach einem langen Druck schluckt iOS den folgenden Klick nicht immer – er darf im Dialog nichts auslösen.
let swallowClick = false;
document.addEventListener('pointerdown', () => { swallowClick = false; }, true);
document.addEventListener('click', e => { if (swallowClick) { swallowClick = false; e.preventDefault(); e.stopPropagation(); } }, true);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$sheet.hidden) closeSheet();
  if ($sheet.hidden && st.view === 'today' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || '')) {
    if (e.key === 'ArrowLeft') shiftDay(-1);
    if (e.key === 'ArrowRight') shiftDay(1);
  }
});
function ask(title, text, ok, danger) {
  return new Promise(res => {
    const done = v => { closeSheet(); res(v); };
    openSheet(h('h3', null, title), h('p', { class: 'sub' }, text),
      h('div', { class: 'btns' },
        h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => done(true) }, ok),
        h('button', { class: 'btn ghost', onclick: () => done(false) }, 'Abbrechen')));
  });
}

// ---------- Daten ----------
const sortedCats = () => Object.values(data.cats).sort((a, b) => a.o - b.o);
const activeCats = () => sortedCats().filter(c => !c.archived);
const entry = (dk, id) => { const e = data.days[dk]?.[id]; return e && !e.d ? e : null; };
function put(dk, id, val) { (data.days[dk] ||= {})[id] = { t: Date.now(), ...val }; }
function persist() { save(LS.data, data); }
function changed() {
  changeSeq++; persist();
  meta.pending = true; save(LS.meta, meta);
  render(); scheduleSync();
}

function toggle(c, dk) {
  if (entry(dk, c.id)) {
    put(dk, c.id, { d: 1 });
    // automatisch mit abgehakte Kategorien wieder entfernen, sofern ohne Notiz
    for (const id of c.implies || []) { const e = entry(dk, id); if (e && e.a === c.id && !e.n) put(dk, id, { d: 1 }); }
  } else {
    put(dk, c.id, {});
    applyImplies(c, dk);
  }
  changed();
}
function applyImplies(c, dk) {
  for (const id of c.implies || []) if (data.cats[id] && !entry(dk, id)) put(dk, id, { a: c.id });
}

function countRange(from, to) {
  const a = dkey(from), b = dkey(to), out = {};
  for (const dk in data.days) if (dk >= a && dk <= b) for (const id in data.days[dk]) if (!data.days[dk][id].d) out[id] = (out[id] || 0) + 1;
  return out;
}

// ---------- Zeiträume: Woche (Mo–So), Monat, Jahr ----------
function periodRange(p, a) {
  if (p === 'week') { const s = addDays(a, -((a.getDay() + 6) % 7)); return [s, addDays(s, 6)]; }
  if (p === 'month') return [new Date(a.getFullYear(), a.getMonth(), 1, 12), new Date(a.getFullYear(), a.getMonth() + 1, 0, 12)];
  return [new Date(a.getFullYear(), 0, 1, 12), new Date(a.getFullYear(), 11, 31, 12)];
}
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
}
function periodLabel() {
  const [s, e] = periodRange(st.period, st.anchor);
  if (st.period === 'week') return ['KW ' + isoWeek(s), `${fShort.format(s)} – ${fShort.format(e)} ${e.getFullYear()}`];
  if (st.period === 'month') return [fMonth.format(s), String(s.getFullYear())];
  return [String(s.getFullYear()), 'Tage pro Kategorie'];
}
function shiftPeriod(n) {
  const a = st.anchor, p = st.period;
  const b = p === 'week' ? addDays(a, 7 * n) : p === 'month' ? new Date(a.getFullYear(), a.getMonth() + n, 1, 12) : new Date(a.getFullYear() + n, a.getMonth(), 1, 12);
  if (periodRange(p, b)[0] > today()) return;
  st.anchor = b > today() ? today() : b; st.sel = null; render();
}
function lastDay(id) {
  let best = null;
  for (const dk in data.days) if (entry(dk, id) && (!best || dk > best)) best = dk;
  return best;
}

// Merge zweier Stände: pro Eintrag gewinnt der neuere Zeitstempel (Löschungen sind Grabsteine).
function merge(local, remote) {
  if (!remote) return { data: local, localNewer: true, remoteNewer: false };
  let ln = false, rn = false;
  const pick = (a, b) => {
    if (a && b) { if (a.t > b.t) { ln = true; return a; } if (b.t > a.t) { rn = true; return b; } return a; }
    if (a) { ln = true; return a; }
    rn = true; return b;
  };
  const out = { v: 1, cats: {}, days: {} };
  for (const id of new Set([...Object.keys(local.cats), ...Object.keys(remote.cats)])) {
    const a = local.cats[id], b = remote.cats[id];
    out.cats[id] = a && b && a.t === b.t ? b : pick(a, b);   // Gleichstand (z. B. beide Start-Kategorie): Repo gewinnt
  }
  for (const dk of new Set([...Object.keys(local.days), ...Object.keys(remote.days)])) {
    const a = local.days[dk] || {}, b = remote.days[dk] || {}, o = {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) o[id] = pick(a[id], b[id]);
    out.days[dk] = o;
  }
  return { data: out, localNewer: ln, remoteNewer: rn };
}

// Nie angefasste Start-Kategorien ohne Einträge weglassen, damit sie nicht in eine vorhandene Datei wandern.
function pruneDefaults(d) {
  const used = new Set();
  for (const dk in d.days) for (const id in d.days[dk]) used.add(id);
  const cats = {};
  for (const [id, c] of Object.entries(d.cats)) if (c.t > 0 || used.has(id)) cats[id] = c;
  return { ...d, cats };
}

// Fremde Daten (Repo, Import) streng prüfen – nur bekannte Felder, saubere Schlüssel.
function sanitize(x) {
  if (!x || typeof x !== 'object' || typeof x.cats !== 'object' || typeof x.days !== 'object') throw new Error('Ungültiges Datenformat');
  const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
  const num = v => (Number.isFinite(v) ? v : 0);
  const out = { v: 1, cats: {}, days: {} };
  for (const [id, c] of Object.entries(x.cats)) {
    if (!RE_ID.test(id) || !c || typeof c !== 'object') continue;
    out.cats[id] = {
      id, name: str(c.name, 40) || id, emoji: str(c.emoji, 16), color: RE_COLOR.test(c.color) ? c.color : '#6B7280',
      implies: Array.isArray(c.implies) ? c.implies.filter(i => typeof i === 'string' && RE_ID.test(i)).slice(0, 20) : [],
      archived: !!c.archived, o: num(c.o), t: num(c.t),
    };
  }
  for (const [dk, day] of Object.entries(x.days)) {
    if (!RE_DAY.test(dk) || !day || typeof day !== 'object') continue;
    const o = {};
    for (const [id, e] of Object.entries(day)) {
      if (!RE_ID.test(id) || !e || typeof e !== 'object') continue;
      const v = { t: num(e.t) };
      if (e.d) v.d = 1; else { if (e.n) v.n = str(e.n, 200); if (e.a && RE_ID.test(e.a)) v.a = e.a; }
      o[id] = v;
    }
    out.days[dk] = o;
  }
  return out;
}

// ---------- Krypto: PBKDF2 → AES-256-GCM, gzip vor der Verschlüsselung ----------
const te = new TextEncoder(), td = new TextDecoder();
const AAD = te.encode('done/1');
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(String(s).replace(/\s+/g, '')), c => c.charCodeAt(0));
const pipe = (u8, ts) => new Response(new Blob([u8]).stream().pipeThrough(ts)).arrayBuffer().then(b => new Uint8Array(b));
async function derive(pass, salt, iter) {
  const base = await crypto.subtle.importKey('raw', te.encode(pass.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, 256));
}
const aesKey = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
async function seal(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const pt = await pipe(te.encode(JSON.stringify(obj)), new CompressionStream('gzip'));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD }, cryptoKey, pt));
  return JSON.stringify({ app: APP, v: 1, kdf: { alg: 'PBKDF2-SHA256', iter: keyInfo.iter, salt: keyInfo.salt }, enc: 'AES-256-GCM(gzip(json))', iv: b64(iv), ct: b64(ct) }, null, 1);
}
async function unseal(file, key) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.iv), additionalData: AAD }, key, unb64(file.ct));
  return JSON.parse(td.decode(await pipe(new Uint8Array(pt), new DecompressionStream('gzip'))));
}
function parseFile(text) {
  let f; try { f = JSON.parse(text); } catch { f = null; }
  if (!f || f.app !== APP || !f.kdf || !f.iv || !f.ct) throw new Error('Die Datei im Repo ist keine Done-Datei');
  if (!(f.kdf.iter >= 100000 && f.kdf.iter <= 5000000)) throw new Error('Ungültige Schlüsselparameter in der Datei');
  return f;
}

// ---------- GitHub Contents-API ----------
class HttpErr extends Error { constructor(status, msg) { super(msg || 'HTTP ' + status); this.status = status; } }
const repoUrl = c => `https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`;
const fileUrl = c => repoUrl(c) + '/contents/' + c.path.split('/').map(encodeURIComponent).join('/');
const api = (c, url, opt = {}) => fetch(url, {
  cache: 'no-store', referrerPolicy: 'no-referrer', ...opt,
  headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + c.token, ...(opt.body ? { 'Content-Type': 'application/json' } : {}) },
});
async function getFile(c) {
  const r = await api(c, fileUrl(c));
  if (r.status === 404) return null;
  if (!r.ok) throw new HttpErr(r.status);
  const j = await r.json();
  if (!j.content && j.size > 0) throw new Error('Datei zu groß für die API');
  return { sha: j.sha, text: atob((j.content || '').replace(/\s+/g, '')) };
}
async function putFile(c, text, sha) {
  const body = { message: 'Done-Sync ' + new Date().toISOString().slice(0, 16).replace('T', ' '), content: btoa(text) };
  if (sha) body.sha = sha;
  const r = await api(c, fileUrl(c), { method: 'PUT', body: JSON.stringify(body) });
  if (r.status === 409 || r.status === 422) return false;   // jemand anderes war schneller → neu mergen
  if (!r.ok) throw new HttpErr(r.status);
  return true;
}
function errMsg(e) {
  if (e instanceof TypeError) return 'Offline';
  if (e.status === 401) return 'Token ungültig oder abgelaufen';
  if (e.status === 403) return 'Kein Zugriff – Token braucht „Contents: Read and write“';
  if (e.status === 404) return 'Repo nicht gefunden oder Token hat keinen Zugriff darauf';
  return e.message || 'Unbekannter Fehler';
}

// ---------- Sync ----------
let syncing = false, again = false, syncT = 0;
const syncReady = () => !!(cfg && cryptoKey);
function scheduleSync(ms = 1500) { clearTimeout(syncT); syncT = setTimeout(sync, ms); }
function setSync(s, msg = '') { st.sync = s; st.syncMsg = msg; renderStatus(); }
async function sync() {
  if (!syncReady()) return;
  if (syncing) { again = true; return; }
  syncing = true; setSync('busy');
  try {
    // Vor jedem Sync: Ist das Daten-Repo noch privat? Sonst nichts lesen und nichts schreiben.
    await assertPrivate(cfg, 'Das Daten-Repo ist öffentlich – Sync pausiert. Bitte wieder auf privat stellen.');
    for (let i = 0; ; i++) {
      if (i >= 4) throw new Error('Konflikt beim Schreiben – später nochmal');
      const f = await getFile(cfg);
      let remote = null;
      if (f) {
        const file = parseFile(f.text);
        if (file.kdf.salt !== keyInfo.salt) throw new Error('Datei wurde mit anderer Passphrase angelegt – bitte neu verbinden');
        try { remote = sanitize(await unseal(file, cryptoKey)); } catch { throw new Error('Entschlüsseln fehlgeschlagen – bitte neu verbinden'); }
      }
      const m = merge(remote ? pruneDefaults(data) : data, remote);
      data = m.data; persist();
      const seq = changeSeq;
      if (m.remoteNewer) render();
      if (!f || m.localNewer) { if (!(await putFile(cfg, await seal(data), f && f.sha))) continue; }
      if (seq === changeSeq) meta.pending = false;
      meta.lastSync = Date.now(); save(LS.meta, meta);
      setSync('ok');
      break;
    }
  } catch (e) {
    setSync(e instanceof TypeError ? 'offline' : 'error', errMsg(e));
  } finally {
    syncing = false;
    if (again) { again = false; scheduleSync(300); }
  }
}
function statusInfo() {
  if (!syncReady()) return ['off', 'Nur auf diesem Gerät – Sync in den Einstellungen einrichten'];
  if (st.sync === 'busy') return ['busy', 'Synchronisiere …'];
  if (st.sync === 'offline') return ['warn', 'Offline – wird später synchronisiert'];
  if (st.sync === 'error') return ['err', 'Sync-Fehler: ' + st.syncMsg];
  if (meta.pending) return ['warn', 'Noch nicht synchronisiert'];
  return ['ok', meta.lastSync ? 'Synchronisiert ' + fmtSync(meta.lastSync) : 'Verbunden'];
}
function statusEl() {
  const el = h('button', { class: 'status', type: 'button', onclick: () => { if (st.view !== 'settings') go('settings'); else sync(); } });
  fillStatus(el); return el;
}
function fillStatus(el) { const [s, t] = statusInfo(); el.dataset.s = s; el.textContent = t; }
function renderStatus() { document.querySelectorAll('.status').forEach(fillStatus); }

// ---------- Ansichten ----------
function go(view) { st.view = view; render(); window.scrollTo(0, 0); }
function shiftDay(n) {
  const d = addDays(st.day, n);
  if (d > today()) return;
  st.day = d; st.followToday = dkey(d) === dkey(today()); render();
}
function render() {
  if (st.followToday) st.day = today();
  const v = st.view === 'year' ? viewYear() : st.view === 'trends' ? viewTrends() : st.view === 'settings' ? viewSettings() : viewToday();
  $view.replaceChildren(v);
  document.querySelectorAll('.tabs button').forEach(b => {
    if (b.dataset.view === st.view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

function viewToday() {
  const dk = dkey(st.day), diff = dayDiff(st.day, today());
  const rel = diff === 0 ? 'heute' : diff === -1 ? 'gestern' : '';
  const cats = activeCats();
  const done = cats.filter(c => entry(dk, c.id)).length;
  return h('section', null,
    h('header', { class: 'head' },
      h('div', null,
        h('h1', null, fWeekday.format(st.day)),
        h('p', { class: 'sub' }, fLong.format(st.day), rel ? ' · ' + rel : '', done ? ` · ${done} erledigt` : '')),
      h('div', { class: 'nav' },
        diff !== 0 ? h('button', { class: 'pill', type: 'button', onclick: () => { st.followToday = true; render(); } }, 'Heute') : null,
        h('button', { class: 'icon', type: 'button', 'aria-label': 'Vorheriger Tag', onclick: () => shiftDay(-1) }, chev('l')),
        h('button', { class: 'icon', type: 'button', 'aria-label': 'Nächster Tag', disabled: diff >= 0, onclick: () => shiftDay(1) }, chev('r')))),
    h('div', { class: 'grid' }, cats.map(c => tile(c, dk))),
    h('p', { class: 'hint' }, 'Antippen = erledigt · Lange drücken = Notiz'),
    statusEl());
}

function tile(c, dk) {
  const e = entry(dk, c.id);
  const note = e ? (e.n || (e.a ? 'via ' + (data.cats[e.a]?.name || '') : '')) : '';
  const b = h('button', {
    class: 'tile' + (e ? ' on' : ''), type: 'button', 'aria-pressed': String(!!e),
    style: { '--c': c.color, '--on': onColor(c.color) },
  },
    h('span', { class: 'em', 'aria-hidden': 'true' }, c.emoji),
    h('span', { class: 'tx' }, h('span', { class: 'nm' }, c.name), note ? h('span', { class: 'nt' }, note) : null),
    h('span', { class: 'ck', 'aria-hidden': 'true' }));
  longPress(b, () => noteSheet(c, dk), () => toggle(c, dk));
  return b;
}

function longPress(el, onLong, onTap) {
  let tm = 0, fired = false, x = 0, y = 0;
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    fired = false; x = e.clientX; y = e.clientY; clearTimeout(tm);
    tm = setTimeout(() => { fired = true; swallowClick = true; onLong(); }, 450);
  });
  el.addEventListener('pointermove', e => { if (Math.abs(e.clientX - x) + Math.abs(e.clientY - y) > 10) clearTimeout(tm); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(ev, () => clearTimeout(tm));
  el.addEventListener('click', e => { if (fired) { fired = false; e.preventDefault(); return; } onTap(); });
  el.addEventListener('contextmenu', e => { e.preventDefault(); clearTimeout(tm); if (!fired) { fired = true; onLong(); } });
}

function noteSheet(c, dk) {
  const e = entry(dk, c.id);
  const inp = h('input', { type: 'text', value: e?.n || '', placeholder: 'Notiz (optional)', maxlength: '200', autocomplete: 'off', enterkeyhint: 'done' });
  const doSave = () => {
    const n = inp.value.trim();
    put(dk, c.id, { ...(n ? { n } : {}), ...(e?.a ? { a: e.a } : {}) });
    if (!e) applyImplies(c, dk);
    closeSheet(); changed();
  };
  inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); doSave(); } });
  openSheet(
    h('h3', null, c.emoji + ' ' + c.name),
    h('p', { class: 'sub' }, fFull.format(parse(dk))),
    h('label', { for: 'note' }, 'Notiz'), Object.assign(inp, { id: 'note' }),
    h('div', { class: 'btns' },
      h('button', { class: 'btn primary', type: 'button', onclick: doSave }, e ? 'Speichern' : 'Erledigt + Notiz'),
      e ? h('button', { class: 'btn danger', type: 'button', onclick: () => { closeSheet(); toggle(c, dk); } }, 'Nicht erledigt') : null,
      h('button', { class: 'btn ghost', type: 'button', onclick: closeSheet }, 'Abbrechen')));
}

function periodNav() {
  const end = periodRange(st.period, st.anchor)[1];
  const name = PERIODS.find(p => p[0] === st.period)[1];
  return h('div', { class: 'nav' },
    h('button', { class: 'icon', type: 'button', 'aria-label': (st.period === 'week' ? 'Vorherige ' : 'Vorheriger ') + name, onclick: () => shiftPeriod(-1) }, chev('l')),
    h('button', { class: 'icon', type: 'button', 'aria-label': (st.period === 'week' ? 'Nächste ' : 'Nächster ') + name, disabled: end >= today(), onclick: () => shiftPeriod(1) }, chev('r')));
}
function yearNav() {
  const y = st.anchor.getFullYear(), cur = new Date().getFullYear();
  const shift = n => { const a = new Date(y + n, st.anchor.getMonth(), 1, 12); st.anchor = a > today() ? today() : a; st.sel = null; render(); };
  return h('div', { class: 'nav' },
    h('button', { class: 'icon', type: 'button', 'aria-label': 'Vorheriges Jahr', onclick: () => shift(-1) }, chev('l')),
    h('button', { class: 'icon', type: 'button', 'aria-label': 'Nächstes Jahr', disabled: y >= cur, onclick: () => shift(1) }, chev('r')));
}
function segControl() {
  return h('div', { class: 'seg', role: 'group', 'aria-label': 'Zeitraum' }, PERIODS.map(([k, l]) =>
    h('button', { type: 'button', 'aria-pressed': String(st.period === k), onclick: () => { st.period = k; save(LS.ui, { ...load(LS.ui, {}), period: k }); st.sel = null; render(); } }, l)));
}
const WD = ['M', 'D', 'M', 'D', 'F', 'S', 'S'];

function viewYear() {
  const c = st.detail && data.cats[st.detail];
  if (c) return viewDetail(c);
  const [ps, pe] = periodRange(st.period, st.anchor);
  const counts = countRange(ps, pe);
  const [title, sub] = periodLabel();
  const tk = dkey(today());
  const week = st.period === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(ps, i)) : null;
  // Häufigste zuerst; bei Gleichstand die eigene Reihenfolge
  const cats = sortedCats().filter(x => !x.archived || counts[x.id])
    .sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0) || a.o - b.o);
  const max = Math.max(1, ...cats.map(x => counts[x.id] || 0));
  return h('section', null,
    segControl(),
    h('header', { class: 'head' }, h('div', null, h('h1', null, title), h('p', { class: 'sub' }, sub)), periodNav()),
    cats.map(x => h('button', { class: 'row' + (x.archived ? ' arch' : ''), type: 'button', onclick: () => { st.detail = x.id; st.sel = null; render(); window.scrollTo(0, 0); } },
      h('span', { class: 'em', 'aria-hidden': 'true' }, x.emoji),
      h('span', null, h('span', { class: 'nm' }, x.name), week
        ? h('span', { class: 'wk', style: { '--c': x.color, '--on': onColor(x.color) } }, week.map(d => {
            const k = dkey(d);
            return h('i', { class: (entry(k, x.id) ? 'on' : '') + (k > tk ? ' fut' : '') }, WD[(d.getDay() + 6) % 7]);
          }))
        : h('span', { class: 'bar' }, h('i', { style: { width: (100 * (counts[x.id] || 0) / max) + '%', background: x.color } }))),
      h('span', { class: 'cnt' }, String(counts[x.id] || 0)))),
    h('p', { class: 'hint' }, 'Kategorie antippen für den Jahreskalender'));
}

function viewDetail(c) {
  const y = st.anchor.getFullYear(), t = today(), tk = dkey(t);
  const [ps, pe] = periodRange(st.period, st.anchor);
  const pc = countRange(ps, pe)[c.id] || 0;
  const plabel = st.period === 'week' ? 'in KW ' + isoWeek(ps) : st.period === 'month' ? 'im ' + fMonth.format(ps) : String(y);
  const days = new Set(Object.keys(data.days).filter(dk => dk.startsWith(y + '-') && entry(dk, c.id)));
  const start = new Date(y, 0, 1, 12), end = y === t.getFullYear() ? t : new Date(y, 11, 31, 12);
  const weeks = Math.max(1, (dayDiff(end, start) + 1) / 7);
  const last = lastDay(c.id);
  const months = [];
  for (let m = 0; m < 12; m++) {
    const first = new Date(y, m, 1, 12), dim = new Date(y, m + 1, 0).getDate(), off = (first.getDay() + 6) % 7;
    const cells = []; let cnt = 0;
    for (let i = 0; i < off; i++) cells.push(h('i', { class: 'd x' }));
    for (let d = 1; d <= dim; d++) {
      const dk = `${y}-${pad(m + 1)}-${pad(d)}`, on = days.has(dk); if (on) cnt++;
      cells.push(h('button', {
        type: 'button', class: 'd' + (on ? ' on' : '') + (dk > tk ? ' fut' : '') + (dk === tk ? ' now' : '') + (st.sel === dk ? ' sel' : ''),
        'aria-label': fShort.format(new Date(y, m, d, 12)) + (on ? ', erledigt' : ''),
        onclick: () => { st.sel = dk; render(); },
      }));
    }
    months.push(h('div', { class: 'mon' }, h('h4', null, h('span', null, fMon.format(first).replace('.', '')), cnt ? h('b', null, String(cnt)) : null), h('div', { class: 'g' }, cells)));
  }
  let info;
  if (st.sel) {
    const e = entry(st.sel, c.id);
    const txt = e ? (e.n || 'erledigt') + (e.a ? ` (via ${data.cats[e.a]?.name || ''})` : '') : 'kein Eintrag';
    info = h('div', { class: 'sel-info' },
      h('div', null, h('strong', null, fFull.format(parse(st.sel))), h('p', null, txt)),
      h('button', { class: 'pill', type: 'button', onclick: () => { st.day = parse(st.sel); st.followToday = st.sel === tk; go('today'); } }, 'Tag öffnen'));
  } else info = h('p', { class: 'hint' }, 'Tag antippen für Details');
  return h('section', { style: { '--c': c.color } },
    h('div', { class: 'top' }, h('button', { class: 'pill', type: 'button', onclick: () => { st.detail = null; render(); } }, '‹ Übersicht'), yearNav()),
    h('header', { class: 'dhead' }, h('span', { class: 'em', 'aria-hidden': 'true' }, c.emoji), h('div', null, h('h1', null, c.name), h('p', { class: 'sub' }, String(y)))),
    h('div', { class: 'stats' },
      h('div', { class: 'stat first' }, h('b', null, String(pc)), h('span', null, (pc === 1 ? 'Tag ' : 'Tage ') + plabel)),
      h('div', { class: 'stat' }, h('b', null, fNum.format(days.size / weeks)), h('span', null, 'Ø/Woche ' + y)),
      lastStat(last)),
    h('div', { class: 'months' }, months),
    info);
}

function lastStat(last) {
  if (!last) return h('div', { class: 'stat' }, h('b', null, '–'), h('span', null, 'zuletzt'));
  const n = dayDiff(today(), parse(last));
  return n <= 1
    ? h('div', { class: 'stat' }, h('b', { class: 'sm' }, n === 0 ? 'heute' : 'gestern'), h('span', null, 'zuletzt'))
    : h('div', { class: 'stat' }, h('b', null, String(n)), h('span', null, 'Tage her'));
}

// ---------- Trends: Tage pro Woche, geglättet, letzte Wochen vs. davor ----------
const avg = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const movAvg = (a, k = 4) => a.map((_, i) => avg(a.slice(Math.max(0, i - k + 1), i + 1)));
const signed = d => (d > 0.05 ? '+' : d < -0.05 ? '−' : '±') + fNum.format(Math.abs(d));
function weekSeries(n) {
  const cur = periodRange('week', today())[0];             // Montag der laufenden Woche (zählt noch nicht mit)
  const first = addDays(cur, -7 * n);
  const starts = Array.from({ length: n }, (_, i) => addDays(first, 7 * i));
  const a = dkey(first), b = dkey(addDays(cur, -1)), counts = {};
  for (const dk in data.days) {
    if (dk < a || dk > b) continue;
    const wi = Math.floor(dayDiff(parse(dk), first) / 7);
    for (const id in data.days[dk]) if (!data.days[dk][id].d) (counts[id] ||= Array(n).fill(0))[wi]++;
  }
  return { starts, counts, end: addDays(cur, -1) };
}
function trendOf(s) {
  const w = Math.max(2, Math.round(s.length / 4));
  const last = avg(s.slice(-w)), prev = avg(s.slice(-2 * w, -w));
  return { last, prev, delta: last - prev, w, dir: last - prev >= 0.5 ? 'up' : last - prev <= -0.5 ? 'down' : 'flat' };
}
function svgEl(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  for (const c of kids) el.append(c);
  return el;
}
function sparkline(s, color) {
  const n = s.length, H = Math.max(3, ...s);                // eigene Skala pro Kategorie, damit die Form sichtbar wird
  const svg = svgEl('svg', { viewBox: `0 0 ${n} ${H}`, preserveAspectRatio: 'none', class: 'spark', 'aria-hidden': 'true' });
  s.forEach((v, i) => { if (v) svg.append(svgEl('rect', { x: i + 0.18, y: H - v, width: 0.64, height: v, fill: color, 'fill-opacity': '0.22' })); });
  svg.append(svgEl('polyline', { points: movAvg(s).map((v, i) => `${i + 0.5},${H - v}`).join(' '), fill: 'none', stroke: color, 'stroke-width': '2.5', 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  return svg;
}
function bigChart(starts, s, color) {
  const W = 340, H = 180, L = 20, R = 4, T = 8, B = 20, n = s.length, max = 7;
  const pw = W - L - R, ph = H - T - B, bw = pw / n, y = v => T + ph - (v / max) * ph;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'big', role: 'img', 'aria-label': 'Tage pro Woche' });
  for (const g of [0, 2, 4, 6]) {
    svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(g), y2: y(g), class: 'grid' }));
    const t = svgEl('text', { x: L - 6, y: y(g) + 3.5, 'text-anchor': 'end' }); t.textContent = String(g); svg.append(t);
  }
  s.forEach((v, i) => { if (v) svg.append(svgEl('rect', { x: L + i * bw + bw * 0.15, y: y(v), width: bw * 0.7, height: (v / max) * ph, rx: Math.min(2, bw * 0.2), fill: color, 'fill-opacity': '0.25' })); });
  svg.append(svgEl('polyline', { points: movAvg(s).map((v, i) => `${L + (i + 0.5) * bw},${y(v)}`).join(' '), fill: 'none', stroke: color, 'stroke-width': '3', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  let lastM = -1;
  starts.forEach((d, i) => {
    const m = d.getMonth();
    if (m === lastM) return; lastM = m;
    if (i === 0 && d.getDate() > 7) return;
    if (n > 30 && m % 2) return;
    const t = svgEl('text', { x: L + (i + 0.5) * bw, y: H - 5, 'text-anchor': 'middle' }); t.textContent = fMon.format(d).replace('.', ''); svg.append(t);
  });
  return svg;
}
function trendSeg() {
  return h('div', { class: 'seg', role: 'group', 'aria-label': 'Zeitraum' }, TREND_RANGES.map(([k, l]) =>
    h('button', { type: 'button', 'aria-pressed': String(st.trendWeeks === k), onclick: () => { st.trendWeeks = k; save(LS.ui, { ...load(LS.ui, {}), trendWeeks: k }); render(); } }, l)));
}
function viewTrends() {
  const n = st.trendWeeks, { starts, counts, end } = weekSeries(n);
  const items = activeCats().map(c => { const s = counts[c.id] || Array(n).fill(0); return { c, s, tr: trendOf(s) }; }).filter(x => x.s.some(v => v));
  const dc = st.trendDetail && items.find(x => x.c.id === st.trendDetail);
  if (dc) return viewTrendDetail(dc, starts, end);
  const w = trendOf(Array(n).fill(0)).w;
  const card = ({ c, s, tr }) => h('button', { class: 'trow', type: 'button', onclick: () => { st.trendDetail = c.id; render(); window.scrollTo(0, 0); } },
    h('span', { class: 'thead' },
      h('span', { class: 'em', 'aria-hidden': 'true' }, c.emoji), h('span', { class: 'nm' }, c.name),
      h('span', { class: 'delta ' + tr.dir, style: { '--c': c.color } }, (tr.dir === 'up' ? '↑ ' : tr.dir === 'down' ? '↓ ' : '→ ') + signed(tr.delta))),
    sparkline(s, c.color),
    h('span', { class: 'tsub' }, `Ø ${fNum.format(tr.last)} Tage pro Woche · vorher ${fNum.format(tr.prev)}`));
  const group = (title, list) => list.length ? [h('h2', null, title), list.map(card)] : null;
  const by = f => (a, b) => f(b) - f(a);
  return h('section', null,
    trendSeg(),
    h('header', { class: 'head' }, h('div', null, h('h1', null, 'Trends'), h('p', { class: 'sub' }, `Letzte ${w} Wochen im Vergleich zu den ${w} davor`))),
    group('Nimmt zu', items.filter(x => x.tr.dir === 'up').sort(by(x => x.tr.delta))),
    group('Nimmt ab', items.filter(x => x.tr.dir === 'down').sort(by(x => -x.tr.delta))),
    group('Stabil', items.filter(x => x.tr.dir === 'flat').sort(by(x => x.tr.last))),
    items.length ? null : h('p', { class: 'hint' }, 'Noch keine Einträge in diesem Zeitraum – Trends erscheinen nach ein paar Wochen.'),
    h('p', { class: 'hint' }, `Balken: Tage pro Woche · Linie: Ø über 4 Wochen · bis ${fShort.format(end)}`));
}
function viewTrendDetail({ c, s, tr }, starts, end) {
  return h('section', { style: { '--c': c.color } },
    h('div', { class: 'top' }, h('button', { class: 'pill', type: 'button', onclick: () => { st.trendDetail = null; render(); } }, '‹ Trends')),
    h('header', { class: 'dhead' }, h('span', { class: 'em', 'aria-hidden': 'true' }, c.emoji),
      h('div', null, h('h1', null, c.name), h('p', { class: 'sub' }, `${TREND_RANGES.find(r => r[0] === st.trendWeeks)[1]} bis ${fShort.format(end)}`))),
    h('div', { class: 'stats' },
      h('div', { class: 'stat first' }, h('b', null, fNum.format(tr.last)), h('span', null, `Ø letzte ${tr.w} Wo.`)),
      h('div', { class: 'stat' }, h('b', null, fNum.format(tr.prev)), h('span', null, `Ø ${tr.w} Wo. davor`)),
      h('div', { class: 'stat' }, h('b', { class: 'delta ' + tr.dir }, signed(tr.delta)), h('span', null, 'Veränderung'))),
    h('div', { class: 'chart' }, bigChart(starts, s, c.color)),
    h('p', { class: 'hint' }, 'Balken: Tage pro Woche · Linie: Ø über 4 Wochen'));
}

function viewSettings() {
  return h('section', null,
    h('header', { class: 'head' }, h('h1', null, 'Einstellungen')),
    h('h2', null, 'Sync mit GitHub'),
    syncReady() ? syncCard() : syncForm(),
    h('h2', null, 'Kategorien'),
    h('div', { class: 'card' },
      sortedCats().map((c, i, arr) => h('div', { class: 'crow' },
        h('button', { class: 'main', type: 'button', onclick: () => catSheet(c) },
          h('span', { class: 'sw', style: { background: c.color } }),
          h('span', null, c.emoji + ' ' + c.name),
          c.archived ? h('span', { class: 'tag' }, 'archiviert') : (c.implies.length ? h('span', { class: 'tag' }, '+' + c.implies.length) : null)),
        h('button', { class: 'mv', type: 'button', 'aria-label': 'Nach oben', disabled: i === 0, onclick: () => swap(c, arr[i - 1]) }, '↑'),
        h('button', { class: 'mv', type: 'button', 'aria-label': 'Nach unten', disabled: i === arr.length - 1, onclick: () => swap(c, arr[i + 1]) }, '↓'))),
      h('button', { class: 'add', type: 'button', onclick: () => catSheet(null) }, '+ Neue Kategorie')),
    h('h2', null, 'Export'),
    h('div', { class: 'card pad' },
      h('div', { class: 'btns', style: { 'margin-top': '0' } },
        h('button', { class: 'btn', type: 'button', onclick: exportCSV }, 'CSV exportieren'),
        h('button', { class: 'btn', type: 'button', onclick: exportJSON }, 'Backup sichern'),
        h('button', { class: 'btn', type: 'button', onclick: importJSON }, 'Backup einlesen')),
      h('p', { class: 'small' }, 'CSV und Backup sind unverschlüsselt. Einlesen ergänzt nur fehlende Einträge und Kategorien – Vorhandenes wird weder geändert noch gelöscht.')),
    h('p', { class: 'small foot' }, 'Done speichert alles auf diesem Gerät. Mit Sync liegt im GitHub-Repo nur eine mit deiner Passphrase verschlüsselte Datei (PBKDF2 + AES-256-GCM).'),
    h('div', { class: 'foot vrow' },
      h('span', { class: 'small version' }, 'Version ' + VERSION),
      h('button', { class: 'pill', type: 'button', onclick: e => hardReload(e.currentTarget) }, 'Neu laden')));
}

const draft = {};   // Formularwerte überleben ein Neuzeichnen (nur im Arbeitsspeicher)
function syncForm() {
  const f = {};
  const field = (id, lab, type, val, ph) => {
    const inp = h('input', { id, type, value: draft[id] ?? val ?? '', placeholder: ph || '', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
    inp.addEventListener('input', () => { draft[id] = inp.value; });
    return [h('label', { for: id }, lab), f[id] = inp];
  };
  const err = h('p', { class: 'err', hidden: true });
  const btn = h('button', { class: 'btn primary', type: 'button' }, 'Verbinden');
  btn.addEventListener('click', async () => {
    err.hidden = true;
    const c = { owner: f.owner.value.trim(), repo: f.repo.value.trim() || 'done-data', path: f.path.value.trim().replace(/^\/+/, '') || 'done.json', token: f.token.value.trim() };
    const p1 = f.pass.value, p2 = f.pass2.value;
    const fail = m => { err.textContent = m; err.hidden = false; btn.disabled = false; btn.textContent = 'Verbinden'; };
    if (!c.owner || !c.token) return fail(!c.owner ? 'Bitte GitHub-Benutzer ausfüllen.' : 'Bitte Token ausfüllen.');
    if (p1.length < 10) return fail('Passphrase: mindestens 10 Zeichen.');
    if (p1 !== p2) return fail('Die Passphrasen stimmen nicht überein.');
    btn.disabled = true; btn.textContent = 'Verbinde …';
    try { await connect(c, p1); } catch (e) { fail(errMsg(e)); }
  });
  return h('div', { class: 'card pad' },
    h('p', { class: 'small', style: { 'margin-top': '0' } }, 'Privates Repo + fine-grained Token (nur dieses Repo, „Contents: Read and write“). Die Passphrase verlässt das Gerät nie – ohne sie sind die Daten nicht wiederherstellbar.'),
    h('div', { class: 'cols' }, h('div', null, field('owner', 'GitHub-Benutzer', 'text', cfg?.owner)), h('div', null, field('repo', 'Privates Repo', 'text', cfg?.repo || 'done-data'))),
    field('path', 'Datei', 'text', cfg?.path || 'done.json'),
    field('token', 'Token', 'password', '', 'github_pat_…'),
    field('pass', 'Passphrase', 'password'),
    field('pass2', 'Passphrase wiederholen', 'password'),
    err, h('div', { class: 'btns' }, btn));
}

async function assertPrivate(c, msg) {
  const r = await api(c, repoUrl(c));
  if (!r.ok) throw new HttpErr(r.status);
  const repo = await r.json();
  if (repo.private !== true) throw new Error(msg);
}

async function connect(c, pass) {
  await assertPrivate(c, 'Dieses Repo ist öffentlich – bitte ein privates nehmen.');
  const f = await getFile(c);
  let ki, raw;
  if (f) {
    const file = parseFile(f.text);
    ki = { salt: file.kdf.salt, iter: file.kdf.iter };
    raw = await derive(pass, unb64(ki.salt), ki.iter);
    try { await unseal(file, await aesKey(raw)); } catch { throw new Error('Die Passphrase passt nicht zur vorhandenen Datei.'); }
  } else {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    ki = { salt: b64(salt), iter: ITER };
    raw = await derive(pass, salt, ITER);
  }
  ki.raw = b64(raw);
  cfg = c; keyInfo = ki; cryptoKey = await aesKey(raw);
  save(LS.cfg, cfg); save(LS.key, keyInfo);
  for (const k in draft) delete draft[k];
  toast(f ? 'Verbunden – Daten werden geladen' : 'Verbunden – Datei wird angelegt');
  render();
  await sync();
}

function syncCard() {
  return h('div', { class: 'card pad' },
    h('div', { class: 'repo' }, `${cfg.owner}/${cfg.repo}/${cfg.path}`),
    statusEl(),
    h('div', { class: 'btns' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => sync() }, 'Jetzt synchronisieren'),
      h('button', { class: 'btn danger', type: 'button', onclick: async () => {
        if (!(await ask('Sync trennen?', 'Token und Schlüssel werden von diesem Gerät gelöscht. Deine Einträge bleiben hier und im Repo erhalten.', 'Trennen', true))) return;
        cfg = { owner: cfg.owner, repo: cfg.repo, path: cfg.path }; save(LS.cfg, cfg);
        keyInfo = null; cryptoKey = null; drop(LS.key); setSync('idle'); render();
      } }, 'Trennen')));
}

// Offline-Cache leeren und frisch vom Server laden – nur wenn der Server erreichbar ist.
async function hardReload(btn) {
  btn.disabled = true; btn.textContent = 'Lade …';
  try {
    // Query-Parameter: geht am Service Worker vorbei direkt ans Netz – offline schlägt das fehl.
    const r = await fetch('index.html?ping=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error();
    const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
    if (reg) await reg.update().catch(() => {});
    if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
    location.reload();
  } catch {
    btn.disabled = false; btn.textContent = 'Neu laden';
    toast('Keine Verbindung – bitte später nochmal');
  }
}

function swap(a, b) {
  if (!b) return;
  const t = Date.now(), o = a.o;
  data.cats[a.id] = { ...a, o: b.o, t };
  data.cats[b.id] = { ...b, o, t };
  changed();
}

function catSheet(c) {
  const isNew = !c;
  const name = h('input', { id: 'cn', type: 'text', value: c?.name || '', maxlength: '40', autocomplete: 'off' });
  const emoji = h('input', { id: 'ce', type: 'text', value: c?.emoji || '', maxlength: '16', autocomplete: 'off' });
  const color = h('input', { id: 'cc', type: 'color', value: c?.color || '#3B6FD8' });
  const others = sortedCats().filter(x => x.id !== c?.id && !x.archived);
  const checks = others.map(x => h('input', { type: 'checkbox', value: x.id, checked: !!c?.implies.includes(x.id) }));
  const arch = h('input', { type: 'checkbox', checked: !!c?.archived });
  const err = h('p', { class: 'err', hidden: true });
  const doSave = () => {
    const n = name.value.trim();
    if (!n) { err.textContent = 'Bitte einen Namen eingeben.'; err.hidden = false; return; }
    const id = c?.id || (n.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'kat') + '-' + Math.random().toString(36).slice(2, 6);
    data.cats[id] = {
      id, name: n, emoji: emoji.value.trim().slice(0, 16), color: RE_COLOR.test(color.value) ? color.value : '#6B7280',
      implies: checks.filter(x => x.checked).map(x => x.value),
      archived: arch.checked, o: c ? c.o : Math.max(-1, ...Object.values(data.cats).map(x => x.o)) + 1, t: Date.now(),
    };
    closeSheet(); changed();
  };
  openSheet(
    h('h3', null, isNew ? 'Neue Kategorie' : 'Kategorie bearbeiten'),
    h('label', { for: 'cn' }, 'Name'), name,
    h('div', { class: 'cols' }, h('div', null, h('label', { for: 'ce' }, 'Emoji'), emoji), h('div', { class: 'fix' }, h('label', { for: 'cc' }, 'Farbe'), color)),
    others.length ? h('label', null, 'Zählt automatisch auch als') : null,
    others.map((x, i) => h('label', { class: 'check' }, checks[i], x.emoji + ' ' + x.name)),
    isNew ? null : h('label', { class: 'check' }, arch, 'Archiviert (ausgeblendet, Daten bleiben)'),
    err,
    h('div', { class: 'btns' },
      h('button', { class: 'btn primary', type: 'button', onclick: doSave }, 'Speichern'),
      h('button', { class: 'btn ghost', type: 'button', onclick: closeSheet }, 'Abbrechen')));
}

// ---------- Export / Import ----------
async function saveFile(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = h('a', { href: URL.createObjectURL(file), download: name });
  document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
function exportCSV() {
  const cell = v => { v = String(v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[;"\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const rows = [['Datum', 'Kategorie', 'Notiz', 'Automatisch durch']];
  for (const dk of Object.keys(data.days).sort()) for (const c of sortedCats()) {
    const e = entry(dk, c.id);
    if (e) rows.push([dk, c.name, e.n || '', e.a ? (data.cats[e.a]?.name || e.a) : '']);
  }
  saveFile(`done-${dkey(today())}.csv`, '﻿' + rows.map(r => r.map(cell).join(';')).join('\r\n'), 'text/csv');
}
function exportJSON() { saveFile(`done-backup-${dkey(today())}.json`, JSON.stringify({ app: APP, v: 1, data }), 'application/json'); }
// Import ergänzt nur: neue Kategorien und Einträge, die lokal noch gar nicht vorkommen.
// Vorhandenes (auch Löschungen) bleibt unangetastet, Löschungen aus dem Backup werden ignoriert,
// Zeitstempel in der Zukunft werden verworfen.
function importAdditive(local, imp) {
  const limit = Date.now() + 5 * 60e3;
  const out = { v: 1, cats: { ...local.cats }, days: {} };
  for (const dk in local.days) out.days[dk] = { ...local.days[dk] };
  let cats = 0, entries = 0, skipped = 0;
  for (const [id, c] of Object.entries(imp.cats)) {
    if (out.cats[id]) continue;
    if (c.t > limit) { skipped++; continue; }
    out.cats[id] = c; cats++;
  }
  for (const [dk, day] of Object.entries(imp.days)) for (const [id, e] of Object.entries(day)) {
    if (e.d || out.days[dk]?.[id]) continue;
    if (e.t > limit) { skipped++; continue; }
    (out.days[dk] ||= {})[id] = e; entries++;
  }
  return { data: out, cats, entries, skipped };
}
function importJSON() {
  const inp = h('input', { type: 'file', accept: 'application/json,.json' });
  inp.addEventListener('change', async () => {
    let r;
    try {
      const j = JSON.parse(await inp.files[0].text());
      if (j.app !== APP) throw new Error();
      r = importAdditive(data, sanitize(j.data));
    } catch { toast('Das ist keine gültige Done-Sicherung'); return; }
    if (!r.cats && !r.entries) { toast(r.skipped ? `Nichts übernommen – ${r.skipped} Einträge mit Zeitstempel in der Zukunft ignoriert` : 'Nichts Neues im Backup'); return; }
    const txt = `${r.entries} neue Einträge und ${r.cats} neue Kategorien werden ergänzt. Vorhandene Einträge werden nicht geändert oder gelöscht.`
      + (r.skipped ? ` ${r.skipped} Einträge mit Zeitstempel in der Zukunft werden ignoriert.` : '');
    if (!(await ask('Backup einlesen?', txt, 'Ergänzen'))) return;
    data = r.data; changed(); toast('Backup eingelesen');
  });
  inp.click();
}

// ---------- Start ----------
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
  if (b.dataset.view === 'year' && st.view === 'year') st.detail = null;
  if (b.dataset.view === 'today' && st.view === 'today') st.followToday = true;
  go(b.dataset.view);
}));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (st.view !== 'settings') render(); sync(); } });
window.addEventListener('online', () => sync());
window.addEventListener('storage', e => { if (e.key === LS.data) { data = load(LS.data, data); render(); } });
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

(async () => {
  if (keyInfo?.raw) { try { cryptoKey = await aesKey(unb64(keyInfo.raw)); } catch { cryptoKey = null; } }
  render();
  sync();
})();
})();
