'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const Games = require('./games')(require('./questions'));

const PORT = +process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const MAX_PER_IP = +process.env.MAX_CONN_PER_IP || 6;
const PUB = path.join(__dirname, 'public');

const TAGS = ['gm', 'sp', 'mv', 'tc', 'ms', 'tr'];
const REASONS = ['إساءة أو ألفاظ نابية', 'رسائل مزعجة (سبام)', 'محتوى غير لائق', 'تحرش أو تهديد', 'شك أنه قاصر'];
const LINK_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|me|co|ly|gg|xyz|app|link|sa)\b)/i;

/* ================= التخزين ================= */
const DB_FILE = path.join(DATA_DIR, 'data.json');
let DB = {
  salt: crypto.randomBytes(16).toString('hex'),
  settings: { paused: false, maxLen: 400, notice: '', blockLinks: true },
  bans: {}, reports: [], total: 0, days: {}
};
try {
  const j = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  DB = { ...DB, ...j, settings: { ...DB.settings, ...(j.settings || {}) } };
} catch (e) { /* أول تشغيل */ }

function saveNow() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(DB));
    fs.renameSync(tmp, DB_FILE);
  } catch (e) { console.error('تعذر الحفظ:', e.message); }
}
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(saveNow, 500); }

/* ================= أدوات ================= */
const rid = () => crypto.randomBytes(6).toString('hex');
const hash = s => crypto.createHash('sha256').update(DB.salt + s).digest('hex').slice(0, 24);
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const clean = s => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Riyadh' });
const send = (c, o) => { if (c && c.ws.readyState === 1) c.ws.send(JSON.stringify(o)); };
const pubSettings = () => ({ paused: DB.settings.paused, maxLen: DB.settings.maxLen, notice: DB.settings.notice });

const clients = new Set();
const queue = [];
const rooms = new Set();
const ipCount = new Map();
const loginFails = new Map();

function isBanned(uid, ip) {
  return Object.values(DB.bans).some(b => (b.uid && b.uid === uid) || (b.ip && b.ip === ip));
}

function stats() {
  let on = 0, w = 0;
  for (const c of clients) if (c.nick) { on++; if (c.st === 'search') w++; }
  return { on, w, chats: rooms.size, today: DB.days[today()] || 0, total: DB.total, pending: DB.reports.length, bans: Object.keys(DB.bans).length };
}

let onlineT = null;
function bumpOnline() {
  if (onlineT) return;
  onlineT = setTimeout(() => {
    onlineT = null;
    const n = [...clients].filter(c => c.nick).length;
    for (const c of clients) if (c.nick) send(c, { t: 'online', n });
  }, 800);
}

/* ================= المطابقة ================= */
function compat(a, b) {
  const waited = Date.now() - Math.min(a.since, b.since);
  if ((a.lastPartner === b.id || b.lastPartner === a.id) && waited < 15000) return false;
  if (!a.tags.length || !b.tags.length) return true;
  if (a.tags.some(t => b.tags.includes(t))) return true;
  return waited > 8000;
}

function tryMatch() {
  for (let i = 0; i < queue.length; i++) {
    for (let j = i + 1; j < queue.length; j++) {
      if (compat(queue[i], queue[j])) {
        const b = queue.splice(j, 1)[0];
        const a = queue.splice(i, 1)[0];
        pair(a, b);
        return tryMatch();
      }
    }
  }
}
setInterval(tryMatch, 2000);

function pair(a, b) {
  const room = { a, b, game: null, log: [] };
  rooms.add(room);
  a.room = b.room = room;
  a.partner = b; b.partner = a;
  a.st = b.st = 'chat';
  const shared = a.tags.filter(t => b.tags.includes(t));
  send(a, { t: 'matched', nick: b.nick, shared });
  send(b, { t: 'matched', nick: a.nick, shared });
  DB.total++;
  const d = today();
  DB.days[d] = (DB.days[d] || 0) + 1;
  const keys = Object.keys(DB.days).sort();
  while (keys.length > 60) delete DB.days[keys.shift()];
  save();
}

function dequeue(c) { const i = queue.indexOf(c); if (i >= 0) queue.splice(i, 1); }

function closeGame(room, silent) {
  if (!room.game) return;
  Games.stop(room.game);
  room.game = null;
  if (!silent) { send(room.a, { t: 'game', v: null }); send(room.b, { t: 'game', v: null }); }
}

function leaveRoom(c, why) {
  const room = c.room;
  if (!room) return;
  const o = c.partner;
  closeGame(room, true);
  rooms.delete(room);
  c.room = c.partner = null;
  c.lastPartner = o.id;
  o.room = o.partner = null;
  o.lastPartner = c.id;
  o.st = 'ended';
  send(o, { t: 'ended', text: why === 'disconnect' ? 'انقطع اتصال ' + c.nick : 'غادر ' + c.nick + ' المحادثة' });
}

function startSearch(c) {
  if (!c.nick) return;
  if (DB.settings.paused && !c.isAdmin) return send(c, { t: 'toast', text: DB.settings.notice || 'المنصة متوقفة مؤقتاً للصيانة' });
  leaveRoom(c, 'next');
  dequeue(c);
  c.st = 'search';
  c.since = Date.now();
  queue.push(c);
  send(c, { t: 'searching' });
  tryMatch();
}

function toIdle(c) {
  leaveRoom(c, 'end');
  dequeue(c);
  c.st = 'idle';
  send(c, { t: 'idle' });
}

function kick(c) {
  leaveRoom(c, 'banned');
  dequeue(c);
  c.st = 'banned';
  send(c, { t: 'banned' });
}

/* ================= الألعاب ================= */
function pushGame(room) {
  const g = room.game;
  if (!g) return;
  send(room.a, { t: 'game', v: Games.view(g, room.a.id) });
  send(room.b, { t: 'game', v: Games.view(g, room.b.id) });
}

function handleGame(c, m) {
  const room = c.room, o = c.partner;
  if (!room || c.st !== 'chat') return;
  const k = m.k;

  if (k === 'inv') {
    if (!Games.NAMES[m.game]) return;
    if (room.game && room.game.st !== 'over') return send(c, { t: 'toast', text: 'فيه لعبة شغالة' });
    if (room.game) Games.stop(room.game);
    room.game = Games.create(m.game, c.id);
    return pushGame(room);
  }

  const g = room.game;
  if (!g) return;

  if (k === 'acc') {
    if (g.st !== 'wait' || c.id === g.host) return;
    Games.start(g, c.id, () => pushGame(room));
    return pushGame(room);
  }
  if (k === 'rej') {
    if (g.st === 'wait' && c.id !== g.host) {
      send(o, { t: 'toast', text: c.nick + ' رفض اللعب' });
      closeGame(room);
    }
    return;
  }
  if (k === 'end') {
    if (g.st !== 'wait' && g.st !== 'over') send(o, { t: 'toast', text: c.nick + ' أنهى اللعبة' });
    return closeGame(room);
  }
  Games.move(g, c.id, m, () => pushGame(room));
}

/* ================= الإدارة ================= */
function adminState() {
  return {
    t: 'admin',
    stats: stats(),
    settings: DB.settings,
    reports: DB.reports.slice(0, 100).map(r => ({ id: r.id, ts: r.ts, nick: r.nick, reason: r.reason, log: r.log })),
    bans: Object.entries(DB.bans).map(([id, b]) => ({ id, nick: b.nick, reason: b.reason, ts: b.ts }))
  };
}
function pushAdmins() {
  const s = adminState();
  for (const c of clients) if (c.isAdmin) send(c, s);
}
setInterval(pushAdmins, 4000);

function enforceBans() {
  for (const c of clients) if (c.st !== 'banned' && c.uid && isBanned(c.uid, c.ip)) kick(c);
}

function handleAdmin(c, m) {
  switch (m.t) {
    case 'a_ban': {
      const r = DB.reports.find(x => x.id === m.id);
      if (!r) return;
      DB.bans[rid()] = { nick: r.nick, uid: r.uid, ip: m.ip === true ? r.ip : null, reason: r.reason, ts: Date.now() };
      DB.reports = DB.reports.filter(x => x.id !== r.id);
      enforceBans();
      break;
    }
    case 'a_dismiss':
      DB.reports = DB.reports.filter(x => x.id !== m.id);
      break;
    case 'a_unban':
      delete DB.bans[m.id];
      break;
    case 'a_settings': {
      const len = Math.min(1000, Math.max(50, parseInt(m.maxLen, 10) || 400));
      DB.settings = {
        paused: !!m.paused,
        maxLen: len,
        notice: clean(m.notice).slice(0, 140),
        blockLinks: !!m.blockLinks
      };
      for (const x of clients) send(x, { t: 'settings', s: pubSettings() });
      if (DB.settings.paused) {
        for (const x of clients) if (!x.isAdmin && (x.st === 'chat' || x.st === 'search')) {
          toIdle(x);
          send(x, { t: 'toast', text: 'المنصة متوقفة مؤقتاً للصيانة' });
        }
      }
      break;
    }
    default: return;
  }
  save();
  pushAdmins();
  send(c, { t: 'toast', text: 'تم' });
}

/* ================= معالجة الرسائل ================= */
function handle(c, m) {
  if (m.t.startsWith('a_')) return c.isAdmin && handleAdmin(c, m);
  if (c.st === 'banned' && m.t !== 'admin_login') return;

  switch (m.t) {
    case 'admin_login': {
      if (!ADMIN_PASSWORD) return send(c, { t: 'admin_fail', text: 'لوحة الإدارة غير مفعّلة: لم يتم ضبط ADMIN_PASSWORD على السيرفر.' });
      const f = loginFails.get(c.ip) || { n: 0, until: 0 };
      if (Date.now() < f.until) return send(c, { t: 'admin_fail', text: 'محاولات كثيرة، انتظر عشر دقائق.' });
      if (!crypto.timingSafeEqual(sha(m.password), sha(ADMIN_PASSWORD))) {
        if (++f.n >= 5) { f.until = Date.now() + 10 * 60 * 1000; f.n = 0; }
        loginFails.set(c.ip, f);
        return send(c, { t: 'admin_fail', text: 'كلمة المرور غير صحيحة.' });
      }
      loginFails.delete(c.ip);
      c.isAdmin = true;
      send(c, { t: 'admin_ok' });
      send(c, adminState());
      return;
    }

    case 'join': {
      const nick = clean(m.nick).trim().slice(0, 20);
      if (nick.length < 2) return send(c, { t: 'err', text: 'اكتب اسماً مستعاراً من حرفين على الأقل.' });
      if (m.age !== true) return send(c, { t: 'err', text: 'لازم تؤكد أن عمرك ١٨ سنة أو أكثر.' });
      const uid = typeof m.uid === 'string' && /^[a-z0-9]{16,64}$/.test(m.uid) ? m.uid : crypto.randomBytes(12).toString('hex');
      if (isBanned(uid, c.ip)) { c.st = 'banned'; return send(c, { t: 'banned' }); }
      if (DB.settings.paused && !c.isAdmin) return send(c, { t: 'err', text: DB.settings.notice || 'المنصة متوقفة مؤقتاً للصيانة.' });
      const wasIdle = c.st === 'new';
      if (!wasIdle) { leaveRoom(c, 'end'); dequeue(c); }
      c.uid = uid;
      c.nick = nick;
      c.tags = (Array.isArray(m.tags) ? m.tags : []).filter(t => TAGS.includes(t)).slice(0, 6);
      c.st = 'idle';
      send(c, { t: 'joined', uid });
      send(c, { t: 'settings', s: pubSettings() });
      bumpOnline();
      return;
    }

    case 'search': return startSearch(c);
    case 'end': return toIdle(c);

    case 'typing': {
      if (c.st !== 'chat') return;
      const now = Date.now();
      if (now - c.lastTy < 1500) return;
      c.lastTy = now;
      return send(c.partner, { t: 'typing' });
    }

    case 'msg': {
      if (c.st !== 'chat' || !c.room) return;
      const text = clean(m.text).trim().slice(0, DB.settings.maxLen);
      if (!text) return;
      const now = Date.now();
      if (now < c.muteUntil) return send(c, { t: 'toast', text: 'انتظر شوي قبل ما ترسل' });
      c.times = c.times.filter(x => now - x < 5000);
      if (c.times.length >= 5) { c.muteUntil = now + 10000; return send(c, { t: 'toast', text: 'رسائل كثيرة بسرعة، انتظر ١٠ ثواني' }); }
      c.rep = text === c.lastText ? c.rep + 1 : 0;
      c.lastText = text;
      if (c.rep >= 2) return send(c, { t: 'toast', text: 'لا تكرر نفس الرسالة' });
      if (DB.settings.blockLinks && LINK_RE.test(text)) return send(c, { t: 'toast', text: 'الروابط غير مسموحة في الدردشة' });
      c.times.push(now);
      c.room.log.push({ from: c.id, t: text });
      if (c.room.log.length > 12) c.room.log.shift();
      send(c, { t: 'msg', me: true, text });
      send(c.partner, { t: 'msg', me: false, text });
      return;
    }

    case 'report': {
      if (c.st !== 'chat' || !c.room) return;
      const o = c.partner;
      DB.reports.unshift({
        id: rid(), ts: Date.now(), uid: o.uid, ip: o.ip, nick: o.nick,
        reason: REASONS.includes(m.reason) ? m.reason : 'أخرى',
        log: c.room.log.map(x => ({ m: x.from === c.id, t: x.t }))
      });
      if (DB.reports.length > 200) DB.reports.length = 200;
      save();
      pushAdmins();
      send(c, { t: 'toast', text: 'وصل بلاغك للإدارة، شكراً لك' });
      return startSearch(c);
    }

    case 'g': return handleGame(c, m);
  }
}

/* ================= HTTP ================= */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json'
};
const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'"
};

const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
  catch (e) { res.writeHead(400); return res.end(); }
  if (p === '/health') { res.writeHead(200); return res.end('ok'); }
  if (p === '/' || p === '/admin') p = '/index.html';
  const f = path.normalize(path.join(PUB, p));
  if (!f.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('غير موجود'); }
    res.writeHead(200, { ...HEADERS, 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
});

/* ================= WebSocket ================= */
const wss = new WebSocketServer({
  server, path: '/ws', maxPayload: 8192,
  verifyClient: ({ origin, req }) => {
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch (e) { return false; }
  }
});

wss.on('connection', (ws, req) => {
  const rawIp = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
  const n = (ipCount.get(rawIp) || 0) + 1;
  if (n > MAX_PER_IP) return ws.close(1008, 'limit');
  ipCount.set(rawIp, n);

  const c = {
    id: rid(), ws, ip: hash(rawIp), uid: null, nick: '', tags: [], st: 'new', since: 0,
    room: null, partner: null, lastPartner: null, times: [], muteUntil: 0, lastText: '', rep: 0,
    isAdmin: false, alive: true, burst: [], lastTy: 0
  };
  clients.add(c);
  send(c, { t: 'hello' });

  ws.on('pong', () => { c.alive = true; });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    const now = Date.now();
    c.burst = c.burst.filter(x => now - x < 3000);
    c.burst.push(now);
    if (c.burst.length > 25) return ws.close(1008, 'rate');
    let m;
    try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    try { handle(c, m); } catch (e) { console.error('خطأ:', e); }
  });
  ws.on('close', () => {
    clients.delete(c);
    dequeue(c);
    leaveRoom(c, 'disconnect');
    const left = (ipCount.get(rawIp) || 1) - 1;
    if (left <= 0) ipCount.delete(rawIp); else ipCount.set(rawIp, left);
    bumpOnline();
  });
  ws.on('error', () => {});
});

setInterval(() => {
  for (const c of clients) {
    if (!c.alive) { c.ws.terminate(); continue; }
    c.alive = false;
    try { c.ws.ping(); } catch (e) { /* تجاهل */ }
  }
}, 30000);

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { saveNow(); process.exit(0); });

server.listen(PORT, () => {
  console.log('لمو شات يعمل على المنفذ ' + PORT);
  if (!ADMIN_PASSWORD) console.warn('تنبيه: ADMIN_PASSWORD غير مضبوط، لوحة الإدارة معطّلة.');
});
