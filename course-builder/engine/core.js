/* WarRoom Academy: core. Helpers, course data, storage, theme, routing, home. */
(function () {
'use strict';
const C = window.Course = window.Course || {};
const SVGNS = 'http://www.w3.org/2000/svg';

/* ---------- DOM helpers ---------- */
function add(el, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) add(el, k);
    else if (k instanceof Node) el.appendChild(k);
    else el.appendChild(document.createTextNode(String(k)));
  }
}
function build(el, attrs, kids) {
  if (attrs) for (const k in attrs) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'html') el.innerHTML = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
C.h = (tag, attrs, ...kids) => build(document.createElement(tag), attrs, kids);
C.s = (tag, attrs, ...kids) => build(document.createElementNS(SVGNS, tag), attrs, kids);
C.$ = (sel, root) => (root || document).querySelector(sel);
C.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
C.esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
C.int = (n) => Math.round(n).toLocaleString('en-US');
C.fmt = (x, d) => (x == null || !isFinite(x)) ? '–' : Number(x).toFixed(d == null ? 2 : d);
C.clamp = (x, a, b) => Math.max(a, Math.min(b, x));
C.css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
C.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
C.withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej({ code: 'timeout' }), ms))]);
C.rng = function (seed) { // mulberry32: reproducible random numbers in [0, 1)
  let a = (seed >>> 0) || 1;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const { h, $, $$ } = C;

/* ---------- course data ---------- */
C.PARTS = [
  { id: 'I', name: 'Search', mods: ['m1', 'm2'] },
  { id: 'II', name: 'Learning', mods: ['m3', 'm4', 'm5'] },
  { id: 'III', name: 'Imitation', mods: ['m6', 'm7', 'm8'] },
  { id: 'IV', name: 'Reinforcement', mods: ['m9', 'm10', 'm11', 'm12'] },
  { id: 'V', name: 'Language models', mods: ['m13', 'm14', 'm15', 'm16', 'm17'] },
];
C.MODS = {
  m1: { n: 1, ready: true, title: 'Search: minimax and alpha-beta', sub: "Game trees, Shannon's evaluation function, pruning, and why search alone cannot play Zero Hour." },
  m2: { n: 2, ready: true, title: 'Bandits and Monte Carlo tree search', sub: 'Exploration against exploitation, testing two plans properly, UCT, and the AlphaGo family.' },
  m3: { n: 3, ready: true, title: 'Loss functions and gradient descent', sub: 'Softmax, cross-entropy, KL, learning rates and momentum: what your training loop minimises.' },
  m4: { n: 4, title: 'Backpropagation from scratch', sub: 'Build a tiny autograd engine and train a network with it.',
    plan: ['Computational graphs and the chain rule, written out node by node', 'Reverse-mode differentiation: why one backward pass gives every gradient', 'Build a micrograd-style <code>Value</code> class with a topological-order <code>backward()</code>', 'Check gradients numerically with finite differences', 'Train a 2-16-16-1 network on the two-moons data set and watch the decision boundary form', 'Matrix form, <i>&part;L/&part;W = x&#7488;&delta;</i>; vanishing gradients, initialisation, residual connections'],
    base: 'What <code>loss.backward()</code> computes in <code>bot/imitate.py</code>.' },
  m5: { n: 5, title: 'PyTorch and the GPU', sub: 'Tensors, optimisers, mixed precision, and reading a training log.',
    plan: ['Tensors, dtypes, devices and broadcasting', '<code>nn.Module</code>, parameters and the training loop', 'SGD, momentum, Adam and AdamW with bias correction; weight decay against L2', 'bf16, autocast and loss scaling', 'Batching and GPU memory', 'Gradient clipping, z-loss and warmup', 'Reading a training log line by line', 'Labs run in a separate course environment, never the bot&rsquo;s venv'],
    base: 'Autocast in <code>act</code>; the <code>recipe_lr</code> schedule.' },
  m6: { n: 6, title: 'Behaviour cloning heads', sub: 'How WarRoom-Net turns a game state into an order, a target and a delay.',
    plan: ['Factorised autoregressive heads: order type, then units, then target, then delay', 'Masking illegal actions with &minus;1e4', 'Pointer networks over up to 512 entities', 'Spatial heads: 64&times;64 cells, then 8&times;8 sub-cells', 'Rare classes: class weights, focal loss, logit adjustment (TStarBot-X; Menon et al.)', 'Strict and lenient metrics, and calibration'],
    base: '<code>losses</code>, <code>type_weights</code>, <code>TYPE_W</code>, <code>LOC_SUB</code>, <code>DELAY_BINS</code> in <code>bot/imitate.py</code>.' },
  m7: { n: 7, title: 'Compounding error and DAgger', sub: 'Why a copied policy drifts, loops and stalls, and what fixes it.',
    plan: ['Ross and Bagnell: why errors compound as O(T&sup2;&epsilon;)', 'DAgger, and what to do when there is no expert to ask', 'DART: adding noise while recording demonstrations', 'Loops and stalls: the rally-point loop and the Dozer burst', 'A gridworld where you watch a cloned policy drift'],
    base: 'The numbers in QUESTIONS #30 and #31.' },
  m8: { n: 8, title: 'Memory: RNNs and attention', sub: 'Partial observability, LSTMs, attention from scratch, and the KV cache.',
    plan: ['Partial observability and POMDPs', 'RNN, LSTM and GRU cells', 'Attention from scratch, then entity transformers', 'O(T&sup2;) attention against O(T) recurrence', 'The KV cache (your quiz question 7)', 'Lab: a recall task, timing both kinds of memory'],
    base: '<code>encode</code> and <code>remember</code> in <code>bot/imitate.py</code>.' },
  m9: { n: 9, title: 'Reinforcement learning foundations', sub: 'MDPs, Bellman equations, Q-learning and reward design.',
    plan: ['MDPs, returns and discounting', 'Bellman equations; value iteration and policy iteration', 'Monte Carlo, TD and TD(&lambda;)', 'Q-learning, SARSA and DQN', 'Reward design, and the z pseudo-reward', 'Lab: tabular Q-learning on a gridworld and on tic-tac-toe'],
    base: 'The reward in <code>joint_gpu/bot/gpu_learner.py</code>.' },
  m10: { n: 10, title: 'Policy gradients, PPO and GAE', sub: 'From REINFORCE to the PPO loop in your learner.',
    plan: ['REINFORCE and the log-derivative trick', 'Baselines and actor-critic', 'Generalised advantage estimation', 'The PPO clipped objective and the entropy bonus', 'The implementation details that matter', 'Lab: a PPO loop on a small environment'],
    base: '<code>gae</code> in <code>bot/online.py</code>; <code>update</code> and <code>self.value</code> in <code>joint_gpu/bot/gpu_learner.py</code>.' },
  m11: { n: 11, title: 'BC plus RL with a KL leash', sub: 'Fine-tuning a cloned policy without forgetting how people play.',
    plan: ['Forward and reverse KL, and which one fine-tuning uses', 'The k1, k2 and k3 KL estimators', 'Your <code>kl_cost</code>, line by line', "AlphaStar's z, TStarBot-X, ROA-Star and SCC", 'The parallel with RLHF for language models', 'Diagnosing mode collapse'],
    base: '<code>kl_cost</code> (<code>bot/online.py:509</code>), <code>--kl 0.10</code>, <code>kl_capped</code>.' },
  m12: { n: 12, title: 'Self-play, leagues and Elo', sub: 'Opponents, cycles, ratings, and gates you can trust.',
    plan: ['Rock-paper-scissors cycles, and why naive self-play chases its tail', 'Fictitious play and PSRO', 'The AlphaStar league and prioritised fictitious self-play', 'Elo, Bradley&ndash;Terry, TrueSkill and Nash averaging', 'Gates with confidence intervals; McNemar on paired seeds'],
    base: 'Seeds 500&ndash;599 and the 200-game gates.' },
  m13: { n: 13, title: 'Language modelling and sampling', sub: 'Tokens, next-token loss, perplexity, temperature and min_p.',
    plan: ['Tokenisation and byte-pair encoding', 'Next-token cross-entropy and perplexity', 'From n-grams to neural language models', 'Sampling: temperature, top-k, top-p, min_p; beam search', 'Lab: a character-level model in the makemore style'],
    base: '<code>_sample</code> in <code>bot/imitate.py</code>.' },
  m14: { n: 14, title: 'Transformers and the KV cache', sub: 'Build a small GPT, then make generation fast.',
    plan: ['Self-attention, multi-head attention and RoPE', 'Pre-norm blocks and the residual stream', 'Counting parameters and FLOPs: about 6N per training token, 2N per generated token', 'How much memory the KV cache takes', 'The idea behind FlashAttention', 'Lab: a GPT in about 200 lines, then add a cache'] },
  m15: { n: 15, title: 'Scale', sub: 'Scaling laws, Chinchilla, in-context learning, and budgeting compute.',
    plan: ['Kaplan scaling laws', 'Chinchilla: about 20 tokens per parameter', 'The emergence debate', 'In-context learning', 'Data quality and mixtures', 'Data, tensor and pipeline parallelism', 'Budgeting an A100', 'Lab: fit a scaling law (training only with your OK)'] },
  m16: { n: 16, title: 'From language model to agent', sub: 'Instruction tuning, RLHF, DPO, tools, ReAct and game agents.',
    plan: ['Instruction tuning, RLHF and DPO', 'Tool use and ReAct', 'Game agents: Voyager, SIMA and Cicero', 'Coding agents and how they fail', 'Evaluations', 'Directing Claude and Gemini on WarRoom-Net', 'Lab: an in-page ReAct loop with tools'] },
  m17: { n: 17, title: 'Capstone: commander and soldiers', sub: 'An LLM commander over a learned policy: design, gates and ablations.',
    plan: ['An LLM commander over a learned policy, and the interface between them', 'Latency budgets and fallbacks', 'Gates with confidence intervals; ablations', 'Write the design document and the experiment plan'] },
};
C.SECS = [['brief', 'Briefing'], ['intel', 'Intel'], ['sandbox', 'Sandbox'], ['drill', 'Paper drill'], ['lab', 'Field lab'], ['base', 'Your base'], ['command', 'Command'], ['debrief', 'Debrief'], ['archives', 'Archives']];

// [year, kind, milestone, title, text, module, link]
const W = 'https://en.wikipedia.org/wiki/', AX = 'https://arxiv.org/abs/';
C.TIMELINE = [
  ['1847', 'learn', 0, "Cauchy's gradient descent", 'To solve a system of equations, step again and again against the gradient of a function that is smallest at the solution. Every training loop still does this.', 'm3', W + 'Gradient_descent'],
  ['1948', 'learn', 0, 'Shannon, "A Mathematical Theory of Communication"', 'Entropy and the bit. A cross-entropy loss is the average length, in nats, of a code for what really happened, built from the model&rsquo;s probabilities.', 'm3', W + 'A_Mathematical_Theory_of_Communication'],
  ['1950', 'search', 1, 'Shannon, "Programming a Computer for Playing Chess"', 'Minimax over a game tree with a hand-written evaluation function. He put chess at roughly 10^120 possible games.', 'm1', W + 'Claude_Shannon'],
  ['1951', 'learn', 0, 'Robbins and Monro, stochastic approximation', 'Steps along noisy gradients still reach the answer if the step sizes add up to infinity while their squares add up to a finite number: the root of SGD.', 'm3', W + 'Stochastic_approximation'],
  ['1952', 'search', 0, 'Strachey, Turochamp and OXO', 'The first game programs: draughts on the Ferranti Mark 1, Turing and Champernowne\'s chess on paper, noughts and crosses on EDSAC.', 'm1', W + 'OXO_(video_game)'],
  ['1956', 'search', 0, 'The Dartmouth workshop', 'The field gets its name, artificial intelligence. Game playing is one of its first test beds.', 'm1', W + 'Dartmouth_workshop'],
  ['1959', 'learn', 1, "Samuel's checkers player", 'Learns its own evaluation function by playing against itself, and popularises the phrase "machine learning".', 'm1', W + 'Arthur_Samuel_(computer_scientist)'],
  ['1964', 'learn', 0, "Polyak's heavy ball", 'Momentum: each step keeps part of the last one, so a long, narrow valley is crossed far faster than by plain gradient descent.', 'm3', 'https://distill.pub/2017/momentum/'],
  ['1975', 'search', 0, 'Knuth and Moore analyse alpha-beta', 'With perfect move ordering, alpha-beta searches about twice as deep as minimax for the same work.', 'm1', W + 'Alpha%E2%80%93beta_pruning'],
  ['1986', 'learn', 1, 'Backpropagation popularised', 'Rumelhart, Hinton and Williams show multi-layer networks can learn useful internal representations.', 'm4', W + 'Backpropagation'],
  ['1989', 'rl', 0, "Watkins' Q-learning", 'Learn the value of each action from experience, without a model of the game.', 'm9', W + 'Q-learning'],
  ['1992', 'rl', 1, 'TD-Gammon', 'A neural network trained only by self-play with temporal-difference learning reaches expert backgammon.', 'm9', W + 'TD-Gammon'],
  ['1994', 'search', 0, 'Chinook', 'Takes the world man-machine checkers title. In 2007 its team proves that perfect checkers is a draw.', 'm1', W + 'Chinook_(computer_program)'],
  ['1997', 'search', 1, 'Deep Blue beats Kasparov', '3.5 to 2.5 in a six-game match: alpha-beta search on custom chips, about 200 million positions a second.', 'm1', W + 'Deep_Blue_(chess_computer)'],
  ['2006', 'search', 1, 'Monte Carlo tree search and UCT', 'Coulom, and Kocsis and Szepesv&aacute;ri: grow the tree where random playouts look promising. Computer Go improves sharply.', 'm2', W + 'Monte_Carlo_tree_search'],
  ['2013', 'rl', 0, 'DQN plays Atari from pixels', 'One network, many games, learned from the screen and the score alone (Nature paper 2015).', 'm9', AX + '1312.5602'],
  ['2016', 'rl', 1, 'AlphaGo beats Lee Sedol', '4 to 1. Policy and value networks guide Monte Carlo tree search; trained on human games, then self-play.', 'm2', W + 'AlphaGo_versus_Lee_Sedol'],
  ['2017', 'llm', 1, 'The Transformer', '"Attention Is All You Need": attention replaces recurrence. Every modern language model descends from it.', 'm14', AX + '1706.03762'],
  ['2017', 'rl', 0, 'PPO', 'Proximal Policy Optimization: a simple, stable policy-gradient method. It trains OpenAI Five and your learner.', 'm10', AX + '1707.06347'],
  ['2017', 'rl', 0, 'AlphaGo Zero, then AlphaZero', 'No human games at all: self-play plus search. One algorithm masters Go, chess and shogi.', 'm2', AX + '1712.01815'],
  ['2018', 'llm', 0, 'GPT and BERT', 'Pretrain on a large amount of text, then fine-tune. Language models become general tools.', 'm13', AX + '1810.04805'],
  ['2019', 'rl', 1, 'OpenAI Five', 'Beats the world champions at Dota 2 with PPO at very large scale.', 'm12', AX + '1912.06680'],
  ['2019', 'rl', 1, 'AlphaStar reaches Grandmaster', 'StarCraft II: behaviour cloning from human replays, then reinforcement learning in a league. The closest relative of WarRoom-Net.', 'm11', W + 'AlphaStar_(software)'],
  ['2019', 'rl', 0, 'MuZero', 'Learns its own model of the game and plans with it, without being told the rules.', 'm2', AX + '1911.08265'],
  ['2020', 'llm', 1, 'GPT-3 and scaling laws', 'Few-shot learning from the prompt alone; loss falls as a smooth power law in size, data and compute.', 'm15', AX + '2005.14165'],
  ['2020', 'rl', 0, 'TStarBot-X and SCC', 'StarCraft II agents on smaller budgets: what still works when you cannot afford AlphaStar.', 'm11', AX + '2011.13729'],
  ['2022', 'llm', 0, 'InstructGPT, PaLM and Chinchilla', 'Following instructions via RLHF; scale; and the finding that most models were trained on too little data.', 'm15', AX + '2203.15556'],
  ['2022', 'learn', 0, 'VPT', 'Minecraft from online videos: label a small set of actions, train an inverse model, label the rest, then clone.', 'm7', AX + '2206.11795'],
  ['2022', 'llm', 0, 'Cicero', 'Human-level Diplomacy: a language model negotiates while a planner chooses the moves.', 'm16', W + 'Cicero_(AI)'],
  ['2022', 'llm', 1, 'ChatGPT', 'Released 30 November. Language models reach everyone, and coding agents follow.', 'm16', W + 'ChatGPT'],
  ['2023', 'llm', 0, 'Voyager and DPO', 'An agent that writes its own Minecraft skills as code; a simpler replacement for RLHF.', 'm16', AX + '2305.16291'],
  ['2023', 'rl', 0, 'AlphaStar Unplugged', 'Offline reinforcement learning on StarCraft II replays alone, with no live games.', 'm11', AX + '2308.03526'],
  ['2024', 'llm', 0, 'SIMA', 'One agent follows spoken-style instructions across many 3D games, using only the screen and keyboard.', 'm16', AX + '2404.10179'],
];

/* ---------- module registry ---------- */
const DEFS = {};
C.DEFS = DEFS;
C.module = function (p) {
  const d = DEFS[p.id] || (DEFS[p.id] = { id: p.id, sections: {}, widgets: {} });
  for (const k in p) {
    if (k === 'id') continue;
    if (k === 'sections' || k === 'widgets' || k === 'lab') d[k] = Object.assign(d[k] || {}, p[k]);
    else d[k] = p[k];
  }
};

/* ---------- storage ---------- */
const LS = 'wra:';
function lsGet(k) { try { const v = localStorage.getItem(LS + k); return v == null ? null : JSON.parse(v); } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(LS + k, JSON.stringify(v)); return true; } catch (e) { return false; } }
function lsOK() { try { localStorage.setItem(LS + 'probe', '1'); localStorage.removeItem(LS + 'probe'); return true; } catch (e) { return false; } }

const Store = C.Store = {
  mode: 'pending', db: null, cache: {}, q: {}, roPaths: {},
  label(t) { const el = $('#savestate'); if (el) el.textContent = t; },
  saved() { this.label(this.mode === 'db' ? 'Saved to your account' : this.mode === 'local' ? 'Saved on this device' : 'Not saving'); },
  async init() {
    let db = null, user = null;
    const cl = window.claude;
    if (cl && typeof cl.use === 'function') {
      const late = (p) => Promise.race([p, C.sleep(10000).then(() => null)]).catch(() => null);
      [db, user] = await Promise.all([late(cl.use('db')), late(cl.use('user'))]);
    }
    let owner = false;
    if (db && user) { try { owner = (await C.withTimeout(user.isOwner(), 8000)) === true; } catch (e) { owner = false; } }
    if (db && owner) { this.mode = 'db'; this.db = db; }
    else this.mode = lsOK() ? 'local' : 'none';
    this.label(this.mode === 'db' ? 'Progress saves to your account' : this.mode === 'local' ? 'Progress saves on this device' : 'Progress is not saved');
  },
  peek(path) { return this.cache[path]; },
  async get(path) {
    await this.ready;
    if (path in this.cache) return this.cache[path];
    if (this.loading && this.loading[path]) return this.loading[path];
    this.loading = this.loading || {};
    const p = (async () => {
      let v = null;
      if (this.mode === 'db') {
        try {
          const snap = await C.withTimeout(this.db.doc(path).get(), 10000);
          v = snap && snap.exists ? (snap.data() || null) : null;
          (this.q[path] = this.q[path] || { last: null, next: null, busy: false }).last = v ? JSON.stringify(v) : null;
        } catch (e) {
          // Could not read: never overwrite the account copy with a partial one. Use this device for this path.
          this.roPaths[path] = true;
          v = lsGet(path);
        }
      } else if (this.mode === 'local') v = lsGet(path);
      if (!(path in this.cache)) this.cache[path] = v;
      delete this.loading[path];
      return this.cache[path];
    })();
    this.loading[path] = p;
    return p;
  },
  set(path, val) {
    const js = JSON.stringify(val);
    this.cache[path] = JSON.parse(js);
    if (this.mode === 'local' || (this.mode === 'db' && this.roPaths[path])) {
      if (lsSet(path, val)) this.label('Saved on this device'); else this.label('Save failed');
      return Promise.resolve();
    }
    if (this.mode !== 'db') return Promise.resolve();
    const q = this.q[path] || (this.q[path] = { last: null, next: null, busy: false });
    if (js === q.last) return Promise.resolve();
    q.next = js;
    if (q.busy) return q.busy;
    q.busy = (async () => {
      while (q.next !== null) {
        const cur = q.next; q.next = null;
        if (cur === q.last) continue;
        this.label('Saving…');
        let ok = false;
        for (let i = 0; i < 2 && !ok; i++) {
          try { await this.db.doc(path).set(JSON.parse(cur)); ok = true; }
          catch (e) { if (!e || e.code !== 'unavailable' || i === 1) break; await C.sleep(1200); }
        }
        if (ok) { q.last = cur; this.saved(); }
        else { lsSet(path, JSON.parse(cur)); this.label('Save failed (kept on this device)'); }
      }
      q.busy = false;
    })();
    return q.busy;
  },
};
Store.ready = new Promise((res) => { Store._resolve = res; });

/* progress/<module> = {secs:{brief:true}, drills:{id:true}, quiz:{best, of}, t} */
C.prog = {
  async get(id) { const p = await Store.get('progress/' + id); return p || { secs: {}, drills: {} }; },
  async update(id, fn) {
    await Store.get('progress/' + id);
    const cur = Store.peek('progress/' + id) || {};
    const n = JSON.parse(JSON.stringify(cur));
    n.secs = n.secs || {}; n.drills = n.drills || {};
    fn(n); n.t = Date.now();
    Store.set('progress/' + id, n);
    navProgress(id, n);
    return n;
  },
};

/* ---------- theme ---------- */
const THEMES = ['auto', 'light', 'dark'];
function themeGet() { try { return localStorage.getItem(LS + 'theme') || 'auto'; } catch (e) { return 'auto'; } }
function themeApply(m) {
  if (m === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = m;
  const b = $('#themebtn'); if (b) b.textContent = 'Theme: ' + m;
  window.dispatchEvent(new Event('themechange'));
}
C.isDark = () => {
  const t = document.documentElement.dataset.theme;
  if (t) return t === 'dark';
  return !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
};

/* ---------- navigation ---------- */
function partOf(id) { return C.PARTS.find((p) => p.mods.includes(id)); }
function buildNav() {
  const nl = $('#navlist');
  nl.innerHTML = '';
  nl.append(h('a', { class: 'nav-home', href: '#home', 'data-id': 'home' }, 'Course home'));
  for (const p of C.PARTS) {
    nl.append(h('div', { class: 'nav-part' }, 'Part ' + p.id + ' · ' + p.name));
    for (const id of p.mods) {
      const m = C.MODS[id];
      nl.append(h('a', { class: 'nav-mod' + (m.ready ? '' : ' planned'), href: '#' + id, 'data-id': id },
        h('span', { class: 'n' }, String(m.n).padStart(2, '0')),
        h('span', null, m.title),
        h('span', { class: 'pg' }, m.ready ? '' : 'plan'),
        m.ready ? h('span', { class: 'pbar' }, h('i')) : null));
    }
  }
}
function navProgress(id, p) {
  const a = $('#navlist a[data-id="' + id + '"]');
  if (!a || !C.MODS[id].ready) return;
  const n = C.SECS.filter(([k]) => p && p.secs && p.secs[k]).length;
  a.querySelector('.pg').textContent = n + '/' + C.SECS.length;
  const bar = a.querySelector('.pbar i'); if (bar) bar.style.width = (100 * n / C.SECS.length) + '%';
}
function navActive(id) {
  for (const a of $$('#navlist a')) a.classList.toggle('on', a.dataset.id === id);
}
function setNavOpen(open) {
  document.body.classList.toggle('navopen', open);
  const b = $('#navbtn'); if (b) b.setAttribute('aria-expanded', open ? 'true' : 'false');
}

/* ---------- home ---------- */
function buildHome() {
  const rm = $('#roadmap');
  rm.innerHTML = '';
  for (const p of C.PARTS) {
    rm.append(h('div', { class: 'part' },
      h('div', { class: 'part-h' }, h('span', { class: 'pn' }, 'PART ' + p.id), h('h3', null, p.name)),
      h('div', { class: 'mods' }, p.mods.map((id) => {
        const m = C.MODS[id];
        return h('a', { class: 'mcard', href: '#' + id },
          h('div', { class: 'top' }, h('span', { class: 'num' }, 'Module ' + m.n), h('span', { class: 'tag' + (m.ready ? ' ready' : '') }, m.ready ? 'Ready' : 'Planned')),
          h('div', { class: 'ttl' }, m.title),
          h('div', { class: 'sub' }, m.sub));
      }))));
  }
  const kinds = [['all', 'All'], ['search', 'Search'], ['learn', 'Learning'], ['rl', 'RL'], ['llm', 'LLM'], ['mile', 'Milestones']];
  const tf = $('#tlfilters'), tl = $('#timeline');
  let cur = 'all';
  const draw = () => {
    tl.innerHTML = '';
    for (const [yr, k, mile, title, text, mod, link] of C.TIMELINE) {
      if (cur === 'mile' ? !mile : (cur !== 'all' && cur !== k)) continue;
      const m = C.MODS[mod];
      tl.append(h('li', { class: 'k-' + k },
        h('span', { class: 'yr' }, yr),
        h('div', { class: 'ev' },
          h('b', { html: title }), m ? h('a', { class: 'mod', href: '#' + mod }, 'M' + m.n) : null,
          h('p', { html: text + (link ? ' <a class="lk" target="_blank" rel="noopener" href="' + link + '">Read&nbsp;&rarr;</a>' : '') }))));
    }
  };
  for (const [k, label] of kinds) {
    tf.append(h('button', { class: 'chip' + (k === cur ? ' on' : ''), type: 'button', 'data-k': k, onclick: (e) => {
      cur = k; for (const b of $$('button', tf)) b.classList.toggle('on', b.dataset.k === k); draw();
    } }, label));
  }
  draw();
  for (const b of $$('#hometoc [data-go]')) b.addEventListener('click', () => {
    const t = document.getElementById(b.dataset.go); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  for (const d of $$('#home [data-code]')) {
    const box = C.ui && C.ui.codebox ? C.ui.codebox(d.textContent.trim(), d.dataset.code) : h('pre', { class: 'code' }, d.textContent.trim());
    d.replaceWith(box);
  }
}

/* ---------- routing ---------- */
let routeTok = 0;
function parseHash() {
  const raw = decodeURIComponent((location.hash || '').replace(/^#\/?/, ''));
  const [id, sec] = raw.split('/');
  return { id: id || 'home', sec: sec || '' };
}
function route() {
  const tok = ++routeTok;
  setNavOpen(false);
  const { id, sec } = parseHash();
  if (!C.MODS[id]) {
    $('#mod').hidden = true; $('#mod').innerHTML = '';
    $('#home').hidden = false;
    navActive('home');
    const t = sec && document.getElementById(sec);
    if (t) t.scrollIntoView(); else window.scrollTo(0, 0);
    return;
  }
  navActive(id);
  renderModule(id, sec, tok);
}
C.alive = (tok) => tok === routeTok;

function renderModule(id, sec, tok) {
  const meta = C.MODS[id], def = DEFS[id], part = partOf(id);
  const root = $('#mod');
  root.innerHTML = '';
  $('#home').hidden = true; root.hidden = false;
  window.scrollTo(0, 0);
  root.append(h('header', { class: 'mhead' },
    h('div', { class: 'partline' }, 'Part ' + part.id + ' · ' + part.name + ' · Module ' + meta.n),
    h('h1', null, (def && def.title) || meta.title),
    h('p', { class: 'lede', html: (def && def.lede) || meta.sub })));
  const ordered = Object.keys(C.MODS);
  const i = ordered.indexOf(id);
  const pn = h('div', { class: 'ctlrow', style: 'justify-content:space-between;margin-top:34px' },
    i > 0 ? h('a', { class: 'btn', href: '#' + ordered[i - 1] }, '← Module ' + C.MODS[ordered[i - 1]].n) : h('span'),
    i < ordered.length - 1 ? h('a', { class: 'btn', href: '#' + ordered[i + 1] }, 'Module ' + C.MODS[ordered[i + 1]].n + ' →') : h('span'));

  if (!meta.ready || !def || !Object.keys(def.sections).length) {
    root.append(h('div', { class: 'planned-box' },
      h('div', { class: 'kicker' }, 'Planned module'),
      h('h3', { style: 'margin-top:6px' }, 'What this module will cover'),
      h('ul', { class: 'ticks' }, (meta.plan || []).map((x) => h('li', { html: x }))),
      meta.base ? h('p', { class: 'small', html: '<b>In your repository:</b> ' + meta.base }) : null,
      h('p', { class: 'small muted' }, 'It will be built in a later session with the same nine sections as the ready modules. Until then, the Archives sections of the ready modules point to good material.')), pn);
    return;
  }

  if (def.objectives) root.append(h('div', { class: 'objectives' }, h('h4', null, 'By the end you can'),
    h('ul', { class: 'ticks' }, def.objectives.map((o) => h('li', { html: o })))));
  const nav = h('nav', { class: 'secnav', 'aria-label': 'Sections' });
  root.append(nav);
  const boxes = {};
  C.SECS.forEach(([k, label], n) => {
    const sd = def.sections[k];
    if (!sd) return;
    const btn = h('button', { type: 'button', 'data-k': k, onclick: () => {
      const t = document.getElementById('s-' + k); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } }, h('span', { class: 'dot' }), label);
    nav.append(btn);
    const body = h('div', { class: 'prose', html: sd.html || '' });
    const sec = h('section', { class: 'sec', id: 's-' + k },
      h('div', { class: 'sec-h' }, h('span', { class: 'no' }, String(n + 1).padStart(2, '0') + ' · ' + label), h('h2', null, sd.t || label)),
      body);
    root.append(sec);
    if (C.ui) {
      if (k === 'lab' && def.lab && C.ui.lab) C.ui.lab(sec, def);
      if (k === 'debrief') { if (def.quiz && C.ui.quiz) C.ui.quiz(sec, def); if (C.ui.notes) C.ui.notes(sec, def); if (C.ui.tutor) C.ui.tutor(sec, def); }
    }
    const cb = h('input', { type: 'checkbox' });
    cb.addEventListener('change', () => {
      btn.classList.toggle('done', cb.checked);
      C.prog.update(id, (p) => { p.secs[k] = cb.checked; });
    });
    sec.append(h('label', { class: 'secdone' }, cb, 'Mark this section done'));
    boxes[k] = { cb, btn };
  });
  root.append(pn);
  if (C.ui && C.ui.enhance) C.ui.enhance(root, def);

  // Widgets start when they come near the screen.
  const start = (el) => {
    if (el.dataset.ready) return; el.dataset.ready = '1';
    const f = def.widgets && def.widgets[el.dataset.w];
    if (!f) { el.append(h('p', { class: 'muted small' }, 'Widget missing: ' + el.dataset.w)); return; }
    try { f(el, { id, tok }); }
    catch (e) { console.error(e); el.append(h('p', { class: 'fb no' }, 'This widget failed to start: ' + (e && e.message))); }
  };
  const ws = $$('[data-w]', root);
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) { io.unobserve(e.target); start(e.target); }
    }, { rootMargin: '700px 0px' });
    ws.forEach((el) => io.observe(el));
  } else ws.forEach(start);

  C.prog.get(id).then((p) => {
    if (tok !== routeTok) return;
    for (const k in boxes) { const on = !!(p.secs && p.secs[k]); boxes[k].cb.checked = on; boxes[k].btn.classList.toggle('done', on); }
    if (C.ui && C.ui.applyProgress) C.ui.applyProgress(root, def, p);
  });
  if (sec) { const t = document.getElementById('s-' + sec); if (t) setTimeout(() => t.scrollIntoView(), 30); }
  spy();
}

/* Highlight the section you are reading. */
let spyQueued = false;
function spy() {
  const root = $('#mod');
  if (root.hidden) return;
  const secs = $$('section.sec', root);
  if (!secs.length) return;
  let cur = secs[0].id;
  const lim = window.innerWidth <= 900 ? 130 : 90;
  for (const s of secs) if (s.getBoundingClientRect().top <= lim) cur = s.id;
  const nav = $('.secnav', root);
  for (const b of $$('button', nav)) {
    const on = 's-' + b.dataset.k === cur;
    if (on && !b.classList.contains('on')) nav.scrollTo({ left: b.offsetLeft - nav.clientWidth / 2 + b.clientWidth / 2, behavior: 'smooth' });
    b.classList.toggle('on', on);
  }
}
window.addEventListener('scroll', () => {
  if (spyQueued) return;
  spyQueued = true;
  requestAnimationFrame(() => { spyQueued = false; spy(); });
}, { passive: true });

/* ---------- boot ---------- */
function boot() {
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  themeApply(themeGet());
  $('#themebtn').addEventListener('click', () => {
    const m = THEMES[(THEMES.indexOf(themeGet()) + 1) % THEMES.length];
    try { localStorage.setItem(LS + 'theme', m); } catch (e) { /* theme just won't persist */ }
    themeApply(m);
  });
  if (window.matchMedia) {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const fire = () => window.dispatchEvent(new Event('themechange'));
    if (mq.addEventListener) mq.addEventListener('change', fire); else if (mq.addListener) mq.addListener(fire);
  }
  $('#navbtn').addEventListener('click', () => setNavOpen(!document.body.classList.contains('navopen')));
  $('#scrim').addEventListener('click', () => setNavOpen(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setNavOpen(false); });
  const brand = $('#brand');
  brand.addEventListener('click', () => { location.hash = '#home'; });
  brand.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); location.hash = '#home'; } });
  buildNav();
  buildHome();
  window.addEventListener('hashchange', route);
  route();
  Store.init().catch(() => { Store.mode = lsOK() ? 'local' : 'none'; }).then(() => {
    Store._resolve();
    for (const id in C.MODS) if (C.MODS[id].ready) C.prog.get(id).then((p) => navProgress(id, p));
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else setTimeout(boot, 0);
})();
