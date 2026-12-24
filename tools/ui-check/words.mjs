// 낱말 중간 줄바꿈 찾기: 모든 메뉴에서 띄어쓰기 없는 한 낱말이 두 줄로 갈린 곳을 모은다 (예: "수수 / 료").
export async function checkWords(browser, base, { widths = [1366, 390] } = {}) {
  const found = new Map();
  for (const width of widths) for (const [role, id] of [['guest', ''], ['user', 'u1'], ['partner', 'p1'], ['admin', 'a1']]) {
    const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile: width < 500 });
    const page = await context.newPage();
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    let list = ['', 'login', 'signup', 'terms'];
    if (id) {
      await page.evaluate(async id => { await fetch('./api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1' }, body: JSON.stringify({ op: 'loginAs', payload: { id } }) }); }, id);
      await page.reload({ waitUntil: 'networkidle' });
      list = (await page.evaluate(async role => (await import('./views/dashboard.js')).pages(role).map(([id]) => id), role)).map(m => `app/${role}/${m}`);
    }
    for (const hash of list) {
      await page.evaluate(h => { location.hash = h; }, hash); await page.waitForTimeout(350);
      const hits = await page.evaluate(() => {
        const out = [];
        const walker = document.createTreeWalker(document.getElementById('app'), NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const el = node.parentElement;
          if (!el || !el.offsetParent || el.closest('code, .code-box, pre, input, textarea, script, style, .sr-only, [hidden]')) continue;
          const text = node.textContent;
          if (text.trim().length < 2) continue;
          const re = /\S+/g; let m;
          while ((m = re.exec(text))) {
            const word = m[0];
            if (word.length < 2 || word.length > 14 || /[·\/()=~\-]/.test(word)) continue; // 가운뎃점·괄호 등에서 끊기는 것은 자연스러운 줄바꿈
            range.setStart(node, m.index); range.setEnd(node, m.index + word.length);
            const rects = [...range.getClientRects()].filter(r => r.width > 0);
            if (rects.length > 1 && Math.abs(rects[0].top - rects[rects.length - 1].top) > 4) { out.push({ word, ctx: text.trim().slice(0, 40), where: (el.closest('[class]')?.className || el.tagName).toString().slice(0, 50) + ' < ' + (el.parentElement?.closest('[class]')?.className ?? '').toString().slice(0, 40) }); if (out.length > 40) return out; }
          }
        }
        return out;
      });
      for (const hit of hits) { const key = hit.where + ' :: ' + hit.ctx; if (!found.has(key)) found.set(key, { ...hit, pages: new Set() }); found.get(key).pages.add(`${width} ${hash || 'home'}`); }
    }
    await context.close();
  }
  return { summary: `낱말 중간 줄바꿈: ${found.size}곳`, failed: found.size, lines: [...found.values()].map(hit => `"${hit.word}" ← "${hit.ctx}" [${hit.where}] ${[...hit.pages].slice(0, 3).join(' | ')}`) };
}
