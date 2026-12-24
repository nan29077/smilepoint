// 서버 없는 데모(GitHub Pages) 점검: 저장소 파일을 공개 데모 주소로 그대로 내려 주고, 브라우저만으로 전 메뉴와 전환 → 확정 → 구매 흐름을 확인한다.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { root as repo } from './lib.mjs';

const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.png': 'image/png' };
export async function checkStatic(browser) {
  // index.html의 smilepoint-static-demo 주소(공개 데모)로 접속한 것처럼 꾸민다.
  const demoUrl = new URL(/name="smilepoint-static-demo" content="([^",]+)/.exec(readFileSync(join(repo, 'index.html'), 'utf8'))?.[1] ?? 'https://nan29077.github.io/smilepoint/');
  const origin = demoUrl.origin, prefix = demoUrl.pathname;
  const problems = [];
  let screens = 0, missing = new Set();
  const note = (where, kind, detail) => { problems.push(`[${kind}] ${where} :: ${String(detail).slice(0, 300)}`); };
  for (const width of [1366, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 820 }, isMobile: width < 500, hasTouch: width < 500 });
    await context.route(origin + '/**', route => {
      const url = new URL(route.request().url());
      let path = decodeURIComponent(url.pathname);
      if (!path.startsWith(prefix)) return route.fulfill({ status: 404, body: 'nf' });
      path = path.slice(prefix.length) || 'index.html';
      const file = join(repo, path);
      if (path.startsWith('api/') || !existsSync(file) || !statSync(file).isFile()) { if (!path.startsWith('api/')) missing.add(path); return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }); }
      route.fulfill({ status: 200, contentType: types[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) });
    });
    const page = await context.newPage();
    let where = '';
    page.on('pageerror', error => note(where, '스크립트 오류', error.message + ' ' + (error.stack ?? '').split('\n')[1]));
    page.on('console', msg => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) note(where, '콘솔 오류', msg.text()); });
    const audit = async () => {
      screens++;
      await page.waitForTimeout(150);
      const info = await page.evaluate(() => { const d = document.documentElement; const text = document.getElementById('app')?.innerText ?? ''; const junk = /undefined|NaN|\[object Object\]|Invalid Date/.exec(text); return { over: d.scrollWidth - d.clientWidth, junk: junk ? text.slice(Math.max(0, junk.index - 40), junk.index + 30) : '', empty: (document.querySelector('main')?.innerText.trim().length ?? 0) < 5, broken: [...document.images].filter(i => i.complete && !i.naturalWidth && i.getAttribute('src')).map(i => i.getAttribute('src')) }; });
      if (info.over > 1) note(where, '가로 넘침', info.over + 'px');
      if (info.junk) note(where, '이상한 글자', info.junk);
      if (info.empty) note(where, '빈 화면', '');
      if (info.broken.length) note(where, '깨진 이미지', info.broken.join(','));
    };
    const toast = () => page.evaluate(() => { const t = document.getElementById('toast'); return t && !t.hidden ? t.textContent : ''; });
    await page.goto(origin + prefix, { waitUntil: 'networkidle' });
    where = `static@${width} home`; await audit();
    const badge = await page.evaluate(() => document.body.innerText.includes('서버에 연결할 수 없습니다'));
    if (badge) { note(where, '데모 모드 시작 실패', '서버 연결 안내가 표시됨'); continue; }
    for (const hash of ['#login', '#signup', '#terms', '#privacy', '#themes', '#guide', '#support']) { where = `static@${width} ${hash}`; await page.evaluate(h => { location.hash = h; }, hash); await audit(); }
    for (const [role, id] of [['user', 'u1'], ['partner', 'p1'], ['admin', 'a1']]) {
      await page.evaluate(() => { location.hash = 'login'; }); await page.waitForTimeout(200);
      await page.locator(`[data-action="test-login"][data-id="${id}"]`).click();
      await page.waitForFunction(() => location.hash.startsWith('#app/'), null, { timeout: 5000 });
      const ids = await page.evaluate(async role => (await import('./views/dashboard.js')).pages(role).map(([id]) => id), role);
      for (const menu of ids) { where = `static ${role}@${width} ${menu}`; await page.evaluate(h => { location.hash = h; }, `app/${role}/${menu}`); await page.waitForTimeout(120); await audit(); }
      if (role === 'user') {
        // 브라우저만으로 전환(데모) → 확정 → 자동 승인 → 구매
        where = `static user@${width} 흐름`;
        await page.evaluate(() => { location.hash = 'app/user/exchange'; }); await page.waitForTimeout(200);
        await page.locator('main [data-action="simulate"][data-id="cloud"]').first().click();
        await page.locator('#simulate-amount').fill('5000');
        await page.locator('#modal form[data-form=simulate] button[type=submit]').click(); await page.waitForTimeout(400);
        if (!/미확정 포인트로 넘어왔/.test(await toast())) note(where, '전환 신청(데모) 실패', await toast());
        await page.locator('main [data-action="confirm"][data-id="cloud"]').first().click();
        await page.locator('#modal form[data-form=confirm] button[type=submit]').click(); await page.waitForTimeout(400);
        if (!/확정/.test(await toast())) note(where, '확정 실패', await toast());
        await page.waitForTimeout(4200);
        const held = await page.evaluate(async () => { const S = await import('./state.js'); const st = S.load(); return S.balances(st, 'u1').unconfirmed + '/' + (st.confirmations ?? []).filter(c => c.status === 'pending' && c.partner === 'cloud').length; });
        if (!/\/0$/.test(held)) note(where, '자동 승인(모의) 미처리', held);
        await page.evaluate(() => { location.hash = 'app/user/shop'; }); await page.waitForTimeout(200);
        await page.locator('main [data-action="product"][data-id="market"]').first().click();
        await page.locator('#modal form[data-form=purchase] button[type=submit]').click(); await page.waitForTimeout(400);
        if (!/쿠폰 1장을 발급/.test(await toast())) note(where, '쿠폰 구매 실패', await toast());
      }
      await page.locator('.dash-tools [data-action="logout"]').click(); await page.waitForTimeout(250);
    }
    await context.close();
  }
  const unique = [...new Set(problems)];
  return { summary: `서버 없는 데모: 화면 ${screens}개 · 문제 ${unique.length}건${missing.size ? ' · 없는 파일 ' + [...missing].join(', ') : ''}`, failed: unique.length + missing.size, lines: unique };
}
