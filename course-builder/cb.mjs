#!/usr/bin/env node
/* Course builder proof. Turns a brief into a planned course and verified lessons, using the Claude CLI.
     node cb.mjs plan <courseDir>
     node cb.mjs lesson <courseDir> <lessonId> [--model sonnet] [--critic opus]
     node cb.mjs check <courseDir> <lessonId>
     node cb.mjs assemble <courseDir>
   A course folder holds brief.md and any material; course.json, lessons/ and dist/ are written there. */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const LESSON_FILES = ['module.js', 'widgets.js', 'header.py', 'stubs.py', 'solution.py', 'harness.py', 'README.txt', 'verify.py'];
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

/* ---------- Claude CLI worker: no tools, fresh temp folder, no project instructions ---------- */
function worker(courseDir, role, model, prompt) {
  return new Promise((resolve, reject) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-'));
    const env = { ...process.env, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' };
    delete env.CLAUDECODE; delete env.ANTHROPIC_API_KEY;
    const t0 = Date.now();
    log(role, 'starting on', model, '(' + Math.round(prompt.length / 1000) + ' KB prompt)');
    const child = spawn('claude', ['-p', '--model', model, '--tools', '', '--no-session-persistence', '--output-format', 'json'],
      { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    const tick = setInterval(() => log(role, 'still working,', Math.round((Date.now() - t0) / 1000), 's'), 60000);
    child.on('close', (code) => {
      clearInterval(tick);
      fs.rmSync(cwd, { recursive: true, force: true });
      let r;
      try { r = JSON.parse(out); } catch { return reject(new Error('CLI exit ' + code + ': ' + (err || out).slice(0, 500))); }
      if (r.is_error || code) return reject(new Error('CLI error: ' + String(r.result || err).slice(0, 500)));
      const u = r.usage || {};
      const rec = { role, model, secs: Math.round((Date.now() - t0) / 1000), input: u.input_tokens, cache_write: u.cache_creation_input_tokens,
        cache_read: u.cache_read_input_tokens, output: u.output_tokens, api_equiv_usd: r.total_cost_usd, stop: r.stop_reason, at: new Date().toISOString() };
      fs.appendFileSync(path.join(courseDir, 'runs.jsonl'), JSON.stringify(rec) + '\n');
      log(role, 'done:', rec.secs + ' s,', rec.output, 'output tokens, stop', rec.stop);
      resolve(r.result);
    });
    child.stdin.end(prompt);
  });
}

function parseFiles(text, allowed) {
  const out = {}, parts = text.split(/^=== FILE: (.+?) ===[ \t]*\r?$/m);
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const name = parts[i].trim();
    if (!allowed.includes(name)) throw new Error('Worker wrote an unexpected file: ' + name);
    out[name] = parts[i + 1].replace(/^\r?\n/, '').replace(/\s+$/, '') + '\n';
  }
  return out;
}

const material = (dir) => fs.readdirSync(dir).filter((f) => /\.(md|txt|py|js|html)$/.test(f) && f !== 'brief.md')
  .map((f) => '--- ' + f + ' ---\n' + read(path.join(dir, f))).join('\n\n');
const examples = () => fs.readdirSync(path.join(ROOT, 'examples'))
  .map((f) => '--- example: ' + f + ' ---\n' + read(path.join(ROOT, 'examples', f))).join('\n\n');
const lessonsOf = (course) => course.parts.flatMap((p) => p.lessons);

/* ---------- plan ---------- */
async function plan(dir) {
  const prompt = read(path.join(ROOT, 'prompts/planner.md')) + '\n\n# Brief\n' + read(path.join(dir, 'brief.md')) + '\n\n# Material\n' + material(dir);
  const files = parseFiles(await worker(dir, 'planner', 'opus', prompt), ['course.json']);
  const course = JSON.parse(files['course.json'].replace(/^```(json)?\s*|\s*```\s*$/g, ''));
  write(path.join(dir, 'course.json'), JSON.stringify(course, null, 2) + '\n');
  for (const l of lessonsOf(course)) log(l.id, l.title, '(' + l.est_hours + ' h)');
}

/* ---------- assemble the course into dist/, on the same engine as the hand-built course ---------- */
const join = (...xs) => xs.map((s) => String(s || '').replace(/^\n+/, '').replace(/\s+$/, '')).filter(Boolean).join('\n\n\n') + '\n';
function rawField(key, text, name) {
  const bad = [...text].filter((c) => c.charCodeAt(0) > 126 || (c.charCodeAt(0) < 32 && c !== '\n' && c !== '\r') || c === '`');
  if (bad.length || text.includes('${')) throw new Error(name + ' cannot go in a String.raw template: ' + JSON.stringify(bad.slice(0, 5)));
  return key + ': String.raw`\n' + text.replace(/\r/g, '') + '`,\n';
}
function assemble(dir) {
  const course = JSON.parse(read(path.join(dir, 'course.json')));
  const dist = path.join(dir, 'dist'), slug = path.basename(path.resolve(dir));
  fs.mkdirSync(dist, { recursive: true });
  const scripts = [], mods = {};
  let n = 0;
  for (const l of lessonsOf(course)) {
    const ld = path.join(dir, 'lessons', l.id), built = LESSON_FILES.every((f) => fs.existsSync(path.join(ld, f)));
    mods[l.id] = { n: ++n, ready: built, title: l.title, sub: l.sub, plan: l.concepts, base: l.project_link || '' };
    if (!built) continue;
    fs.copyFileSync(path.join(ld, 'module.js'), path.join(dist, l.id + '.js'));
    fs.copyFileSync(path.join(ld, 'widgets.js'), path.join(dist, l.id + 'w.js'));
    write(path.join(dist, l.id + 'lab.js'), "Course.module({ id: '" + l.id + "', lab: {\nfile: '" + l.lab.file + "',\n"
      + ['header', 'stubs', 'solution', 'harness'].map((k) => rawField(k, read(path.join(ld, k + '.py')), k)).join('') + rawField('readme', read(path.join(ld, 'README.txt')), 'README') + '} });\n');
    scripts.push(l.id + '.js', l.id + 'w.js', l.id + 'lab.js');
  }
  write(path.join(dist, 'course-data.js'), 'const C = window.Course;\nC.PARTS = ' + JSON.stringify(course.parts.map((p) => ({ id: p.id, name: p.name, mods: p.lessons.map((l) => l.id) })))
    + ';\nC.MODS = ' + JSON.stringify(mods) + ';\nC.TIMELINE = [];\n'
    + "C.SECS = [['why', 'Why this'], ['intel', 'Lesson'], ['sandbox', 'Try it'], ['drill', 'Paper drill'], ['lab', 'Code lab'], ['base', 'Your project'], ['debrief', 'Check yourself'], ['archives', 'Going further']];\n");
  write(path.join(dist, 'core.js'), read(path.join(ROOT, 'engine/core.js')).replace("const LS = 'wra:';", "const LS = 'lc:" + slug + ":';"));
  for (const f of ['charts.js', 'ui.js']) fs.copyFileSync(path.join(ROOT, 'engine', f), path.join(dist, f));
  const hours = lessonsOf(course).reduce((a, l) => a + (l.est_hours || 0), 0);
  const days = course.hours_per_day ? Math.ceil(hours / course.hours_per_day) : 0;
  const esc = (x) => String(x).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const home = '<div id="home" class="view page"><header class="mhead"><div class="kicker">Your course</div><h1>' + esc(course.title) + '</h1><p class="lede">' + esc(course.subtitle) + '</p></header>'
    + '<div class="prose"><p><b>Where you start.</b> ' + esc(course.learner) + '</p><p><b>Where you finish.</b> ' + esc(course.goal) + '</p><p><b>Time.</b> The plan estimates ' + hours + ' hours, about ' + days + ' days at ' + course.hours_per_day + ' hours a day.</p></div>'
    + '<section class="sec" style="border-bottom:0"><div id="roadmap"></div></section><div id="tlfilters" hidden></div><ol id="timeline" hidden></ol></div>\n    ';
  let html = read(path.join(ROOT, 'engine/shell-source.html'));
  html = html.replace(/<div id="home" class="view page">[\s\S]*?(?=<div id="mod")/, home)
    .replace(/<script src="[^"]*"><\/script>\s*/g, '')
    .replace(/WarRoom Academy/g, esc(course.title)).replace(/Game AI from minimax to LLMs/g, esc(course.subtitle)).replace(/<div class="logo">WR<\/div>/, '<div class="logo">LC</div>');
  const tags = ['core.js', 'charts.js', 'ui.js', 'course-data.js', ...scripts].map((s) => '<script src="' + s + '"></script>').join('\n');
  html = html.replace('</body>', tags + '\n</body>');
  if (!html.includes('core.js')) html += tags;
  write(path.join(dist, 'index.html'), html);
  return { dist, course };
}

/* ---------- checker ---------- */
function runPy(file, args, cwd) {
  const r = spawnSync('python', ['-I', file, ...args], { cwd, encoding: 'utf8', timeout: 120000, env: { ...process.env, PYTHONIOENCODING: 'utf-8', OPENBLAS_NUM_THREADS: '2', OMP_NUM_THREADS: '2' } });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), timedOut: !!(r.error && r.error.code === 'ETIMEDOUT') };
}
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));

function checkFiles(ld, id, fails) {
  const missing = LESSON_FILES.filter((f) => !fs.existsSync(path.join(ld, f)));
  if (missing.length) { fails.push('Missing files: ' + missing.join(', ')); return false; }
  const Course = { module: () => {} };
  for (const f of ['module.js', 'widgets.js']) {
    try { new Function('Course', read(path.join(ld, f)))(Course); } catch (e) { fails.push(f + ' does not parse: ' + e.message); return false; }
  }
  const defs = {}; Course.module = (p) => Object.assign(defs, p);
  new Function('Course', read(path.join(ld, 'module.js')))(Course);
  if (defs.id !== id) fails.push('module.js has id ' + defs.id + ', expected ' + id);
  if (!defs.quiz || defs.quiz.length < 6) fails.push('Fewer than 6 quiz questions');
  for (const [i, q] of (defs.quiz || []).entries()) if (!(q.a >= 0 && q.a < q.opts.length && q.why)) fails.push('Quiz question ' + (i + 1) + ' is malformed');
  return true;
}
function checkClaims(ld, fails, info) {
  const m = read(path.join(ld, 'module.js')), v = runPy('verify.py', [], ld);
  let claims;
  try { claims = JSON.parse(v.out.slice(v.out.indexOf('['), v.out.lastIndexOf(']') + 1)); } catch { fails.push('verify.py did not print JSON: ' + v.out.slice(-600)); return; }
  const num = (s) => parseFloat(String(s).replace(/,/g, '').replace(/[%−]/g, (c) => (c === '−' ? '-' : '')));
  const shownNums = new Set();
  for (const c of claims) {
    const x = num(c.shown), dec = (String(c.shown).replace(/,/g, '').split('.')[1] || '').replace(/\D/g, '').length;
    shownNums.add(x);
    if (!(Math.abs(c.value - x) <= 0.505 * 10 ** -dec)) fails.push('Number wrong: claim ' + c.id + ' shows ' + c.shown + ' but computes to ' + c.value);
    if (!m.includes(String(c.shown))) fails.push('Claim ' + c.id + ': "' + c.shown + '" does not appear in module.js');
  }
  const rows = [...m.matchAll(/<div class="ansrow"([^>]*)>/g)].map((r) => r[1]);
  let numeric = 0;
  for (const r of rows) {
    const chk = (r.match(/data-check="([^"]*)"/) || [])[1];
    if (/data-tol/.test(r)) { numeric++; if (!shownNums.has(num(chk))) fails.push('Drill answer ' + chk + ' is not verified by verify.py'); }
  }
  info.claims = claims.length; info.numericDrills = numeric;
}
function checkLab(ld, course, id, fails, info) {
  const l = lessonsOf(course).find((x) => x.id === id), out = path.join(ld, 'out');
  fs.mkdirSync(out, { recursive: true });
  const rd = (f) => read(path.join(ld, f));
  const stu = l.lab.file, sol = l.lab.file.replace(/\.py$/, '_solution.py');
  write(path.join(out, stu), join(rd('header.py'), rd('stubs.py'), rd('harness.py')));
  write(path.join(out, sol), join(rd('header.py'), rd('solution.py'), rd('harness.py')));
  const a = runPy(sol, ['check'], out), b = runPy(stu, ['check'], out);
  const lines = (s, w) => s.split('\n').filter((x) => x.trimStart().startsWith(w)).length;
  info.solution = { pass: lines(a.out, 'PASS'), fail: lines(a.out, 'FAIL|ERROR'), todo: lines(a.out, 'TODO') };
  info.student = { pass: lines(b.out, 'PASS'), fail: lines(b.out, 'FAIL|ERROR'), todo: lines(b.out, 'TODO') };
  info.solutionCheckOutput = a.out.slice(-2500);
  if (!info.solution.pass || info.solution.fail || info.solution.todo) fails.push('Solution does not pass its own check:\n' + a.out.slice(-1500));
  if (/Traceback/.test(b.out)) fails.push('The student file crashes on the stubs:\n' + b.out.slice(-1000));
  if (info.student.pass) fails.push('Tests pass with empty stubs (' + info.student.pass + ')');
  if (!info.student.todo) fails.push('The student file reports no TODO lines:\n' + b.out.slice(-800));
  const cmds = [...new Set([...rd('harness.py').matchAll(/add_parser\(\s*["']([a-z_0-9]+)["']/g)].map((m) => m[1]))].filter((c) => c !== 'check');
  info.experiments = {};
  for (const c of cmds) {
    const e = runPy(sol, [c], out);
    info.experiments[c] = e.out.slice(-3000);
    if (e.code || e.timedOut || /Traceback/.test(e.out)) fails.push('Experiment "' + c + '" failed:\n' + e.out.slice(-800));
  }
}
async function checkBrowser(dist, id, fails, info) {
  const puppeteer = (await import('puppeteer-core')).default;
  const b = await puppeteer.launch({ executablePath: CHROME, headless: true });
  try {
    for (const [W, H, label] of [[1200, 900, 'desktop'], [375, 812, 'phone']]) {
      const p = await b.newPage();
      await p.setViewport({ width: W, height: H });
      const errs = [];
      p.on('pageerror', (e) => errs.push(String(e.message)));
      p.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errs.push(m.text()); });
      p.on('requestfailed', (r) => errs.push('request failed: ' + r.url()));
      await p.goto(pathToFileURL(path.join(dist, 'index.html')).href + '#' + id, { waitUntil: 'load' });
      await new Promise((r) => setTimeout(r, 2500));
      const r = await p.evaluate(async (mod) => {
        const out = { noWidget: [], widgetErr: [], dead: [], drillsWrong: [] };
        document.querySelectorAll('details').forEach((d) => { d.open = true; });
        const def = Course.DEFS[mod];
        const ws = [...document.querySelectorAll('[data-w]')];
        out.widgets = ws.length;
        for (const el of ws) {
          if (!def.widgets[el.dataset.w]) { out.noWidget.push(el.dataset.w); continue; }
          if (!el.dataset.ready) { el.dataset.ready = '1'; try { def.widgets[el.dataset.w](el, { id: mod, tok: 0 }); } catch (e) { out.widgetErr.push(el.dataset.w + ': ' + e.message); } }
        }
        await new Promise((r) => setTimeout(r, 800));
        const snap = (el) => el.innerText + [...el.querySelectorAll('canvas')].map((c) => c.toDataURL().length + c.toDataURL().slice(-200)).join('') + [...el.querySelectorAll('svg')].map((v) => v.outerHTML).join('');
        for (const el of ws) {
          const sl = [...el.querySelectorAll('input[type=range]')];
          for (const inp of sl) {
            const before = snap(el);
            inp.value = inp.value === inp.max ? inp.min : inp.max;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            await new Promise((r) => setTimeout(r, 120));
            if (snap(el) === before) out.dead.push(el.dataset.w + ' / ' + inp.getAttribute('aria-label'));
          }
        }
        const drills = [...document.querySelectorAll('.drill')];
        out.drills = drills.length;
        for (const d of drills) {
          const row = d.querySelector('.ansrow'); if (!row) continue;
          const inp = row.querySelector('input'), go = row.querySelector('button');
          if (!inp || !go) { out.drillsWrong.push(d.dataset.id + ': no input'); continue; }
          inp.value = row.dataset.check.split('|')[0]; go.click();
          if (!d.classList.contains('solved')) out.drillsWrong.push(d.dataset.id + ': own answer rejected');
        }
        out.quiz = document.querySelectorAll('.quiz .qq').length;
        await new Promise((r) => setTimeout(r, 1000));
        out.formulas = document.querySelectorAll('.tex,.texd').length;
        out.untypeset = [...document.querySelectorAll('.tex,.texd')].filter((e) => !e.querySelector('math')).map((e) => e.textContent.slice(0, 60));
        out.mathErrors = [...document.querySelectorAll('.katex-error, merror, math [mathcolor="#cc0000"]')].map((e) => e.textContent.slice(0, 80));
        const vw = document.documentElement.clientWidth;
        const clipped = (el) => { for (let q = el.parentElement; q && q !== document.body; q = q.parentElement) if (getComputedStyle(q).overflowX !== 'visible') return true; return false; };
        out.overflow = document.documentElement.scrollWidth > vw
          ? [...new Set([...document.querySelectorAll('#mod *')].filter((e) => e.getBoundingClientRect().right > vw + 1 && !clipped(e)).map((e) => (e.closest('.tex,.texd,code,table,.widget') || e)).map((e) => (e.textContent || '').slice(0, 70)))].slice(0, 10) : [];
        out.words = document.querySelector('#mod').innerText.split(/\s+/).length;
        return out;
      }, id);
      const tag = label + ': ';
      if (r.noWidget.length) fails.push(tag + 'widget not defined: ' + r.noWidget.join(', '));
      if (r.widgetErr.length) fails.push(tag + 'widget crashed: ' + r.widgetErr.join('; '));
      if (r.dead.length) fails.push(tag + 'slider changes nothing: ' + r.dead.join('; '));
      if (r.drillsWrong.length) fails.push(tag + r.drillsWrong.join('; '));
      if (r.untypeset.length) fails.push(tag + 'maths not rendered: ' + r.untypeset.slice(0, 5).join(' | '));
      if (r.mathErrors.length) fails.push(tag + 'maths errors: ' + r.mathErrors.slice(0, 5).join(' | '));
      if (r.overflow.length) fails.push(tag + 'wider than the screen: ' + r.overflow.join(' | '));
      if (errs.length) fails.push(tag + 'browser errors: ' + [...new Set(errs)].slice(0, 6).join(' | '));
      if (label === 'desktop') {
        Object.assign(info, { widgets: r.widgets, drills: r.drills, quiz: r.quiz, formulas: r.formulas, words: r.words });
        if (r.widgets < 1) fails.push('No widgets on the page');
        if (r.drills < 8) fails.push('Fewer than 8 drills');
        if (!r.quiz) fails.push('Quiz did not render');
      }
      await p.close();
    }
  } finally { await b.close(); }
}
async function check(dir, id) {
  const fails = [], info = {}, ld = path.join(dir, 'lessons', id);
  const course = JSON.parse(read(path.join(dir, 'course.json')));
  if (checkFiles(ld, id, fails)) {
    checkClaims(ld, fails, info);
    checkLab(ld, course, id, fails, info);
    try { const { dist } = assemble(dir); await checkBrowser(dist, id, fails, info); } catch (e) { fails.push('Assembly or browser check failed: ' + e.message); }
  }
  write(path.join(ld, 'check.json'), JSON.stringify({ at: new Date().toISOString(), ok: !fails.length, fails, info }, null, 2) + '\n');
  log(id, fails.length ? 'CHECK FAILED, ' + fails.length + ' problem(s)' : 'CHECK PASSED', JSON.stringify({ ...info, solutionCheckOutput: undefined, experiments: Object.keys(info.experiments || {}) }));
  for (const f of fails) log('  -', f.slice(0, 300).replace(/\n/g, ' '));
  return { fails, info };
}

/* ---------- lesson: write, check, repair, critique ---------- */
const lessonText = (ld) => LESSON_FILES.map((f) => '=== FILE: ' + f + ' ===\n' + read(path.join(ld, f))).join('\n');
function saveFiles(ld, files) { for (const f in files) write(path.join(ld, f), files[f]); log('saved', Object.keys(files).join(', ')); }
async function repair(dir, ld, id, model, role, problems) {
  const prompt = read(path.join(ROOT, 'prompts/lesson.md')) + '\n\n# Current lesson files\n' + lessonText(ld) + '\n\n# Problems to fix\n' + problems
    + '\n\nFix every problem at its root. Output only the files you change, each one complete, in the same format. Lesson id: ' + id + '.';
  saveFiles(ld, parseFiles(await worker(dir, role, model, prompt), LESSON_FILES));
}
async function lesson(dir, id, model, criticModel) {
  const course = JSON.parse(read(path.join(dir, 'course.json'))), l = lessonsOf(course).find((x) => x.id === id), ld = path.join(dir, 'lessons', id);
  if (!l) throw new Error('No lesson ' + id);
  if (!LESSON_FILES.every((f) => fs.existsSync(path.join(ld, f)))) {
    const before = lessonsOf(course).filter((x) => l.requires.includes(x.id)).map((x) => x.id + ' ' + x.title + ': ' + x.concepts.join('; ')).join('\n');
    const prompt = read(path.join(ROOT, 'prompts/lesson.md')) + '\n\n# Examples\n' + examples() + '\n\n# Course\n' + course.title + '. Learner: ' + course.learner + '\nGoal: ' + course.goal
      + '\n\n# Already taught\n' + (before || 'Nothing in this course yet.') + '\n\n# This lesson\n' + JSON.stringify(l, null, 2) + '\n\n# Brief\n' + read(path.join(dir, 'brief.md')) + '\n\n# Material\n' + material(dir)
      + '\n\nWrite all the files now. Lesson id: ' + id + '.';
    saveFiles(ld, parseFiles(await worker(dir, 'writer ' + id, model, prompt), LESSON_FILES));
  }
  let r = await check(dir, id);
  for (let i = 1; r.fails.length && i <= 3; i++) {
    await repair(dir, ld, id, model, 'repair ' + id + '.' + i, r.fails.join('\n\n'));
    r = await check(dir, id);
  }
  if (r.fails.length) { log('Stopping: the checker still fails after 3 repairs.'); return; }
  const critic = 'You are a strict reviewer with deep knowledge of this subject. The lesson below passed automatic checks. Find what those cannot: wrong or misleading statements, claims about what an experiment or widget shows that its real output contradicts, advice that does not work, invented facts or citations, gaps in the derivation, and teaching that would confuse this learner. Ignore style preferences.\n\n'
    + 'Output one JSON object only: {"verdict":"pass" or "fix","issues":[{"severity":"high" or "low","where":"...","problem":"...","fix":"..."}]}. Use "high" for anything false or misleading, or anything that breaks learning.\n\n# Learner\n' + course.learner + '\n\n# Lesson plan\n' + JSON.stringify(l) + '\n\n# Project material\n' + material(dir)
    + '\n\n# Lesson files\n' + lessonText(ld) + '\n\n# Real output of the solution\n' + r.info.solutionCheckOutput + '\n\n# Real output of the experiments\n' + JSON.stringify(r.info.experiments, null, 1);
  for (let i = 1; i <= 2; i++) {
    const text = await worker(dir, 'critic ' + id + '.' + i, criticModel, critic.replace(/# Lesson files[\s\S]*$/, () => '# Lesson files\n' + lessonText(ld) + '\n\n# Real output of the solution\n' + r.info.solutionCheckOutput + '\n\n# Real output of the experiments\n' + JSON.stringify(r.info.experiments, null, 1)));
    const rev = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    write(path.join(ld, 'critic' + i + '.json'), JSON.stringify(rev, null, 2) + '\n');
    const high = rev.issues.filter((x) => x.severity === 'high');
    log('critic round', i + ':', rev.issues.length, 'issues,', high.length, 'high');
    if (!high.length) break;
    await repair(dir, ld, id, model, 'fix ' + id + '.' + i, rev.issues.map((x) => '[' + x.severity + '] ' + x.where + ': ' + x.problem + ' Fix: ' + x.fix).join('\n'));
    r = await check(dir, id);
    for (let j = 1; r.fails.length && j <= 2; j++) { await repair(dir, ld, id, model, 'repair ' + id + '.c' + j, r.fails.join('\n\n')); r = await check(dir, id); }
    if (r.fails.length) { log('Stopping: the checker fails after the critic fixes.'); return; }
  }
  log(id, 'finished. Open', path.join(dir, 'dist', 'index.html'));
}

/* ---------- command line ---------- */
const [cmd, dirArg, id] = process.argv.slice(2);
const opt = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
try {
  if (!dirArg) throw new Error('Usage: node cb.mjs plan|lesson|check|assemble <courseDir> [lessonId]');
  const dir = path.resolve(dirArg);
  if (cmd === 'plan') await plan(dir);
  else if (cmd === 'lesson') await lesson(dir, id, opt('model', 'sonnet'), opt('critic', 'opus'));
  else if (cmd === 'check') { const r = await check(dir, id); process.exitCode = r.fails.length ? 1 : 0; }
  else if (cmd === 'assemble') log(assemble(dir).dist);
  else throw new Error('Unknown command ' + cmd);
} catch (e) { console.error('ERROR:', e.message); process.exitCode = 1; }
