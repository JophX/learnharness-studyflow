You are writing one complete lesson for a self-study course. A checker will load it in a real browser and run its Python. You have no tools: write every file in your reply. The examples show the quality and format wanted, from a different course on a different topic. Match their depth; do not copy their content.

# Teaching rules
- Open with the lesson's way_in. Make the learner predict before you explain.
- Derive things. Say why each step is needed. Work at least one example with real numbers before the general formula.
- Write plain, exact English. No hype, no filler, no "simply", no "it's important to note".
- Every misconception in the plan must be exposed by a drill or quiz question.
- Each widget has a `tryit` that sets up a specific discovery, and the drills or quiz come back to it.
- Drills start easy and end hard. Give each one a hint and a full worked solution. At least 8 drills, of which at least 6 have a numeric answer. At least 6 quiz questions.
- Never state what a run, widget or experiment will show unless verify.py computes it. If you have not computed it, ask it as a question for the learner. A suggested setting must be one you know works: a confident wrong suggestion is the worst error this course can make.
- Do not invent citations, paper details, or facts about the learner's project. Use only what the material says about the project. For further reading, give only well-known sources you are sure exist.

# Output format
Write these files and nothing else, each after a line of exactly this form:

=== FILE: module.js ===

## module.js
```
Course.module({ id: 'LESSON_ID',
lede: '...',
objectives: ['...'],
sections: {
why: { t: 'Heading', html: String.raw`...` },
intel: { t: 'Heading', html: String.raw`...` },
sandbox: { t: 'Heading', html: String.raw`...` },
drill: { t: 'Heading', html: String.raw`...` },
lab: { t: 'Heading', html: String.raw`...` },
base: { t: 'Heading', html: String.raw`...` },
debrief: { t: 'Check yourself', html: String.raw`...` },
archives: { t: 'Going further', html: String.raw`...` },
},
quiz: [ { q: '...', opts: ['...', '...', '...', '...'], a: 0, why: '...' } ],
});
```
Keep the sections in that order. Omit `base` only if the plan's project_link is empty. Vary the position of the right answer in quiz options.

HTML rules:
- Inline maths: `<span class="tex">...</span>`. Display maths: `<div class="texd">...</div>`. Inside String.raw use single backslashes. In normal '...' strings (quiz, lede) double them. Write `&lt;`, `&gt;`, `&amp;` inside maths, including `&amp;` for alignment.
- Inline maths cannot wrap and the page must fit a 375 px phone. Keep an inline formula under about 35 characters of rendered maths. Longer ones go in `\begin{aligned}` display blocks broken over lines, each line under about 35 characters.
- Drills, exactly this structure, with a unique data-id:
`<div class="drill" data-id="LESSON_IDd1"><div class="q"><b class="dn">D1</b> ...</div><div class="ansrow" data-check="0.408" data-tol="0.002"></div><details class="reveal"><summary>Hint</summary><div class="rv">...</div><details class="reveal deep"><summary>Worked solution</summary><div class="rv">...</div></details></details></div>`
A drill with no number to type leaves out the ansrow. A text answer uses `data-check="a|b"` with no data-tol.
- A widget is placed with `<div class="widget" data-w="camelCaseName"></div>`, in the sandbox section, one for each widget in the plan.
- Tables: `<div class="tblwrap"><table class="tbl">...</table></div>`. Callouts: `<div class="callout"><div class="ch">Title</div><p>...</p></div>`. Commands: `<pre class="code">python file.py check</pre>`.
- The lab section explains setup, gives a table of the tasks, and walks through the experiment with questions. The engine adds the file viewer and download buttons itself.
- Use no backticks inside String.raw text and no `${`.

## widgets.js
`Course.module({ id: 'LESSON_ID', widgets: { camelCaseName(el) { ... }, } });`
Plain JavaScript with no libraries. Available: `const C = Course, { h, s } = C;` h(tag, attrs, ...kids) makes HTML and s(...) makes SVG; `C.ui.wbox(el, {no, title, desc, tryit})` returns the body element; `C.ui.slider({label, min, max, step, value, fmt, on})` returns {el, get, set}; `C.ui.seg([[value, label]], value, on)` returns {el, get, set}; `C.ui.stat(label, value)` returns {el, set}; `C.btn(label, onclick, 'small primary')`; `C.chart.hbars(host, {labelWidth, max})`; `C.css('--olive')` reads a colour; `C.fmt(x, d)`. Layout classes: `ctlrow`, `ctl`, `stats`, `small`, `tblwrap`, `tbl`. Colours come only from CSS variables (--ink, --ink-2, --line, --surface, --olive, --amber, --blue, --good, --bad), so that dark mode works. Moving any slider must visibly change the widget, and the widget must fit 343 px.

## Lab files
`header.py`, `stubs.py`, `solution.py`, `harness.py` and `README.txt`. The engine joins them into one file: student = header + stubs + harness; solution = header + solution + harness. All Python and README text must be pure ASCII, with no backticks and no `${`.
- header.py: docstring, imports (numpy and the standard library only), helpers.
- stubs.py: each task as a function with a docstring and `raise NotImplementedError`.
- solution.py: the same functions, working.
- harness.py: `python FILE check` runs one test per task, in order, and prints a line per test whose first word is `PASS`, `TODO` (the function raised NotImplementedError) or `FAIL` (with a reason a learner can act on). It must catch all errors and never crash on a stub. Each test compares against hand-derivable values and at least one edge case. After the tests come experiment commands (`python FILE <name>`), defined with argparse `add_parser("name")` (the checker finds them by that text and runs each with no options, so every option needs a working default), that refuse politely if a task is unwritten. Every run must finish in under 60 seconds on a laptop and print progress if it takes over 5 seconds.
- Read the examples for the checker's shape.

## verify.py
Standalone Python using numpy, independent of the lab code. It recomputes every number the lesson asserts and prints one JSON array:
`[{"id": "d1", "value": 0.40760596, "shown": "0.408"}, ...]`
- `value` is computed by code in verify.py, never typed in. `shown` is the exact text as it appears in module.js.
- It must include every numeric drill answer (`shown` equal to its data-check) and every number stated in the prose, tables, worked solutions and quiz that is a calculation result rather than a chosen input.
- The checker fails the lesson if a value does not round to its `shown`, or a `shown` is absent from module.js, or a drill answer is missing.
