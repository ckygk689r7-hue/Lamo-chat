'use strict';
// منطق الألعاب على السيرفر: XO، حجر ورقة مقص، تحدي المعلومات.
// السيرفر هو الحَكَم، فما أحد يقدر يغش من المتصفح.

const WIN = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const BEAT = { r: 's', s: 'p', p: 'r' };
const NAMES = { xo: 'XO', rps: 'حجر ورقة مقص', quiz: 'تحدي المعلومات' };
const ROUNDS = 5;        // عدد أسئلة التحدي
const QTIME = 15000;     // وقت كل سؤال
const REVEAL = 3200;     // مدة إظهار الإجابة الصحيحة
const RPS_REVEAL = 2800; // مدة إظهار نتيجة الجولة

const shuffle = a => {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

module.exports = function (BANK) {
  const other = (g, id) => (g.p[0] === id ? g.p[1] : g.p[0]);

  function create(type, host) {
    return { type, st: 'wait', host, p: [host, null], notify: null, timer: null };
  }

  function stop(g) {
    if (!g) return;
    clearTimeout(g.timer);
    g.timer = null;
    g.notify = null;
  }

  function start(g, guest, notify) {
    g.p = [g.host, guest];
    g.st = 'play';
    g.notify = notify;
    if (g.type === 'xo') {
      g.b = Array(9).fill('');
      g.turn = 'X';
      g.sym = { [g.host]: 'X', [guest]: 'O' };
      g.over = null;
      g.line = null;
    } else if (g.type === 'rps') {
      g.picks = {};
      g.score = { [g.host]: 0, [guest]: 0 };
      g.reveal = null;
    } else {
      g.qs = shuffle(BANK).slice(0, ROUNDS).map(([q, ...o]) => {
        const opts = shuffle(o.map((t, i) => ({ t, ok: i === 0 })));
        return { q, o: opts.map(x => x.t), a: opts.findIndex(x => x.ok) };
      });
      g.i = 0;
      g.score = { [g.host]: 0, [guest]: 0 };
      g.gain = {};
      prepQ(g);
    }
  }

  /* ---------- تحدي المعلومات ---------- */
  function prepQ(g) {
    clearTimeout(g.timer);
    g.ans = {};
    g.gain = {};
    g.phase = 'ask';
    g.endAt = Date.now() + QTIME;
    g.timer = setTimeout(() => resolveQ(g), QTIME);
  }

  function resolveQ(g) {
    if (g.type !== 'quiz' || g.phase !== 'ask') return;
    clearTimeout(g.timer);
    g.phase = 'reveal';
    const q = g.qs[g.i];
    const right = g.p
      .filter(id => g.ans[id] && g.ans[id].c === q.a)
      .sort((x, y) => g.ans[x].t - g.ans[y].t);
    g.gain = { [g.p[0]]: 0, [g.p[1]]: 0 };
    right.forEach((id, k) => {
      g.gain[id] = 10 + (k === 0 ? 5 : 0); // ١٠ للإجابة الصحيحة، +٥ لأسرع إجابة صحيحة
      g.score[id] += g.gain[id];
    });
    g.timer = setTimeout(() => {
      if (g.i + 1 >= g.qs.length) {
        g.st = 'over';
        g.phase = 'over';
        g.timer = null;
      } else {
        g.i++;
        prepQ(g);
      }
      if (g.notify) g.notify();
    }, REVEAL);
    if (g.notify) g.notify();
  }

  /* ---------- الحركات ---------- */
  function move(g, id, m, notify) {
    g.notify = notify;
    if (g.st !== 'play' || !g.p.includes(id)) return;

    if (g.type === 'xo') {
      if (m.k !== 'mv') return;
      const i = m.i;
      const sym = g.sym[id];
      if (!Number.isInteger(i) || i < 0 || i > 8 || g.b[i] || g.over || g.turn !== sym) return;
      g.b[i] = sym;
      const line = WIN.find(l => l.every(x => g.b[x] === sym));
      if (line) { g.over = sym; g.line = line; }
      else if (g.b.every(Boolean)) g.over = 'draw';
      else g.turn = sym === 'X' ? 'O' : 'X';
      if (g.over) g.st = 'over';
      notify();
    } else if (g.type === 'rps') {
      if (m.k !== 'pick' || !BEAT[m.c] || g.reveal || g.picks[id]) return;
      g.picks[id] = m.c;
      if (g.p.every(x => g.picks[x])) {
        const [a, b] = g.p;
        const pa = g.picks[a], pb = g.picks[b];
        const res = pa === pb ? 'draw' : BEAT[pa] === pb ? a : b;
        if (res !== 'draw') g.score[res]++;
        g.reveal = { picks: { ...g.picks }, res };
        g.timer = setTimeout(() => {
          g.picks = {};
          g.reveal = null;
          if (g.notify) g.notify();
        }, RPS_REVEAL);
      }
      notify();
    } else {
      if (m.k !== 'ans' || g.phase !== 'ask' || g.ans[id]) return;
      const c = m.i;
      if (!Number.isInteger(c) || c < 0 || c > 3) return;
      g.ans[id] = { c, t: Date.now() };
      if (g.p.every(x => g.ans[x])) resolveQ(g);
      else notify();
    }
  }

  /* ---------- ما يشوفه كل لاعب ---------- */
  function view(g, id) {
    const base = { game: g.type, st: g.st, host: id === g.host };
    if (g.st === 'wait') return { ...base, st: id === g.host ? 'wait' : 'ask' };
    const o = other(g, id);

    if (g.type === 'xo') {
      const my = g.sym[id];
      return {
        ...base, b: g.b, my, turn: g.turn, line: g.line,
        res: g.over ? (g.over === 'draw' ? 'draw' : g.over === my ? 'win' : 'lose') : null
      };
    }

    if (g.type === 'rps') {
      const r = g.reveal;
      return {
        ...base,
        my: g.picks[id] || null,
        their: !!g.picks[o],
        score: [g.score[id], g.score[o]],
        reveal: r ? { me: r.picks[id], them: r.picks[o], res: r.res === 'draw' ? 'draw' : r.res === id ? 'win' : 'lose' } : null
      };
    }

    const q = g.qs[g.i];
    const v = {
      ...base,
      i: g.i + 1, n: g.qs.length, q: q.q, o: q.o,
      my: g.ans[id] ? g.ans[id].c : null,
      their: !!g.ans[o],
      score: [g.score[id], g.score[o]],
      left: Math.max(0, g.endAt - Date.now())
    };
    if (g.phase !== 'ask') {
      v.a = q.a; // الإجابة الصحيحة ما تنرسل إلا بعد انتهاء السؤال
      v.theirPick = g.ans[o] ? g.ans[o].c : null;
      v.gain = [g.gain[id] || 0, g.gain[o] || 0];
    }
    if (g.st === 'over') {
      const a = g.score[id], b = g.score[o];
      v.res = a > b ? 'win' : a < b ? 'lose' : 'draw';
    }
    return v;
  }

  return { NAMES, create, start, move, view, stop };
};
