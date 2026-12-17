/* Module 2 widget 2.5: PUCT on one tic-tac-toe position, with a prior at the root that is uniform, good or misleading.
   The search itself is C.ttt.puct, so that it can be tested outside the page. */
(function () {
'use strict';
const C = window.Course, T = C.ttt;
T.PUCT_ROOT = 'X.O.O...X';
T.PRIORS = {
  uniform: { 1: 0.2, 3: 0.2, 5: 0.2, 6: 0.2, 7: 0.2 },
  good: { 1: 0.1, 3: 0.1, 5: 0.1, 6: 0.6, 7: 0.1 },
  bad: { 1: 0.9, 3: 0.025, 5: 0.025, 6: 0.025, 7: 0.025 },
};
/* o: {prior, leaf: 'roll' or 'exact', cp, budget}. Node: {b, move, P, mover, N, W, kids, end}; W adds up the score of
   `mover`, the player who made `move` (win 1, draw 0.5). Returns the root; `settled`, the iteration from which square 6
   stays the most visited (null if it is not ahead at the end); and, if `record`, the root's visit shares about 200 times. */
T.puct = function (o, seed, record) {
  const rng = C.rng(seed), b0 = T.PUCT_ROOT;
  const mk = (b, move, P, mover) => ({ b, move, P, mover, N: 0, W: 0, kids: null, end: T.winner(b) });
  const expand = (nd, pri) => {
    const ms = T.moves(nd.b), who = T.toMove(nd.b);
    nd.kids = ms.map((m) => mk(T.play(nd.b, m), m, pri ? pri[m] : 1 / ms.length, who));
  };
  const val = (end, who) => (end === 'D' ? 0.5 : end === who ? 1 : 0);
  function leaf(nd) { // the score of nd.mover, from 0 to 1
    if (nd.end) return val(nd.end, nd.mover);
    if (o.leaf === 'exact') { const x = (T.solve(nd.b) + 1) / 2; return nd.mover === 'X' ? x : 1 - x; }
    let b = nd.b, w;
    while (!(w = T.winner(b))) { const ms = T.moves(b); b = T.play(b, ms[Math.floor(rng() * ms.length)]); }
    return val(w, nd.mover);
  }
  const root = mk(b0, null, 1, T.toMove(b0) === 'X' ? 'O' : 'X');
  expand(root, T.PRIORS[o.prior]);
  const k6 = root.kids.find((k) => k.move === 6), every = Math.max(1, Math.round(o.budget / 200)), pts = {};
  for (const k of root.kids) pts[k.move] = [];
  let lastNot = 0;
  for (let t = 1; t <= o.budget; t++) {
    let nd = root;
    const path = [root];
    while (nd.kids && !nd.end) {
      const sq = Math.sqrt(nd.N);
      let best = null, bs = -Infinity;
      for (const ch of nd.kids) { // ties go to the higher prior, then to the lower square
        const sc = (ch.N ? ch.W / ch.N : 0.5) + o.cp * ch.P * sq / (1 + ch.N);
        if (sc > bs + 1e-12 || (sc > bs - 1e-12 && ch.P > best.P)) { best = ch; bs = sc; }
      }
      nd = best; path.push(nd);
    }
    if (!nd.end) expand(nd, null);
    let v = leaf(nd);
    for (let i = path.length - 1; i >= 0; i--) { path[i].N++; path[i].W += v; v = 1 - v; }
    if (root.kids.some((k) => k !== k6 && k.N >= k6.N)) lastNot = t;
    if (record && t % every === 0) for (const k of root.kids) pts[k.move].push([t, k.N / t]);
  }
  return { root, settled: lastNot < o.budget ? lastNot + 1 : null, pts };
};
})();

Course.module({ id: 'm2', widgets: {

puct(el) {
  const C = Course, { h } = C, T = C.ttt, S = C.stats;
  const ORDER = [6, 1, 3, 5, 7], COLOR = { 6: 'var(--s1)', 1: 'var(--s2)', 3: 'var(--s3)', 5: 'var(--s4)', 7: 'var(--s5)' };
  const PNAME = { uniform: 'Uniform, 0.2 each', good: 'Good, 0.6 on square 6', bad: 'Misleading, 0.9 on square 1' };
  const BUD = { s: 200, m: 1000, l: 5000 };
  const body = C.ui.wbox(el, {
    no: 'Widget 2.5', title: 'PUCT: when the prior is wrong',
    desc: 'AlphaGo Zero and AlphaZero choose which move to search next with PUCT: the move with the highest <span class="tex">Q(a) + c_{\\text{puct}}\\,P(a)\\,\\frac{\\sqrt{N}}{1+N(a)}</span>. Q(a) is the average score after move a so far, N(a) its visits, N the visits of the node, and P(a) the prior, which in AlphaZero comes from the policy network. A move not yet tried counts as a draw, Q = 0.5. The position is <code>X.O.O...X</code>, X to move. O threatens to complete the diagonal 2-4-6, and only square 6 saves X: it blocks and threatens 3 and 7 at once, so X wins. Every other move loses. The prior applies at the root; deeper in the tree every move gets the same P. A leaf is scored by a random playout, as in widget 2.3, or by its exact value from the Module 1 solver, which stands in for a perfect value network.',
    tryit: 'With random playouts and 1,000 iterations, try each prior and read off when square 6 takes the lead for good. With the misleading prior, how many visits does square 1 soak up, and what happens to its Q as the tree grows underneath it? Set c_puct to 0.5, then to 4: which makes the wrong prior cost more, and why? Switch the leaf to <b>Perfect value</b> and try the priors again. Last, press <b>Compare</b>: how much does the answer of one run move with the dice?',
  });
  const group = (label, seg) => { seg.el.setAttribute('aria-label', label); return h('div', { class: 'ctl', style: 'flex:0 0 auto' }, h('span', null, label), seg.el); };
  let seed = S.seed(), busy = false, pend = false;
  const soon = () => { if (pend) return; pend = true; requestAnimationFrame(() => { pend = false; redo(); }); };
  const priorS = C.ui.seg([['uniform', 'Uniform'], ['good', 'Good'], ['bad', 'Misleading']], 'uniform', soon);
  const leafS = C.ui.seg([['roll', 'Random playout'], ['exact', 'Perfect value']], 'roll', soon);
  const budS = C.ui.seg([['s', '200'], ['m', '1,000'], ['l', '5,000']], 'm', soon);
  const cpS = C.ui.slider({ label: 'c_puct, the exploration weight', min: 0.1, max: 5, step: 0.1, value: 1.5, fmt: (v) => v.toFixed(1), on: soon });
  const st = { lead: C.ui.stat('6 leads from iteration', '–'), n6: C.ui.stat('Visits on 6', '–'), q6: C.ui.stat('Q(6)', '–'), q1: C.ui.stat('Q(1)', '–') };
  const verdict = h('p', { class: 'small', 'aria-live': 'polite', style: 'margin:4px 0' });
  const chartHost = h('div'), svg = T.svg(280, 'The position X.O.O...X, with the prior, the visits and the average score of each move');
  const cmpBtn = C.btn('Compare the three priors over 20 runs', compare, 'small');
  const prog = h('progress', { max: 60, value: 0, style: 'width:100%;height:10px;margin:8px 0' });
  prog.hidden = true;
  const cmpOut = h('div', { class: 'tblwrap' });
  body.append(
    h('div', { class: 'ctlrow' }, group('Prior at the root', priorS), group('Leaf value', leafS), group('Iterations', budS), cpS.el),
    h('div', { class: 'ctlrow', style: 'gap:6px' }, C.btn('New dice', () => { seed = S.seed(); redo(); }, 'small'), cmpBtn),
    h('div', { class: 'stats' }, ...Object.values(st).map((x) => x.el)), verdict,
    h('div', { class: 'wsplit' }, chartHost, h('div', null, svg,
      h('p', { class: 'small muted', style: 'margin:6px 0' }, 'Each empty square shows its number (top left), its prior P (top right), its visits N (middle) and Q, X’s average score after it (bottom). Green squares win with perfect play, red ones lose.'))),
    prog, cmpOut);
  const chart = C.chart.line(chartHost, { series: [], xLabel: 'Iterations', yLabel: 'Share of the root’s visits', yMin: 0, yMax: 1, endLabels: false,
    fmtY: (v) => Math.round(v * 100) + '%', fmtX: (v) => C.int(v), aria: 'The share of the root’s visits each move has had, over the iterations' });
  const opts = () => ({ prior: priorS.get(), leaf: leafS.get(), cp: cpS.get(), budget: BUD[budS.get()] });
  function redo() {
    const o = opts(), res = T.puct(o, seed, true), kid = (m) => res.root.kids.find((k) => k.move === m);
    const k6 = kid(6), k1 = kid(1), q = (k) => (k.N ? (k.W / k.N).toFixed(3) : 'untried');
    st.lead.set(res.settled ? C.int(res.settled) : 'not by ' + C.int(o.budget));
    st.n6.set(C.int(k6.N) + ' (' + S.pct(k6.N / o.budget, 0) + ')');
    st.q6.set(q(k6)); st.q1.set(q(k1));
    const top = res.root.kids.reduce((a, b) => (b.N > a.N ? b : a));
    verdict.textContent = 'After ' + C.int(o.budget) + ' iterations the most visited move is ' + top.move +
      (top.move === 6 ? ', the winning move, so the search would play it.' : ', which loses: the search would play a losing move.') +
      ' Square 1 got ' + C.int(k1.N) + ' visits (' + S.pct(k1.N / o.budget, 0) + ').';
    chart.set(ORDER.map((m) => ({ name: 'Square ' + m + (m === 6 ? ' (wins)' : ''), color: COLOR[m], data: res.pts[m] })),
      { vlines: res.settled ? [{ x: res.settled, label: '6 leads from here' }] : [] });
    const pf = Object.fromEntries(T.perfect(T.PUCT_ROOT)), cells = [];
    for (const k of res.root.kids) {
      const v = pf[k.move], wl = v > 0 ? 'wins' : v < 0 ? 'loses' : 'draws';
      cells[k.move] = { fill: v > 0 ? 'var(--good-soft)' : v < 0 ? 'var(--bad-soft)' : 'var(--surface-2)', top: String(k.move), tr: 'P ' + k.P,
        big: C.int(k.N), small: k.N ? 'Q ' + (k.W / k.N).toFixed(2) : 'untried',
        label: 'Square ' + k.move + ', ' + wl + ' with perfect play: prior ' + k.P + ', ' + k.N + ' visits' + (k.N ? ', Q ' + (k.W / k.N).toFixed(2) : '') };
    }
    T.draw(svg, T.PUCT_ROOT, cells);
  }
  async function compare() {
    if (busy) return;
    busy = true; cmpBtn.disabled = true; prog.hidden = false; prog.value = 0;
    const o = opts(), rows = [];
    for (const pr of ['uniform', 'good', 'bad']) {
      const xs = [];
      let never = 0;
      for (let r = 0; r < 20; r++) {
        const res = T.puct({ ...o, prior: pr }, 1000 + r, false);
        if (res.settled == null) never++; else xs.push(res.settled);
        prog.value++;
        await C.sleep(0);
        if (!el.isConnected) return;
      }
      rows.push([pr, xs, never]);
    }
    busy = false; cmpBtn.disabled = false; prog.hidden = true;
    const f = (x) => C.int(Math.round(x)), cell = (xs, fn) => (xs.length ? f(fn(xs)) : '–');
    cmpOut.innerHTML = '<table class="tbl"><thead><tr><th>Prior at the root</th><th class="r">6 leads from iteration: mean</th><th class="r">Fastest</th><th class="r">Slowest</th><th class="r">Runs where 6 was not ahead at the end</th></tr></thead><tbody>' +
      rows.map(([pr, xs, never]) => '<tr><td>' + PNAME[pr] + '</td><td class="r">' + cell(xs, (a) => a.reduce((x, y) => x + y, 0) / a.length) + '</td><td class="r">' +
        cell(xs, (a) => Math.min(...a)) + '</td><td class="r">' + cell(xs, (a) => Math.max(...a)) + '</td><td class="r">' + never + ' of 20</td></tr>').join('') +
      '</tbody></table><p class="small muted" style="margin:0">' + (o.leaf === 'exact' ? 'Perfect values' : 'Random playouts') + ', c_puct ' + o.cp.toFixed(1) + ', ' +
      C.int(o.budget) + ' iterations, the same 20 seeds for each prior. The mean, fastest and slowest count only the runs where 6 was ahead at the end.' +
      (o.leaf === 'exact' ? ' With perfect values nothing is random, so the 20 runs of a prior are identical.' : '') + '</p>';
  }
  redo();
},

} });
