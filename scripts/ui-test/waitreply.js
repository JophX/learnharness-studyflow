async (page) => {
  const t0 = Date.now();
  const main = () => page.evaluate(() => (document.querySelector('main')?.innerText ?? '').length);
  const start = await main(); let busySeen = false;
  while (Date.now() - t0 < 180000) {
    const s = await page.evaluate(() => { const t = document.querySelector('main')?.innerText ?? ''; return {
      busy: !!document.querySelector('button[aria-label=Stop]'),
      failure: /Something went wrong/.test(t) || !!document.querySelector('[data-testid=retry-failed-turn]'),
      question: !!document.querySelector('[data-testid=question-dock]'), len: t.length }; });
    const ms = Date.now() - t0; if (s.busy) busySeen = true;
    if (s.failure) return { state: 'failure', ms };
    if (busySeen && !s.busy) return { state: s.len > start + 20 ? (s.question ? 'question' : 'reply') : 'silent', ms, grew: s.len - start };
    if (!busySeen && ms > 15000) return { state: 'never-started', ms };
    await page.waitForTimeout(500);
  }
  return { state: 'timeout', ms: Date.now() - t0 };
}
