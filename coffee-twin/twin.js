// XR_009 offline twin (from XR_007): what twin_service.py (XR_006) did on the PC, now in the page, so the app runs on the headset alone.
// Data comes with the app (data/scene.json, questions.json, requests.json, pick.bin); logs stay on the headset
// (localStorage) until "Sync logs" sends them to the PC (sync_service.py, POST /api/sync).
const KEY = 'xr009_log_v1';             // {sessions:[], answers:[], service:[]}, each record has uid and synced
const DEVICE_KEY = 'xr009_device';

const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const rnd = n => Math.floor(Math.random() * n);
const uid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

function loadLog() {
  try { const l = JSON.parse(localStorage.getItem(KEY)); if (l && l.sessions) return l; } catch (e) { }
  // first start after an update of the installed app: take over the XR_007 log (records keep their uid and synced flag)
  try {
    const o = JSON.parse(localStorage.getItem('xr007_log_v1'));
    if (o && o.sessions) { localStorage.setItem(KEY, JSON.stringify(o)); return o; }
  } catch (e) { }
  return { sessions: [], answers: [], service: [] };
}
function saveLog(l) { localStorage.setItem(KEY, JSON.stringify(l)); }
export function deviceId() {
  let d = localStorage.getItem(DEVICE_KEY) || localStorage.getItem('xr007_device');
  if (!d) { d = 'quest-' + Math.random().toString(36).slice(2, 8); localStorage.setItem(DEVICE_KEY, d); }
  return d;
}

// "a {name}" -> "an apple" etc., as question_for() in twin_service.py
function questionFor(o, types) {
  const name = o.name, second = o.second_opinion || '';
  const key = o.ask && name === 'other object' ? 'is_it_second' : name === 'other object' ? 'what_is_it' : o.ask ? 'which_name' : 'confirm';
  const t = types[key], words = { name, second };
  const an = w => (/^[aeiou]/i.test(w) ? 'an ' : 'a ') + w;
  const fill = s => s.replace(/\ba \{(name|second)\}/g, (_, k) => an(words[k])).replace(/\{(name|second)\}/g, (_, k) => words[k]);
  return { type: key, text: fill(t.text), answers: t.answers.map(a => ({ ...a, label: fill(a.label) })) };
}

export async function loadTwin(base = 'data/') {
  const get = async f => { const r = await fetch(base + f); if (!r.ok) throw new Error(f + ': ' + r.status); return r; };
  const [scene, cfg, reqs, pickBuf] = await Promise.all([
    get('scene.json').then(r => r.json()), get('questions.json').then(r => r.json()),
    get('requests.json').then(r => r.json()), get('pick.bin').then(r => r.arrayBuffer())]);
  const n = new Int32Array(pickBuf, 0, 1)[0];
  const PXYZ = new Int16Array(pickBuf, 4, n * 3), POBJ = new Int16Array(pickBuf, 4 + n * 6, n);   // mm, object label per triangle
  const types = cfg.types, unclearOnly = cfg.ask_only_when_unclear !== false;
  const ORDERS = ['disagreement', 'lowest_quality', 'walking', 'random'];

  function objects() {
    const answered = {};
    for (const a of loadLog().answers) answered[a.object] = a;
    for (const o of scene.objects) {
      o.question = (unclearOnly && !o.ask) ? null : questionFor(o, types);
      o.last_answer = answered[o.id] || null;
    }
    return scene;
  }
  objects();
  const byId = () => Object.fromEntries(scene.objects.map(o => [o.id, o]));

  // service jobs only go on objects the twin is sure of (job_hold() in twin_service.py)
  function jobHold(r, o) {
    if (!o) return { ready: false, hold: 'object not in the twin' };
    const a = o.last_answer, person = a && a.answer !== 'skip' ? a.name : null;
    if (o.question && !person) return { ready: false, hold: `the twin is not sure this is a ${r.expects[0]}` };
    const name = person || o.name;
    if (r.expects && !r.expects.includes(name)) return { ready: false, hold: `${person ? 'a person' : 'the twin'} says this is a ${name}` };
    return { ready: true, hold: null };
  }

  function newSession({ who, where, order }) {
    const d = new Date(), p = (x, k = 2) => String(x).padStart(k, '0');
    const rec = { uid: uid(), session: `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(rnd(1000), 3)}`,
                  time: nowIso(), order: ORDERS.includes(order) ? order : (cfg.order || 'disagreement'),
                  who: who || 'unknown', where: where || 'remote', client: deviceId(), synced: false };
    const l = loadLog(); l.sessions.push(rec); saveLog(l);
    return rec;
  }

  function requests(session) {
    const done = new Set(loadLog().service.filter(e => e.session === session && e.event === 'done').map(e => e.request));
    const ids = byId();
    return reqs.requests.map(r => ({ ...r, done: done.has(r.id), ...jobHold(r, ids[r.object]) }));
  }

  function logService(a) {
    const rec = { uid: uid(), time: nowIso(), session: a.session, request: a.request, object: a.object, event: a.event,
                  seconds: a.seconds, who: a.who || 'unknown', where: a.where || 'remote', device: a.device, client: deviceId(), synced: false };
    if (a.detail !== undefined) rec.detail = a.detail;      // XR_008: alignment quality for event 'align'
    const l = loadLog(); l.service.push(rec); saveLog(l);
    return { ok: true, saved: rec };
  }

  function answer(a) {
    const ids = new Set(scene.objects.filter(o => o.question).map(o => o.id));
    if (!ids.has(a.object) || !a.answer) return { error: 'need a known object and an answer' };
    const rec = { uid: uid(), time: nowIso(), object: a.object, type: a.type, question: a.question, answer: a.answer, name: a.name,
                  who: a.who || 'unknown', where: a.where || 'remote', device: a.device, session: a.session, order: a.order,
                  guided: a.guided, context: a.context, seconds: a.seconds, client: deviceId(), synced: false };
    const l = loadLog(); l.answers.push(rec); saveLog(l);
    return { ok: true, saved: rec };
  }

  // first surface the ray meets, by the triangle centres (pick() in twin_service.py); o, d in the laser frame (m)
  function pick(o, d) {
    const dl = Math.hypot(d[0], d[1], d[2]), dx = d[0] / dl, dy = d[1] / dl, dz = d[2] / dl;
    const hits = [], ts = [];
    let t0 = Infinity;
    for (let k = 0, j = 0; k < n; k++, j += 3) {
      const vx = PXYZ[j] / 1000 - o[0], vy = PXYZ[j + 1] / 1000 - o[1], vz = PXYZ[j + 2] / 1000 - o[2];
      const t = vx * dx + vy * dy + vz * dz;
      if (t <= 0.05) continue;
      const tol = Math.max(0.03, 0.012 * t), perp2 = vx * vx + vy * vy + vz * vz - t * t;
      if (perp2 < tol * tol) { hits.push(k); ts.push(t); if (t < t0) t0 = t; }
    }
    if (!hits.length) return null;
    const cnt = new Map(); let nIn = 0, nLab = 0;
    for (let i = 0; i < hits.length; i++) {
      if (ts[i] >= t0 + 0.08) continue;           // the surface the ray meets first (8 cm deep) votes
      nIn++;
      const lab = POBJ[hits[i]];
      if (lab >= 0) { nLab++; cnt.set(lab, (cnt.get(lab) || 0) + 1); }
    }
    if (nLab < 0.3 * nIn) return { label_id: null, dist: t0 };
    let best = null, bc = -1;
    for (const [lab, c] of cnt) if (c > bc) { best = lab; bc = c; }
    return { label_id: best, dist: t0 };
  }

  // unclear objects not yet answered in this session, in the chosen order (ordered_open() in twin_service.py)
  function next(session, order, pos) {
    order = ORDERS.includes(order) ? order : (cfg.order || 'disagreement');
    const done = new Set(loadLog().answers.filter(a => a.session === session).map(a => a.object));
    let objs = objects().objects.filter(o => o.question && !done.has(o.id));
    if (order === 'random') {
      let s = [...session].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);   // seeded by the session
      const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
      objs.sort((a, b) => a.id < b.id ? -1 : 1);
      for (let i = objs.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [objs[i], objs[j]] = [objs[j], objs[i]]; }
    } else if (order === 'lowest_quality') {
      objs.sort((a, b) => (a.score || 0) - (b.score || 0));
    } else if (order === 'walking') {
      let here = pos ? pos.slice(0, 2) : objs.length ? objs[0].centroid.slice(0, 2) : [0, 0];
      const rest = [...objs], out = [];
      while (rest.length) {
        let j = 0, bd = Infinity;
        rest.forEach((o, k) => { const dd = Math.hypot(o.centroid[0] - here[0], o.centroid[1] - here[1]); if (dd < bd) { bd = dd; j = k; } });
        out.push(rest.splice(j, 1)[0]); here = out[out.length - 1].centroid.slice(0, 2);
      }
      objs = out;
    } else {
      const key = o => [o.name === 'other object' ? 1 : 0, o.agreement !== 'differ' ? 1 : 0, o.score || 0];
      objs.sort((a, b) => { const ka = key(a), kb = key(b); for (let i = 0; i < 3; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i]; return 0; });
    }
    const total = scene.objects.filter(o => o.question).length;
    return { order, open: objs.length, total, next: objs.length ? objs[0].id : null, list: objs.map(o => o.id) };
  }

  return { scene, objects, newSession, requests, logService, answer, pick, next, ORDERS };
}

// ---------------------------------------------------------------- logs: count, sync to the PC, export
export function unsynced() {
  const l = loadLog();
  return ['sessions', 'answers', 'service'].reduce((s, k) => s + l[k].filter(r => !r.synced).length, 0);
}

// send everything not yet synced; the PC keeps records by uid, so sending twice is harmless
export async function syncLogs(url) {
  const l = loadLog(), body = { device: deviceId(), time: nowIso() };
  for (const k of ['sessions', 'answers', 'service']) body[k] = l[k].filter(r => !r.synced);
  const n = body.sessions.length + body.answers.length + body.service.length;
  if (!n) return { ok: true, sent: 0 };
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
    const j = await r.json();
    if (!j.ok) return { ok: false, error: j.error || 'refused' };
    const got = new Set(j.uids || []), l2 = loadLog();
    for (const k of ['sessions', 'answers', 'service']) for (const rec of l2[k]) if (got.has(rec.uid)) rec.synced = true;
    saveLog(l2);
    return { ok: true, sent: got.size };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'PC not reachable' : String(e.message || e) };
  } finally { clearTimeout(timer); }
}

export function exportLogs() { return JSON.stringify({ device: deviceId(), time: nowIso(), ...loadLog() }, null, 1); }
