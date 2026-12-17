async (page) => {
  const btn = page.locator('button[aria-label=Listen]').last();
  await btn.hover({ force: true }).catch(() => {});
  const t0 = Date.now();
  const [req] = await Promise.all([page.waitForRequest((r) => r.url().includes('/api/voice/tts'), { timeout: 15000 }), btn.click({ force: true })]);
  const res = await req.response();
  return { body: (req.postData() ?? '').slice(0, 400), status: res?.status() ?? null, msToHeaders: Date.now() - t0 };
}
