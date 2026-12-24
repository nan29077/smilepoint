// 전 메뉴 화면 점검: 방문자·회원·웹하드 관리자·최고 관리자로 모든 메뉴를 PC(1366px)·모바일(390px)에서 열어
// 스크립트 오류·실패한 요청(4xx/5xx)·가로 넘침·깨진 이미지·빈 화면·이상한 글자(undefined·NaN 등)를 찾는다.
// click=true면 화면 안의 버튼(상세·수정 창 등, 저장·삭제는 제외)도 눌러 창까지 점검한다.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

let problems, pagesSeen, clicks, shots;
const note = (where, kind, detail) => { problems.push({ where, kind, detail: String(detail).slice(0, 400) }); };
const shoot = async (page, name, fullPage) => { if (shots) await page.screenshot({ path: join(shots, name + '.png'), fullPage }); };

async function menuFor(page, role) {
  return page.evaluate(async role => {
    const mod = await import('./views/dashboard.js');
    return mod.pages(role).map(([id]) => id);
  }, role);
}
async function audit(page, where) {
  pagesSeen++;
  await page.waitForTimeout(250);
  const info = await page.evaluate(() => {
    const doc = document.documentElement;
    const over = doc.scrollWidth - doc.clientWidth;
    const wide = [];
    if (over > 1) for (const el of document.querySelectorAll('#app *, dialog[open] *')) { const r = el.getBoundingClientRect(); if (r.width && r.right > doc.clientWidth + 1 && getComputedStyle(el).position !== 'fixed') { wide.push(el.tagName + '.' + String(el.className).slice(0, 40) + ' right=' + Math.round(r.right)); if (wide.length > 3) break; } }
    const broken = [...document.images].filter(img => img.complete && !img.naturalWidth && img.getAttribute('src')).map(img => img.getAttribute('src'));
    const text = document.getElementById('app')?.innerText ?? '';
    const junk = /undefined|NaN|\[object Object\]|null P|Invalid Date/.exec(text);
    const main = document.querySelector('main');
    // 화면 밖으로 잘린 글자(말줄임 없는 넘침) 확인: 버튼·배지에서 내용이 상자보다 큰 경우
    const clipped = [];
    for (const el of document.querySelectorAll('#app .btn, #app .badge, #app .chip, #app th')) { if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflow !== 'visible' && el.clientWidth > 0) { clipped.push(el.tagName + ':' + el.textContent.trim().slice(0, 20)); if (clipped.length > 3) break; } }
    return { over, wide, broken, junk: junk ? text.slice(Math.max(0, junk.index - 50), junk.index + 40) : '', empty: !main || main.innerText.trim().length < 5, clipped };
  });
  if (info.over > 1) note(where, '가로 넘침', `${info.over}px ${info.wide.join(' | ')}`);
  if (info.broken.length) note(where, '깨진 이미지', info.broken.join(', '));
  if (info.junk) note(where, '이상한 글자', info.junk.replace(/\s+/g, ' '));
  if (info.empty) note(where, '빈 화면', '');
  if (info.clipped.length) note(where, '잘린 글자', info.clipped.join(' | '));
}

async function run(browser, base, role, width, height, clickAll) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: width < 500, hasTouch: width < 500 });
  const page = await context.newPage();
  let where = `${role}@${width}`;
  page.on('pageerror', error => note(where, '스크립트 오류', error.message + ' ' + (error.stack ?? '').split('\n')[1]));
  page.on('console', msg => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) note(where, '콘솔 오류', msg.text()); });
  page.on('requestfailed', req => { if (!req.url().includes('/api/state')) note(where, '요청 실패', req.url() + ' ' + req.failure()?.errorText); });
  page.on('response', res => { if (res.status() >= 400 && !(res.status() === 409) && !res.url().includes('favicon')) note(where, 'HTTP ' + res.status(), res.url().replace(base, '') + ' ' + (res.request().postData() ?? '').slice(0, 120)); });
  page.on('dialog', dialog => dialog.dismiss().catch(() => {}));
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  if (role === 'guest') {
    for (const hash of ['', '#home', '#guide', '#partners', '#faq', '#notice', '#login', '#signup', '#terms', '#privacy', '#legal/terms', '#legal/privacy', '#nope/zzz', '#gallery', '#reset/abc', '#verify/abc', '#social/abc', '#app/user/overview', '#app/admin/members']) {
      where = `guest@${width} ${hash || '/'}`;
      await page.goto(base + '/' + hash, { waitUntil: 'load' });
      await page.evaluate(h => { if (location.hash !== h) location.hash = h; }, hash);
      await audit(page, where);
      if (['', '#login', '#signup'].includes(hash)) await shoot(page, `guest-${width}-${hash.replace(/\W/g, '') || 'home'}`, hash !== '');
    }
    await context.close();
    return;
  }
  const id = { user: 'u1', partner: 'p1', admin: 'a1' }[role];
  const logged = await page.evaluate(async id => (await fetch('./api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1' }, body: JSON.stringify({ op: 'loginAs', payload: { id } }) })).status, id);
  if (logged !== 200) { note(where, '로그인 실패', logged); await context.close(); return; }
  await page.goto(base + `/#app/${role}/overview`, { waitUntil: 'networkidle' });
  const ids = await menuFor(page, role);
  for (const menu of ids) {
    where = `${role}@${width} ${menu}`;
    await page.evaluate(h => { location.hash = h; }, `app/${role}/${menu}`);
    await page.waitForTimeout(200);
    await audit(page, where);
    await shoot(page, `${role}-${width}-${menu}`, true);
    if (!clickAll) continue;
    // 화면 안의 버튼을 하나씩 눌러 본다: 창(dialog)이 뜨면 점검하고 닫는다. 실제로 저장하는 버튼(폼 제출)은 누르지 않는다.
    const count = await page.locator('main [data-action]:visible').count();
    const seen = new Set();
    for (let i = 0; i < Math.min(count, 18); i++) {
      const target = page.locator('main [data-action]:visible').nth(i);
      let key = '';
      try { key = await target.evaluate(el => el.dataset.action + '|' + (el.dataset.id ?? el.dataset.tab ?? el.dataset.value ?? '').slice(0, 0) + '|' + el.textContent.trim().slice(0, 12)); } catch { continue; }
      const action = key.split('|')[0];
      if (seen.has(key) || /logout|delete|reset-demo|regenerate|issue-key|approve|reject|cancel|attend|pay|confirm|resend|retry|refund|complete|toggle|read-all|test-webhook|ledger|backup|export|download|copy|csv|print|theme-apply|simulate|charge-go|order|unlink|close-charge|ack|remove|suspend|activate|status|mark/i.test(action)) continue;
      seen.add(key);
      try {
        await target.click({ timeout: 700 });
        clicks++;
        await page.waitForTimeout(150);
        const open = await page.evaluate(() => document.getElementById('modal')?.open);
        const sub = `${where} › ${key}`;
        const prev = where; where = sub;
        await audit(page, sub);
        if (open) {
          await shoot(page, `${role}-${width}-${menu}--${action.replace(/\W/g, '_')}`, false);
          await page.evaluate(() => document.getElementById('modal').close());
          await page.waitForTimeout(80);
        }
        where = prev;
        // 다른 화면으로 넘어갔으면 돌아온다
        const now = await page.evaluate(() => location.hash);
        if (now !== `#app/${role}/${menu}`) { await page.evaluate(h => { location.hash = h; }, `app/${role}/${menu}`); await page.waitForTimeout(200); }
      } catch (error) { /* 가려졌거나 사라진 버튼 */ }
    }
  }
  await context.close();
}


export async function checkScreens(browser, base, { click = false, shotsDir = '', widths = [[1366, 850], [390, 800]], roles = ['guest', 'user', 'partner', 'admin'] } = {}) {
  problems = []; pagesSeen = 0; clicks = 0; shots = shotsDir;
  if (shots) mkdirSync(shots, { recursive: true });
  for (const [width, height] of widths) for (const role of roles) await run(browser, base, role, width, height, click);
  const grouped = new Map();
  for (const item of problems) { const key = `[${item.kind}] ${item.detail}`; if (!grouped.has(key)) grouped.set(key, new Set()); grouped.get(key).add(item.where); }
  return { summary: `전 메뉴 화면: ${pagesSeen}개${clicks ? ` · 버튼 ${clicks}회` : ''} · 문제 ${grouped.size}건`, failed: grouped.size, lines: [...grouped].map(([key, wheres]) => `${key}\n      ← ${[...wheres].slice(0, 5).join(' , ')}${wheres.size > 5 ? ` 외 ${wheres.size - 5}` : ''}`) };
}
