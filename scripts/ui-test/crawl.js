// Clicks every safe control on the current page (docs/UI_TEST_PLAN.md section 3). Run via browser_run_code_unsafe.
async (page) => {
	const SKIP = /delete|remove|discard|drop|finish|save|send|stop|submit|start|study|teach|ask|explain|check what|continue|\bgo\b|next|practice|recall|walk me|plan the|set up|retry|undo|replace|log ?out|dictat|listen|read aloud|enter the/i;
	const SEL = 'button, a[href], [role=button], [role=tab], [role=menuitem], [role=switch], summary';
	const mark = (sel) => page.evaluate((s) => {
		const vis = (el) => { const r = el.getBoundingClientRect(); const c = getComputedStyle(el); return r.width > 0 && r.height > 0 && c.visibility !== 'hidden' && c.display !== 'none'; };
		const out = [];
		document.querySelectorAll(s).forEach((el, i) => {
			el.removeAttribute('data-crawl-i');
			if (!vis(el) || el.closest('[data-testid=composer]') || el.closest('form')?.querySelector('textarea')) return;
			el.setAttribute('data-crawl-i', String(i));
			const label = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
			out.push({ i, tid: el.closest('[data-testid]')?.getAttribute('data-testid') ?? '', label, disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true', title: el.getAttribute('title') || '', near: (el.parentElement?.textContent ?? '').slice(0, 120) });
		});
		return out;
	}, sel);
	const list = await mark(SEL);
	const disabledShown = list.filter((c) => c.disabled && (/coming soon/i.test(c.label + c.title + c.near) || !(c.title || /because|needs|until|first/i.test(c.near)))).map((c) => ({ tid: c.tid, label: c.label }));
	const cands = list.filter((c) => !c.disabled && !SKIP.test(c.label)).slice(0, 60);
	const url0 = page.url();
	const dead = [];
	let clicked = 0;
	await page.evaluate(() => { window.__crawl = { mut: 0 }; new MutationObserver((m) => { window.__crawl.mut += m.length; }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); }).catch(() => {});
	for (const c of cands) {
		const loc = page.locator(`[data-crawl-i="${c.i}"]`).first();
		if (!(await loc.count().catch(() => 0))) continue;
		const reqs = [];
		const onReq = (r) => reqs.push(r.url());
		page.on('request', onReq);
		const before = page.url();
		await page.evaluate(() => { if (window.__crawl) window.__crawl.mut = 0; }).catch(() => {});
		let ok = true;
		try { await loc.click({ timeout: 2000 }); } catch { ok = false; }
		await page.waitForTimeout(800);
		page.off('request', onReq);
		if (!ok) continue;
		clicked++;
		const now = page.url();
		const eff = now !== before || reqs.length > 0 || (await page.evaluate(() => (window.__crawl?.mut ?? 0) > 0 || !!document.querySelector('[role=dialog], [role=menu]')).catch(() => true));
		if (!eff) dead.push({ tid: c.tid, label: c.label });
		if (now !== before) { await page.goBack({ waitUntil: 'commit' }).catch(() => {}); await page.waitForTimeout(500); }
		await page.keyboard.press('Escape').catch(() => {});
		if (page.url() !== url0) { await page.goto(url0, { waitUntil: 'commit' }).catch(() => {}); await page.waitForTimeout(800); }
		await mark(SEL);
		await page.evaluate(() => { window.__crawl = { mut: 0 }; new MutationObserver((m) => { window.__crawl.mut += m.length; }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); }).catch(() => {});
	}
	return { clicked, dead, disabledShown };
}
