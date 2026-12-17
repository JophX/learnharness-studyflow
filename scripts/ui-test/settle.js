async (page) => {
  const EMPTY = ['No folders yet', 'No sessions yet', 'Nothing planned in StudyFlow today', 'No concepts yet', 'Nothing in your library mentions', 'No files yet', 'StudyFlow has no open work for this course', 'This page is not here', 'In StudyFlow: nothing about dates or parts yet'];
  const t0 = Date.now(); await page.reload({ waitUntil: 'commit' });
  const seen = []; let last = '', stableSince = Date.now(), settledMs = null;
  while (Date.now() - t0 < 15000) {
    const s = await page.evaluate((E) => { const t = document.body?.innerText ?? ''; return { len: t.length, busy: document.querySelectorAll('[aria-busy=true], .animate-pulse, [data-testid$=-loading]').length, empty: E.filter((e) => t.includes(e)) }; }, EMPTY).catch(() => ({ len: 0, busy: 1, empty: [] }));
    const ms = Date.now() - t0;
    for (const e of s.empty) if (!seen.some((x) => x.text === e)) seen.push({ text: e, atMs: ms });
    const sig = `${s.len}|${s.busy}`;
    if (sig !== last) { last = sig; stableSince = Date.now(); }
    else if (s.busy === 0 && settledMs === null && Date.now() - stableSince >= 1000) settledMs = stableSince - t0;
    if (settledMs !== null && ms > settledMs + 2000) break;
    await page.waitForTimeout(250);
  }
  const emptyFinal = await page.evaluate((E) => E.filter((e) => document.body.innerText.includes(e)), EMPTY);
  return { settledMs, emptySeen: seen, emptyFinal, loadingStuck: settledMs === null };
}
