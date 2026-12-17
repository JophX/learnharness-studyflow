async (page) => page.evaluate(() => {
  const EMPTY = ['No folders yet', 'No sessions yet', 'Nothing planned in StudyFlow today', 'No concepts yet', 'Nothing in your library mentions', 'No files yet', 'StudyFlow has no open work for this course', 'This page is not here', 'In StudyFlow: nothing about dates or parts yet'];
  const INTERNAL = { chatId: /\bchat_[a-z0-9]{6,}/i, taskId: /\bTASK_[a-z0-9]{6,}/, gcal: /@google\.com/, uuid: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i,
    iso: /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, junk: /\[object Object\]|\bundefined\b|\bNaN\b|Invalid Date/, json: /\{\s*"[\w-]+"\s*:/,
    tool: /\b(send_to_user|start_studying|studyflow_actions|studyflow_undo|app_link|calendar_range|course_info|concept_state|change_setting|folder_file|toolCall)\b/,
    tokens: /\b\d+(\.\d+)?k tok/, decDays: /\b\d+\.\d+ days?\b/, ampm: /\b\d{1,2}:\d{2}\s?(AM|PM)\b/,
    model: /claude-(opus|sonnet|haiku)|\b(haiku|opus|sonnet)\b/i, path: /[A-Z]:\\[\w\\. -]+|\bsrc\/[\w/.-]+|\.md\b/, storageKey: /\blh:[a-z-]+/, pageRef: /\b(page|slide)\s\d+\b/i };
  const ALLOW = { model: '[data-testid=settings-dialog]', pageRef: '[data-testid=doc-reader], [data-testid=library-search]' }; // add model pickers here once known
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; };
  const tid = (el) => el?.closest('[data-testid]')?.getAttribute('data-testid') ?? '';
  const text = document.body.innerText;
  const internals = {};
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const el = n.parentElement, t = n.textContent ?? '';
    if (!t.trim() || !vis(el) || el.closest('script,style,noscript')) continue;
    for (const [k, re] of Object.entries(INTERNAL)) {
      if (!re.test(t) || (ALLOW[k] && el.closest(ALLOW[k]))) continue;
      const list = (internals[k] ??= []); if (list.length < 3) list.push({ tid: tid(el), text: t.trim().slice(0, 80) });
    }
  }
  // What a learner can see: ancestors' opacity (hover-only controls sit at 0) and scroll clipping count (a message scrolled under the header is not covered, it is out of view). Same rule as ui-guards g06hit.
  const effOpacity = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
  const clipped = (el, r) => { for (let e = el.parentElement; e; e = e.parentElement) { const st = getComputedStyle(e); if (/(hidden|auto|scroll|clip)/.test(st.overflowX + st.overflowY)) { const b = e.getBoundingClientRect(); if (r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom) return true; } } return false; };
  const covered = [];
  for (const el of document.querySelectorAll('button, a[href], input, textarea, select, [role=button], [role=tab], [role=menuitem]')) {
    if (!vis(el) || covered.length >= 10) continue;
    const r = el.getBoundingClientRect();
    if (effOpacity(el) < 0.05 || clipped(el, r)) continue; const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
    const hit = document.elementFromPoint(x, y);
    if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) covered.push({ tid: tid(el) || el.textContent.trim().slice(0, 30), by: tid(hit) || hit.tagName });
  }
  const aside = document.querySelector('aside, [data-testid=sidebar]')?.getBoundingClientRect();
  const main = document.querySelector('main')?.getBoundingClientRect();
  return {
    url: location.pathname + location.search, vw: innerWidth, vh: innerHeight,
    alerts: [...document.querySelectorAll('[role=alert],[role=status],[aria-live]')].filter(vis).map((e) => e.innerText.trim()).filter(Boolean).slice(0, 5),
    wentWrong: /Something went wrong/.test(text),
    loading: [...document.querySelectorAll('[aria-busy=true], .animate-pulse, [data-testid$=-loading]')].filter(vis).length,
    empty: EMPTY.filter((s) => text.includes(s)), internals, covered,
    hscroll: document.documentElement.scrollWidth > innerWidth + 1,
    sidebarW: aside ? Math.round(aside.width) : null,
    main: main ? { left: Math.round(main.left), right: Math.round(main.right), height: Math.round(main.height) } : null,
    blankRight: main ? Math.round(innerWidth - main.right) : null,
  };
})
