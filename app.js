'use strict';
const $ = s => document.querySelector(s);
const h = (t, p = {}, ...k) => { const e = document.createElement(t); Object.assign(e, p); e.append(...k); return e; };
const show = id => document.querySelectorAll('.scr').forEach(e => { e.hidden = e.id !== id; });

const TG = [['gm', 'ألعاب'], ['sp', 'رياضة'], ['mv', 'أفلام'], ['tc', 'تقنية'], ['ms', 'موسيقى'], ['tr', 'سفر']];
const EM = { r: '✊', p: '✋', s: '✌️' };
const GN = { xo: 'XO', rps: 'حجر ورقة مقص', quiz: 'تحدي المعلومات' };
const QTIME = 15000;

let ws, joined = null, mode = 'idle', partner = '', snd = true, AC, tyT, lastTy = 0, prev = 'welcome';
let admin = false, retry = 0, S = { paused: false, maxLen: 400, notice: '' }, qInt = null;

const tx = o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const ls = {
  get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* تجاهل */ } }
};

/* ============ واجهة عامة ============ */
function toast(t) {
  const e = $('#toast');
  e.textContent = t;
  e.classList.add('on');
  clearTimeout(e._t);
  e._t = setTimeout(() => e.classList.remove('on'), 2600);
}
function setMode(m) {
  mode = m;
  document.querySelectorAll('#chat [data-s]').forEach(e => { e.hidden = !e.dataset.s.split(' ').includes(m); });
  $('#in').disabled = $('#snd').disabled = m !== 'chat';
}
const scr = () => { const m = $('#msgs'); m.scrollTop = m.scrollHeight; };
function sys(t) { $('#msgs').append(h('div', { className: 'sys', textContent: t })); scr(); }
function add(me, t) {
  if (!me) beep();
  $('#msgs').append(h('div', { className: 'm ' + (me ? 'me' : 'th'), textContent: t }));
  scr();
}
function clearMsgs() { document.querySelectorAll('#msgs>.m,#msgs>.sys').forEach(e => e.remove()); }
function pstate(t, on) { $('#pst').textContent = t; $('#pdot').className = 'dot' + (on ? ' on' : ''); }
function conn(on) { $('#cdot').className = 'dot' + (on ? ' on' : ''); $('#ctxt').textContent = on ? 'متصل' : 'غير متصل'; }
function applyS() {
  const n = $('#nb');
  n.hidden = !S.notice;
  n.textContent = S.notice || '';
  $('#in').maxLength = S.maxLen;
}
function beep() {
  if (!snd) return;
  try {
    AC = AC || new (window.AudioContext || window.webkitAudioContext)();
    const o = AC.createOscillator(), g = AC.createGain(), t = AC.currentTime;
    o.frequency.value = 720;
    g.gain.setValueAtTime(0.08, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    o.connect(g); g.connect(AC.destination);
    o.start(); o.stop(t + 0.2);
  } catch (e) { /* تجاهل */ }
}

/* ============ الاتصال ============ */
function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.onopen = () => {
    retry = 0;
    conn(true);
    const pw = sessionStorage.getItem('lamo_admin');
    if (pw) tx({ t: 'admin_login', password: pw });
    if (joined) tx({ t: 'join', ...joined });
  };
  ws.onclose = () => {
    conn(false);
    if (mode === 'chat') { gclose(); setMode('ended'); sys('انقطع الاتصال بالسيرفر'); pstate('غير متصل', false); }
    setTimeout(connect, Math.min(1000 * 2 ** retry++, 8000));
  };
  ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (x) { return; } on(m); };
}

function on(m) {
  switch (m.t) {
    case 'joined':
      ls.set('lamo_uid', m.uid);
      joined.uid = m.uid;
      if ($('#chat').hidden && location.hash !== '#admin') { show('chat'); setMode('idle'); }
      else if (mode === 'search') tx({ t: 'search' });
      break;
    case 'err':
      if ($('#chat').hidden) $('#werr').textContent = m.text; else toast(m.text);
      $('#go').disabled = false;
      break;
    case 'banned': show('blocked'); break;
    case 'online': $('#cnt').textContent = m.n; break;
    case 'settings': S = m.s; applyS(); break;
    case 'searching': gclose(); clearMsgs(); setMode('search'); break;
    case 'idle': gclose(); clearMsgs(); setMode('idle'); break;
    case 'matched': {
      partner = m.nick;
      clearMsgs(); setMode('chat');
      $('#pname').textContent = partner;
      pstate('متصل', true);
      sys('تم الاتصال، قل مرحبا 👋');
      const sh = TG.filter(([k]) => (m.shared || []).includes(k)).map(x => x[1]);
      if (sh.length) sys('تشتركون في: ' + sh.join('، '));
      $('#in').focus();
      break;
    }
    case 'msg':
      add(m.me, m.text);
      if (!m.me) pstate('متصل', true);
      break;
    case 'typing':
      if (mode === 'chat') {
        pstate('يكتب الآن…', true);
        clearTimeout(tyT);
        tyT = setTimeout(() => { if (mode === 'chat') pstate('متصل', true); }, 3000);
      }
      break;
    case 'ended':
      gclose(); setMode('ended'); sys(m.text); pstate('غير متصل', false);
      break;
    case 'toast': toast(m.text); break;
    case 'game': renderGame(m.v); break;
    case 'admin_ok': admin = true; $('#adm0').hidden = $('#adm1').hidden = false; $('#alogin').hidden = true; $('#apanel').hidden = false; break;
    case 'admin_fail':
      sessionStorage.removeItem('lamo_admin');
      $('#aerr').textContent = m.text;
      break;
    case 'admin': A = m; drawAdmin(); break;
  }
}

/* ============ الدخول والدردشة ============ */
$('#tags').replaceChildren(...TG.map(([k, l]) => {
  const b = h('button', { type: 'button', className: 'chip', textContent: l, onclick: () => b.classList.toggle('on') });
  b.dataset.k = k;
  return b;
}));
$('#nick').value = ls.get('lamia_nick') || ls.get('lamo_nick') || '';

$('#go').onclick = () => {
  const n = $('#nick').value.replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 20);
  const e = $('#werr');
  e.textContent = '';
  if (n.length < 2) return (e.textContent = 'اكتب اسماً مستعاراً من حرفين على الأقل.');
  if (!$('#age').checked) return (e.textContent = 'لازم تؤكد أن عمرك ١٨ سنة أو أكثر.');
  if (!ws || ws.readyState !== 1) return (e.textContent = 'جاري الاتصال بالسيرفر، حاول بعد لحظة.');
  ls.set('lamo_nick', n);
  joined = { nick: n, tags: [...document.querySelectorAll('#tags .on')].map(x => x.dataset.k), age: true, uid: ls.get('lamo_uid') || '' };
  $('#go').disabled = true;
  tx({ t: 'join', ...joined });
  setTimeout(() => { $('#go').disabled = false; }, 2500);
};

$('#start').onclick = () => tx({ t: 'search' });
$('#nx').onclick = () => tx({ t: 'search' });
$('#en').onclick = () => tx({ t: 'end' });
$('#snb').onclick = () => { snd = !snd; $('#snb').textContent = snd ? '🔔' : '🔕'; };

let sent = [], blockUntil = 0;
$('#f').onsubmit = e => {
  e.preventDefault();
  if (mode !== 'chat') return;
  const t = $('#in').value.trim().slice(0, S.maxLen);
  if (!t) return;
  const now = Date.now();
  sent = sent.filter(x => now - x < 5000);
  if (now < blockUntil) return toast('انتظر شوي قبل ما ترسل');
  if (sent.length >= 5) { blockUntil = now + 10000; return toast('رسائل كثيرة بسرعة، انتظر ١٠ ثواني'); }
  sent.push(now);
  $('#in').value = '';
  tx({ t: 'msg', text: t });
};
$('#in').addEventListener('input', () => {
  const n = Date.now();
  if (mode === 'chat' && n - lastTy > 2000) { lastTy = n; tx({ t: 'typing' }); }
});

$('#rpb').onclick = () => { $('#rp').hidden = false; };
$('#rcancel').onclick = () => { $('#rp').hidden = true; };
$('#rsend').onclick = () => { $('#rp').hidden = true; tx({ t: 'report', reason: $('#rr').value }); };

/* ============ الألعاب ============ */
const gm = $('#gm');
const btn = (t, f, c = 'btn') => h('button', { className: c, textContent: t, onclick: f });
function gshow(t, kids) { gm.hidden = false; $('#gt').textContent = t; $('#gb').replaceChildren(...kids); }
function gclose() { clearInterval(qInt); gm.hidden = true; }
const endBtn = () => btn('إنهاء اللعبة', () => tx({ t: 'g', k: 'end' }));
const again = game => btn('العب مرة ثانية', () => tx({ t: 'g', k: 'inv', game }), 'btn p');

$('#gmb').onclick = () => {
  if (mode !== 'chat') return;
  if (!gm.hidden) return toast('فيه لعبة شغالة');
  gshow('اختر لعبة وندعو ' + partner, [
    btn('XO', () => tx({ t: 'g', k: 'inv', game: 'xo' }), 'btn p'),
    btn('حجر ورقة مقص', () => tx({ t: 'g', k: 'inv', game: 'rps' }), 'btn p'),
    btn('تحدي المعلومات', () => tx({ t: 'g', k: 'inv', game: 'quiz' }), 'btn p'),
    btn('إغلاق', gclose)
  ]);
};

function renderGame(v) {
  clearInterval(qInt);
  if (!v) return gclose();
  if (v.st === 'wait') return gshow('بانتظار موافقة ' + partner + '…', [btn('إلغاء', () => tx({ t: 'g', k: 'end' }))]);
  if (v.st === 'ask') return gshow(partner + ' يدعوك للعب ' + GN[v.game], [btn('قبول', () => tx({ t: 'g', k: 'acc' }), 'btn p'), btn('رفض', () => tx({ t: 'g', k: 'rej' }))]);
  if (v.game === 'xo') return drawXo(v);
  if (v.game === 'rps') return drawRps(v);
  drawQuiz(v);
}

function drawXo(v) {
  const t = v.res ? (v.res === 'draw' ? 'تعادل 🤝' : v.res === 'win' ? 'فزت! 🎉' : 'فاز ' + partner)
    : (v.turn === v.my ? 'دورك (' + v.my + ')' : 'دور ' + partner + '…');
  const bd = h('div', { className: 'xo' }, ...v.b.map((x, i) => h('button', {
    className: 'cell' + (v.line && v.line.includes(i) ? ' win' : ''),
    textContent: x,
    disabled: !!x || !!v.res || v.turn !== v.my,
    onclick: () => tx({ t: 'g', k: 'mv', i })
  })));
  gshow(t, [bd, ...(v.res ? [again('xo')] : []), endBtn()]);
}

function drawRps(v) {
  const r = v.reveal;
  const status = r
    ? EM[r.me] + ' ضد ' + EM[r.them] + ' — ' + (r.res === 'win' ? 'فزت! 🎉' : r.res === 'lose' ? 'فاز ' + partner : 'تعادل')
    : (v.my ? 'بانتظار ' + partner + '…' : 'اختر حركتك');
  const bd = h('div', { className: 'xo', style: 'grid-template-columns:repeat(3,72px)' }, ...['r', 'p', 's'].map(c => h('button', {
    className: 'cell', textContent: EM[c], disabled: !!v.my || !!r, onclick: () => tx({ t: 'g', k: 'pick', c })
  })));
  gshow('حجر ورقة مقص — أنت ' + v.score[0] + ' : ' + v.score[1] + ' ' + partner, [bd, h('div', { className: 'mut', style: 'flex-basis:100%', textContent: status }), endBtn()]);
}

function drawQuiz(v) {
  const head = 'تحدي المعلومات — أنت ' + v.score[0] + ' : ' + v.score[1] + ' ' + partner;
  if (v.st === 'over') {
    const t = v.res === 'win' ? 'فزت بالتحدي! 🎉' : v.res === 'lose' ? 'فاز ' + partner + ' بالتحدي' : 'تعادل 🤝';
    return gshow(head, [h('div', { className: 'qtxt', textContent: t }), again('quiz'), endBtn()]);
  }
  const rev = v.a !== undefined;
  const opts = v.o.map((txt, i) => {
    let cls = 'btn opt';
    if (rev) { if (i === v.a) cls += ' ok'; else if (i === v.my) cls += ' bad'; }
    else if (i === v.my) cls += ' pick';
    const b = btn(txt, () => tx({ t: 'g', k: 'ans', i }), cls);
    b.disabled = v.my !== null || rev;
    return b;
  });
  const bar = h('i');
  const left = h('span', { textContent: '' });
  const kids = [
    h('div', { className: 'qmeta' }, h('span', { textContent: 'السؤال ' + v.i + ' من ' + v.n }), left),
    h('div', { className: 'qbar' }, bar),
    h('div', { className: 'qtxt', textContent: v.q }),
    h('div', { className: 'opts' }, ...opts)
  ];
  if (rev) {
    const msg = v.gain[0] > 0 ? 'أحسنت! +' + v.gain[0] + ' نقطة' : (v.my === null ? 'انتهى الوقت' : 'إجابة خاطئة');
    kids.push(h('div', { className: 'qnote', textContent: msg + (v.gain[1] > 0 ? ' — ' + partner + ' كسب +' + v.gain[1] : '') }));
  } else if (v.my !== null) {
    kids.push(h('div', { className: 'qnote', textContent: 'بانتظار ' + partner + '…' }));
  } else if (v.their) {
    kids.push(h('div', { className: 'qnote', textContent: partner + ' جاوب ✅' }));
  }
  kids.push(endBtn());
  gshow(head, kids);
  if (!rev) {
    const t0 = performance.now(), L = v.left;
    const tick = () => {
      const r = Math.max(0, L - (performance.now() - t0));
      bar.style.transform = 'scaleX(' + Math.min(1, r / QTIME) + ')';
      left.textContent = Math.ceil(r / 1000) + ' ث';
    };
    tick();
    qInt = setInterval(tick, 250);
  } else {
    bar.style.transform = 'scaleX(0)';
  }
}

/* ============ الإدارة ============ */
let A = null;
function route() {
  if (location.hash === '#admin' || location.pathname === '/admin') {
    prev = $('#chat').hidden ? 'welcome' : 'chat';
    show('admin');
    drawAdmin();
  }
}
addEventListener('hashchange', () => {
  if (location.hash === '#admin') route();
  else if (!$('#admin').hidden) show(prev);
});
$('#adm0').onclick = $('#adm1').onclick = () => { location.hash = 'admin'; };
$('#back').onclick = () => {
  if (location.pathname === '/admin') { location.href = '/'; return; }
  location.hash = '';
};
$('#alog').onclick = () => {
  const pw = $('#apw').value;
  if (!pw) return;
  $('#aerr').textContent = '';
  sessionStorage.setItem('lamo_admin', pw);
  tx({ t: 'admin_login', password: pw });
};
$('#apw').addEventListener('keydown', e => { if (e.key === 'Enter') $('#alog').click(); });

function drawAdmin() {
  if (!A || $('#admin').hidden || !admin) return;
  const s = A.stats;
  const c = [['متصلون الآن', s.on], ['بانتظار شريك', s.w], ['محادثات جارية', s.chats], ['محادثات اليوم', s.today],
    ['إجمالي المحادثات', s.total], ['بلاغات معلّقة', s.pending], ['محظورون', s.bans]];
  $('#st').replaceChildren(...c.map(([l, v]) => h('div', { className: 'stat' }, h('b', { textContent: v }), h('span', { textContent: l }))));

  $('#rep').replaceChildren(...(A.reports.length ? A.reports.map(r => h('div', { className: 'row' },
    h('div', {}, h('b', { textContent: r.nick || 'مجهول' }), h('span', { className: 'mut', textContent: '  •  ' + r.reason + '  •  ' + new Date(r.ts).toLocaleString('ar-SA') })),
    h('details', {}, h('summary', { textContent: 'آخر الرسائل' }),
      ...(r.log || []).map(l => h('div', { className: 'mut', textContent: (l.m ? 'المُبلِّغ: ' : 'المُبلَّغ عنه: ') + l.t }))),
    h('div', { className: 'ac' },
      h('button', { className: 'btn d', textContent: 'حظر الجهاز', onclick: () => tx({ t: 'a_ban', id: r.id }) }),
      h('button', { className: 'btn d', textContent: 'حظر الجهاز والشبكة', title: 'قد يشمل أشخاصاً آخرين على نفس الشبكة', onclick: () => { if (confirm('حظر الشبكة قد يمنع أشخاصاً آخرين يستخدمون نفس الاتصال. متأكد؟')) tx({ t: 'a_ban', id: r.id, ip: true }); } }),
      h('button', { className: 'btn', textContent: 'تجاهل', onclick: () => tx({ t: 'a_dismiss', id: r.id }) }))
  )) : [h('p', { className: 'mut', textContent: 'لا توجد بلاغات.' })]));

  $('#ban').replaceChildren(...(A.bans.length ? A.bans.map(b => h('div', { className: 'row' },
    h('b', { textContent: b.nick || 'مستخدم' }), h('span', { className: 'mut', textContent: b.reason || '' }),
    h('div', { className: 'ac' }, h('button', { className: 'btn', textContent: 'إلغاء الحظر', onclick: () => tx({ t: 'a_unban', id: b.id }) }))
  )) : [h('p', { className: 'mut', textContent: 'لا يوجد محظورون.' })]));

  if (!$('#sset').contains(document.activeElement)) {
    $('#s_pause').checked = !!A.settings.paused;
    $('#s_links').checked = A.settings.blockLinks !== false;
    $('#s_len').value = A.settings.maxLen;
    $('#s_note').value = A.settings.notice || '';
  }
}
$('#s_save').onclick = () => tx({
  t: 'a_settings', paused: $('#s_pause').checked, blockLinks: $('#s_links').checked,
  maxLen: $('#s_len').value, notice: $('#s_note').value
});

connect();
route();
