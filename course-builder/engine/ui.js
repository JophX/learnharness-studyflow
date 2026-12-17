/* WarRoom Academy: page furniture. Maths, code, controls, drills, quiz, notes, tutor, lab files. */
(function () {
'use strict';
const C = window.Course;
const { h, $, $$ } = C;
const ui = C.ui = C.ui || {};

/* ---------- small controls ---------- */
C.btn = (label, onclick, cls) => h('button', { class: 'btn' + (cls ? ' ' + cls : ''), type: 'button', onclick }, label);

ui.slider = function (o) { // {label, min, max, step, value, fmt, on}
  const v = h('span', { class: 'v' });
  const inp = h('input', { type: 'range', min: o.min, max: o.max, step: o.step || 1, value: o.value, 'aria-label': o.label });
  const show = () => { v.textContent = o.fmt ? o.fmt(+inp.value) : inp.value; };
  inp.addEventListener('input', () => { show(); if (o.on) o.on(+inp.value); });
  show();
  const el = h('label', { class: 'ctl' }, h('span', null, o.label + ' ', v), inp);
  return { el, input: inp, get: () => +inp.value, set: (x) => { inp.value = x; show(); } };
};

ui.seg = function (opts, value, on) { // opts: [[value, label], ...]
  const el = h('div', { class: 'seg', role: 'group' });
  let cur = value;
  const btns = opts.map(([val, label]) => h('button', { type: 'button', onclick: () => { set(val); if (on) on(val); } }, label));
  function set(val) {
    cur = val;
    btns.forEach((b, i) => { const sel = opts[i][0] === val; b.classList.toggle('on', sel); b.setAttribute('aria-pressed', sel ? 'true' : 'false'); });
  }
  set(value);
  el.append(...btns);
  return { el, get: () => cur, set };
};

ui.stat = function (label, value) {
  const v = h('span', { class: 'v' }, value == null ? '–' : value);
  return { el: h('div', { class: 'stat' }, h('span', { class: 'l' }, label), v), set: (x) => { v.textContent = x; } };
};

/* Widget frame: header, description, body (returned), optional "Try this". */
ui.wbox = function (el, o) {
  el.innerHTML = '';
  el.append(h('div', { class: 'whead' }, h('div', { class: 'wtitle' }, o.title), o.no ? h('span', { class: 'wno' }, o.no) : null));
  if (o.desc) el.append(h('p', { class: 'wdesc', html: o.desc }));
  const body = h('div');
  el.append(body);
  if (o.tryit) el.append(h('div', { class: 'wtry', html: '<b>Try this.</b> ' + o.tryit }));
  setTimeout(() => ui.typeset(el), 0);
  return body;
};

/* ---------- maths (KaTeX, rendered as MathML: no stylesheet needed) ---------- */
let katexP = null;
function loadKatex() {
  if (window.katex) return Promise.resolve(window.katex);
  if (!katexP) katexP = new Promise((res) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/katex.min.js';
    sc.async = true;
    sc.onload = () => res(window.katex || null);
    sc.onerror = () => res(null);
    document.head.appendChild(sc);
    setTimeout(() => res(window.katex || null), 15000);
  });
  return katexP;
}
ui.typeset = async function (root) {
  const els = $$('.tex:not([data-tx]), .texd:not([data-tx])', root);
  if (!els.length) return;
  const k = await loadKatex();
  for (const el of els) {
    if (el.dataset.tx) continue;
    const src = el.dataset.src || el.textContent;
    el.dataset.src = src; el.dataset.tx = '1';
    if (!k) { el.classList.add('tex-raw'); continue; }
    try { k.render(src, el, { displayMode: el.classList.contains('texd'), output: 'mathml', throwOnError: false }); }
    catch (e) { el.textContent = src; el.classList.add('tex-raw'); }
  }
};
ui.tex = async function (el, src) { // re-render one element with new TeX
  el.dataset.src = src; el.dataset.tx = '1';
  const k = await loadKatex();
  if (!k) { el.textContent = src; el.classList.add('tex-raw'); return; }
  try { k.render(src, el, { displayMode: el.classList.contains('texd'), output: 'mathml', throwOnError: false }); }
  catch (e) { el.textContent = src; }
};

/* ---------- Python highlighting and code boxes ---------- */
const KW = new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' '));
const BI = new Set('print len range enumerate zip min max sum abs int float str list dict set tuple sorted reversed any all isinstance open map filter round super self type iter next divmod pow repr bool object Exception ValueError TypeError KeyError IndexError AssertionError NotImplementedError np math random sys os json gzip glob argparse time'.split(' '));
const PYRE = /(#[^\n]*)|([rbfuRBFU]{0,2}"""[\s\S]*?"""|[rbfuRBFU]{0,2}'''[\s\S]*?'''|[rbfuRBFU]{0,2}"(?:\\.|[^"\\\n])*"|[rbfuRBFU]{0,2}'(?:\\.|[^'\\\n])*')|(\b\d[\d_]*(?:\.\d*)?(?:[eE][+-]?\d+)?\b)|(@\w+)|([A-Za-z_]\w*)/g;
ui.highlight = function (src, lang) {
  if (lang !== 'py') return C.esc(src);
  let out = '', last = 0, m, prev = '';
  PYRE.lastIndex = 0;
  while ((m = PYRE.exec(src))) {
    out += C.esc(src.slice(last, m.index));
    const t = m[0];
    if (m[1]) out += '<span class="c">' + C.esc(t) + '</span>';
    else if (m[2]) out += '<span class="s">' + C.esc(t) + '</span>';
    else if (m[3]) out += '<span class="n">' + t + '</span>';
    else if (m[4]) out += '<span class="d">' + C.esc(t) + '</span>';
    else if (prev === 'def' || prev === 'class') out += '<span class="f">' + t + '</span>';
    else if (KW.has(t)) out += '<span class="k">' + t + '</span>';
    else if (BI.has(t)) out += '<span class="b">' + t + '</span>';
    else out += t;
    prev = m[5] ? t : '';
    last = PYRE.lastIndex;
  }
  return out + C.esc(src.slice(last));
};
function copyText(text, btn) {
  const done = (ok) => { btn.textContent = ok ? 'Copied' : 'Select and copy'; setTimeout(() => { btn.textContent = 'Copy'; }, 1600); };
  const fallback = () => {
    const ta = h('textarea', { style: 'position:fixed;left:-9999px;top:0', 'aria-hidden': 'true' });
    ta.value = text; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove(); done(ok);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => done(true), fallback);
  else fallback();
}
ui.copyText = copyText;
ui.codebox = function (text, lang, o) {
  o = o || {};
  const pre = h('pre', { class: 'code' + (o.tall ? ' tall' : ''), style: 'padding-right:70px' });
  pre.innerHTML = ui.highlight(text, lang);
  const btn = h('button', { class: 'btn small copybtn', type: 'button' }, 'Copy');
  btn.addEventListener('click', () => copyText(pre.textContent, btn));
  return h('div', { class: 'codebox' }, pre, btn);
};

/* ---------- drills ---------- */
function parseNum(s) {
  s = String(s).trim().replace(/[,\s_]/g, '').replace(/−/g, '-');
  if (!s) return NaN;
  const f = s.match(/^(-?[\d.]+(?:e-?\d+)?)\/(-?[\d.]+(?:e-?\d+)?)$/i);
  if (f) return parseFloat(f[1]) / parseFloat(f[2]);
  if (/%$/.test(s)) return parseFloat(s) / 100;
  return Number(s);
}
function checkAnswer(val, exp, tol) {
  if (tol != null) {
    const x = parseNum(val), want = Number(exp), t = Number(tol);
    if (!isFinite(x)) return { ok: false, msg: 'Enter a number. Fractions like 3/4 are fine.' };
    if (Math.abs(x - want) <= t + 1e-12) return { ok: true, msg: 'Correct.' };
    return { ok: false, msg: (x > want ? 'Too high.' : 'Too low.') + ' Try again, or open the hint.' };
  }
  const norm = (s) => String(s).toLowerCase().replace(/\s+/g, '');
  const ok = String(exp).split('|').some((a) => norm(a) === norm(val));
  return { ok, msg: ok ? 'Correct.' : 'Not quite. Try again, or open the hint.' };
}
function drill(d, def) {
  const row = $('.ansrow', d);
  if (!row || row.dataset.on) return;
  row.dataset.on = '1';
  const numeric = row.dataset.tol != null;
  const inp = h('input', { type: 'text', inputmode: numeric ? 'decimal' : 'text', 'aria-label': 'Your answer', placeholder: numeric ? 'number' : 'answer', autocomplete: 'off' });
  const fb = h('span', { class: 'fb', 'aria-live': 'polite' });
  const go = () => {
    if (!inp.value.trim()) return;
    const r = checkAnswer(inp.value, row.dataset.check, row.dataset.tol);
    fb.className = 'fb ' + (r.ok ? 'ok' : 'no');
    fb.textContent = r.msg;
    if (r.ok) {
      d.classList.add('solved');
      if (d.dataset.id) C.prog.update(def.id, (p) => { p.drills[d.dataset.id] = true; });
    }
  };
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  row.append(inp, C.btn('Check', go, 'small primary'), fb);
}

ui.enhance = function (root, def) {
  for (const pre of $$('pre.code', root)) {
    if (pre.closest('.codebox')) continue;
    const lang = pre.classList.contains('py') ? 'py' : '';
    pre.replaceWith(ui.codebox(pre.textContent.replace(/^\n/, '').replace(/\s+$/, ''), lang, { tall: pre.classList.contains('tall') }));
  }
  for (const a of $$('.prose a[href^="http"]', root)) { a.target = '_blank'; a.rel = 'noopener'; }
  for (const d of $$('.drill', root)) drill(d, def);
  ui.typeset(root);
};

ui.applyProgress = function (root, def, p) {
  for (const d of $$('.drill[data-id]', root)) {
    if (!(p.drills && p.drills[d.dataset.id])) continue;
    d.classList.add('solved');
    const fb = $('.fb', d);
    if (fb && !fb.textContent) { fb.className = 'fb ok'; fb.textContent = 'Solved earlier.'; }
  }
  const best = $('.quiz [data-best]', root);
  if (best && p.quiz) best.textContent = 'Best so far: ' + p.quiz.best + ' / ' + p.quiz.of + '.';
};

/* ---------- quiz ---------- */
/* Options are shown in a shuffled order: fixed for a given module, question and attempt, new on each "Start again".
   Questions are written with the right answer first; q.a always indexes q.opts as written. */
function shuffled(n, seed) {
  const r = C.rng(seed), a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
  return a;
}
function seedOf(s) { let x = 2166136261; for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619) >>> 0; return x; }
ui.quiz = function (sec, def) {
  const N = def.quiz.length;
  const box = h('div', { class: 'quiz' });
  const score = h('span', { 'aria-live': 'polite' });
  const best = h('span', { 'data-best': '1', class: 'muted' });
  let attempt = 0;
  sec.append(h('h3', null, 'Quiz'), h('p', { class: 'small muted' }, 'Pick an answer to see the explanation. Wrong answers are worth reading too.'), box,
    h('div', { class: 'ctlrow' }, h('span', { class: 'small' }, score, ' ', best), C.btn('Start again', () => { attempt++; draw(); }, 'small')));
  function draw() {
    box.innerHTML = '';
    let answered = 0, right = 0;
    score.textContent = 'Answered 0 of ' + N + '.';
    def.quiz.forEach((q, qi) => {
      const why = h('div', { class: 'why', html: q.why || '' });
      why.hidden = true;
      const wrap = h('div', { class: 'qq' }, h('p', { html: (qi + 1) + '. ' + q.q }));
      const labels = q.opts.map((o, oi) => {
        const inp = h('input', { type: 'radio', name: def.id + '-q' + qi });
        const lab = h('label', { class: 'opt' }, inp, h('span', { html: o }));
        inp.addEventListener('change', () => {
          if (wrap.dataset.done) return;
          wrap.dataset.done = '1';
          answered++;
          if (oi === q.a) right++;
          lab.classList.add(oi === q.a ? 'right' : 'wrong');
          labels[q.a].classList.add('right');
          for (const x of $$('input', wrap)) x.disabled = true;
          why.hidden = false;
          score.textContent = answered < N ? 'Answered ' + answered + ' of ' + N + ', ' + right + ' right.' : 'Score: ' + right + ' / ' + N + '.';
          if (answered === N) C.prog.update(def.id, (p) => { if (!p.quiz || right > p.quiz.best) p.quiz = { best: right, of: N }; }).then((p) => {
            best.textContent = 'Best so far: ' + p.quiz.best + ' / ' + p.quiz.of + '.';
          });
        });
        return lab;
      });
      wrap.append(...shuffled(labels.length, seedOf(def.id + ':' + qi + ':' + attempt)).map((i) => labels[i]), why);
      box.append(wrap);
    });
    ui.typeset(box);
  }
  draw();
};

/* ---------- notes ---------- */
ui.notes = function (sec, def) {
  const ta = h('textarea', { rows: 6, placeholder: 'What clicked, what did not, questions to come back to…', 'aria-label': 'Your notes for this module' });
  const st = h('div', { class: 'status', 'aria-live': 'polite' }, 'Loading…');
  sec.append(h('div', { class: 'notes' }, h('h3', null, 'Your notes'), ta, st));
  const path = 'notes/' + def.id;
  let timer = null, loaded = false;
  ta.disabled = true;
  C.Store.get(path).then((v) => {
    ta.value = (v && v.text) || '';
    ta.disabled = false; loaded = true;
    st.textContent = C.Store.mode === 'none' ? 'Notes cannot be saved in this view.' : '';
  });
  ta.addEventListener('input', () => {
    if (!loaded) return;
    st.textContent = 'Typing…';
    clearTimeout(timer);
    timer = setTimeout(() => {
      C.Store.set(path, { text: ta.value, t: Date.now() }).then(() => { st.textContent = ($('#savestate') || {}).textContent || ''; });
    }, 1000);
  });
};

/* ---------- tutor (Claude, via the page's sample capability) ---------- */
ui.tutor = function (sec, def) {
  const wrap = h('div', { class: 'tutor' }, h('h3', null, 'Ask the tutor'));
  const note = h('p', { class: 'small muted' }, 'Connecting…');
  wrap.append(note);
  sec.append(wrap);
  const cl = window.claude;
  const p = cl && typeof cl.use === 'function' ? Promise.resolve(cl.use('sample')).catch(() => null) : Promise.resolve(null);
  p.then((sample) => {
    if (!sample) { note.textContent = 'The tutor works when this page is open on claude.ai. Elsewhere, paste a section into a chat with Claude and ask there.'; return; }
    note.remove();
    build(sample);
  });

  function sectionText(k) {
    const sd = def.sections[k];
    if (!sd) return '';
    const d = document.createElement('div');
    d.innerHTML = sd.html || '';
    for (const w of d.querySelectorAll('[data-w]')) w.textContent = '[interactive widget: ' + w.dataset.w + ']';
    return (sd.t ? sd.t + '\n' : '') + d.textContent.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, 9000);
  }
  function build(sample) {
    const keys = C.SECS.filter(([k]) => def.sections[k]);
    const ctx = h('select', { 'aria-label': 'Section the tutor reads' }, keys.map(([k, l]) => h('option', { value: k }, l)));
    ctx.value = 'intel';
    const hints = h('input', { type: 'checkbox', checked: true });
    const q = h('textarea', { rows: 3, placeholder: 'For example: why does alpha-beta never change the answer, only the work?', 'aria-label': 'Your question' });
    const ask = C.btn('Ask', go, 'primary');
    const stop = C.btn('Stop', () => { if (ctl) ctl.abort(); });
    stop.disabled = true;
    const log = h('div');
    const hist = [];
    let ctl = null;
    wrap.append(
      h('p', { class: 'wdesc' }, 'Ask about anything in this module. The tutor reads the section you pick and a short profile of you (your maths and coding background, nothing personal). It is Claude, so check anything that matters against the text.'),
      h('div', { class: 'ctlrow' }, h('label', { class: 'ctl', style: 'flex:0 1 220px' }, 'Section to read', ctx),
        h('label', { class: 'small', style: 'display:flex;gap:6px;align-items:center' }, hints, 'Hints before solutions')),
      q, h('div', { class: 'ctlrow' }, ask, stop, C.btn('Clear', () => { hist.length = 0; log.innerHTML = ''; }, 'ghost')), log);
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) go(); });

    async function go() {
      const question = q.value.trim();
      if (!question || ctl) return;
      const label = (C.SECS.find(([k]) => k === ctx.value) || [])[1];
      const rules = [
        'You are the tutor inside WarRoom Academy, an interactive course on game AI (search, learning, reinforcement learning, language models). It is built around the learner\'s own project, WarRoom-Net: an AI that plays Command & Conquer Generals: Zero Hour, trained by behaviour cloning on human replays and then by reinforcement learning.',
        'Learner: a computer science master\'s student. Strong maths (multivariable calculus, linear algebra, probability, statistics, the chain rule), some of it rusty. Python at tutorial level. Wants real understanding, not vocabulary.',
        hints.checked ? 'Start with a hint or a guiding question. Do not give a full solution or complete code unless the learner asks for the solution outright.' : 'Explain directly and completely.',
        'Reply in plain text: no Markdown, no LaTeX, no code fences. Write maths in words or simple ASCII, for example p_i = exp(z_i) / sum_j exp(z_j). Short code may appear as indented lines. Stay under about 250 words unless asked for more.',
        'If the question belongs to another module, answer briefly and name the module.',
        '',
        'Module ' + C.MODS[def.id].n + ': ' + (def.title || C.MODS[def.id].title),
        'The section the learner is reading (' + label + '):',
        sectionText(ctx.value),
      ].join('\n');
      const turns = [];
      const past = hist.slice(-3);
      past.forEach((t, i) => { turns.push({ role: 'user', content: (i === 0 ? rules + '\n\nQuestion: ' : '') + t.q }); turns.push({ role: 'assistant', content: t.a }); });
      turns.push({ role: 'user', content: (past.length ? '' : rules + '\n\nQuestion: ') + question });

      const ans = h('div', { class: 'ans' }, 'Thinking…');
      log.append(h('div', { class: 'turn' }, h('div', { class: 'you' }, 'You: ' + question), ans));
      q.value = '';
      ctl = new AbortController();
      ask.disabled = true; stop.disabled = false;
      try {
        const r = await sample(turns, { onText: ({ text }) => { ans.textContent = text; }, signal: ctl.signal, cache: false, modelTier: 'default' });
        ans.textContent = r.text + (r.truncated ? '\n(cut short)' : '');
        hist.push({ q: question, a: r.text });
      } catch (e) {
        const code = e && e.code;
        if (code === 'cancelled') { ans.textContent = ((e.text || '') + '\n(stopped)').trim(); if (e.text) hist.push({ q: question, a: e.text }); }
        else if (code === 'not_granted') { ans.textContent = 'The tutor was not allowed to run. You can allow it from this page\'s Permissions menu, then reload.'; }
        else if (code === 'rate_limited') { ans.textContent = 'Too many questions in a short time. Wait a minute, then ask again.'; }
        else { ans.textContent = 'The tutor could not answer just now' + (e && e.message ? ': ' + e.message : '.'); }
      } finally {
        ctl = null; ask.disabled = false; stop.disabled = true;
      }
    }
  }
};

/* ---------- zip (stored, no compression) ---------- */
let crcT = null;
function crc32(b) {
  if (!crcT) {
    crcT = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
C.zip = function (files) {
  const enc = new TextEncoder();
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const parts = [], central = [];
  let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, time, true); ch.setUint16(14, date, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
    ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), name);
    off += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, a) => s + a.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
  const all = parts.concat(central, [new Uint8Array(end.buffer)]);
  const out = new Uint8Array(all.reduce((s, a) => s + a.length, 0));
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
};

/* ---------- lab viewer ---------- */
const join = (...xs) => xs.map((s) => String(s || '').replace(/^\n+/, '').replace(/\s+$/, '')).filter(Boolean).join('\n\n\n') + '\n';
ui.labFiles = function (def) {
  const L = def.lab;
  return {
    name: L.file, solName: L.file.replace(/\.py$/, '_solution.py'),
    student: join(L.header, L.stubs, L.harness),
    solution: join(L.header, L.solution, L.harness),
    readme: String(L.readme || '').replace(/^\n+/, ''),
  };
};
ui.lab = function (sec, def) {
  const F = ui.labFiles(def);
  const box = h('div', { class: 'widget' });
  const msg = h('span', { class: 'small', 'aria-live': 'polite' });
  const view = h('div');
  const show = (v) => { view.innerHTML = ''; view.append(v === 'file' ? ui.codebox(F.student, 'py', { tall: true }) : ui.codebox(F.readme, '', { tall: true })); };
  const tabs = ui.seg([['file', 'Your file'], ['readme', 'README']], 'file', show);
  const save = async (filename, files) => {
    msg.className = 'small'; msg.textContent = 'Waiting for you to confirm the download…';
    try {
      const dl = await C.downloadsP;
      await dl.save({ filename, data: C.zip(files) });
      msg.className = 'fb ok'; msg.textContent = 'Saved ' + filename + '. Extract it into your course folder.';
    } catch (e) {
      const code = e && e.code;
      msg.className = 'fb no';
      msg.textContent = code === 'declined' ? 'Download cancelled.' : code === 'rate_limited' ? 'Another download prompt is open. Try again in a moment.'
        : 'Download is not available here. Use Copy file, then save it as ' + F.name + '.';
    }
  };
  const dlBtn = C.btn('Download lab (.zip)', () => save(def.id + '_lab.zip', [{ name: F.name, data: F.student }, { name: 'README.txt', data: F.readme }]), 'primary');
  const solBtn = C.btn('Download solution (.zip)', () => save(def.id + '_solution.zip', [{ name: F.solName, data: F.solution }]), 'small');
  dlBtn.hidden = true; solBtn.hidden = true;
  const copyBtn = C.btn('Copy file', () => ui.copyText(F.student, copyBtn));
  box.append(
    h('div', { class: 'whead' }, h('div', { class: 'wtitle' }, F.name), h('span', { class: 'wno' }, 'Lab file')),
    h('p', { class: 'wdesc' }, 'One file: the helpers you need at the top, your TODOs in the middle, the checker at the bottom. Run ', h('span', { class: 'inl' }, 'python ' + F.name + ' check'), ' after every change.'),
    h('div', { class: 'ctlrow' }, tabs.el, dlBtn, copyBtn, msg),
    view,
    h('details', { class: 'reveal' }, h('summary', null, 'Solution (try for real first)'),
      h('div', { class: 'rv' },
        h('p', { class: 'small muted' }, 'The same file with every TODO filled in. Read it after your version passes, or after an honest hour stuck on one task. The checker in it should print PASS for everything.'),
        solBtn, ui.codebox(F.solution, 'py', { tall: true }))));
  show('file');
  sec.append(box);
  if (!C.downloadsP) {
    const cl = window.claude;
    C.downloadsP = cl && typeof cl.use === 'function' ? Promise.resolve(cl.use('downloads')).catch(() => null) : Promise.resolve(null);
  }
  C.downloadsP.then((dl) => { if (dl) { dlBtn.hidden = false; solBtn.hidden = false; } });
};
})();
