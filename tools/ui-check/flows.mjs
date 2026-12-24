// 화면 조작 점검: 실제 브라우저에서 버튼과 입력 폼으로 주요 업무 흐름을 처음부터 끝까지 진행한다 (새 데모 데이터 기준).
//   가입 → 계좌 인증 → 출석 → 프로필·비밀번호 → 비밀번호 찾기
//   회원: 전환(데모) → 확정(자동 승인·담당자 승인) → 출금 → 쿠폰 구매·번호 보기·취소 → 충전 → 선물 → 문의
//   최고 관리자: 출금 승인·이체 → 회원 메모·조정·개별 수수료 → 제휴사·상품·운영 설정 → 공지 → 문의 답변 → 원장 점검 → 운영진 생성 → CSV
//   웹하드 관리자: 전 메뉴 → 테스트 웹훅 → 전환 직접 등록 → 확정 요청 승인
export async function checkFlows(browser, base, width = 1366, { verbose = false } = {}) {
  const results = [];
  const errors = [];
  let page;
  const ok = (name, pass, detail = '') => { results.push({ name, pass: !!pass, detail }); if (verbose) console.log(`    ${pass ? '✓' : '✗'} ${name}${pass ? '' : '  ← ' + detail}`); };

  async function newPage() {
    const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile: width < 500, hasTouch: width < 500 });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    page = await context.newPage();
    page.on('pageerror', error => errors.push('스크립트 오류: ' + error.message + ' ' + (error.stack ?? '').split('\n')[1]));
    page.on('console', msg => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push('콘솔 오류: ' + msg.text()); });
    page.on('response', res => { if (res.status() >= 500) errors.push(`HTTP ${res.status()} ${res.url()} ${(res.request().postData() ?? '').slice(0, 150)}`); });
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    return page;
  }
  const toast = async () => page.evaluate(() => { const t = document.getElementById('toast'); return t && !t.hidden ? t.textContent : ''; });
  const clearToast = () => page.evaluate(() => { document.getElementById('toast').hidden = true; document.getElementById('toast').textContent = ''; });
  const go = async hash => { await page.evaluate(h => { location.hash = h; }, hash); await page.waitForTimeout(350); };
  const state = () => page.evaluate(async () => (await (await fetch('./api/state')).json()).state);
  async function expectToast(name, pattern, run) {
    await clearToast();
    try { await run(); } catch (error) { ok(name, false, '조작 실패: ' + String(error.message).split('\n')[0]); return false; }
    let text = '';
    for (let i = 0; i < 30; i++) { text = await toast(); if (text) break; await page.waitForTimeout(100); }
    const pass = pattern.test(text);
    ok(name, pass, `알림: "${text}"`);
    return pass;
  }
  // 폼 채우고 제출. scope: 'modal' | 'main'
  async function submit(formName, values = {}, scope = '') {
    const form = page.locator(`${scope === 'modal' ? '#modal ' : ''}form[data-form="${formName}"]`).first();
    await form.waitFor({ state: 'visible', timeout: 3000 });
    for (const [name, value] of Object.entries(values)) {
      const field = form.locator(`[name="${name}"]`).first();
      const type = await field.evaluate(el => el.tagName === 'SELECT' ? 'select' : el.type);
      if (type === 'checkbox') { if ((await field.isChecked()) !== !!value) await field.evaluate((el, v) => { el.checked = v; el.dispatchEvent(new Event('change', { bubbles: true })); }, !!value); }
      else if (type === 'select') await field.selectOption(String(value));
      else if (type === 'radio') await form.locator(`[name="${name}"][value="${value}"]`).evaluate(el => { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); });
      else await field.fill(String(value));
    }
    const invalid = await form.evaluate(el => el.noValidate ? '' : [...el.elements].filter(e => e.willValidate && !e.checkValidity()).map(e => `${e.name || e.id}: ${e.validationMessage}`).join(' / '));
    if (invalid) throw new Error('입력 검사에 걸림 → ' + invalid);
    await form.locator('button[type=submit], button:not([type])').first().click();
  }
  const click = async (selector, scope = '') => { const el = page.locator(`${scope === 'modal' ? '#modal ' : ''}${selector}`).first(); await el.waitFor({ state: 'visible', timeout: 3000 }); await el.click(); await page.waitForTimeout(150); };
  const confirmYes = async () => { const box = page.locator('dialog.confirm-box button[value=yes]'); await box.waitFor({ state: 'visible', timeout: 3000 }); await box.click(); };
  const testLogin = async id => {
    await go('login');
    await page.locator(`[data-action="test-login"][data-id="${id}"]`).click();
    await page.waitForFunction(() => location.hash.startsWith('#app/'), null, { timeout: 5000 });
    await page.waitForTimeout(300);
  };
  const logout = async () => { await page.locator('.dash-tools [data-action="logout"]').click(); await page.waitForFunction(() => !location.hash.startsWith('#app/'), null, { timeout: 5000 }); await page.waitForTimeout(200); };
  const bal = async id => { const s = await state(); const mod = await page.evaluate(async id => { const S = await import('./state.js'); const st = (await (await fetch('./api/state')).json()).state; return S.balances(st, id); }, id); return mod; };

  await newPage();
  // ───────── 1. 회원가입 ─────────
  {
    await go('signup');
    const stamp = Date.now().toString(36);
    await expectToast('회원가입 (이메일)', /가입을 축하/, async () => submit('signup', { name: '신규회원', email: `e2e${stamp}@example.com`, password: 'Test1234!pw', ...(await page.locator('form[data-form=signup] [name=confirm]').count() ? { confirm: 'Test1234!pw' } : {}), terms: true, privacy: true, age: true }));
    ok('가입 후 내 지갑으로 이동', (await page.evaluate(() => location.hash)) === '#app/user/overview', await page.evaluate(() => location.hash));
    // 새 회원: 계좌 등록 → 1원 인증
    await go('app/user/withdrawal');
    const hasBank = await page.locator('form[data-form=bank]').count();
    ok('새 회원 출금 화면에 계좌 등록 폼', hasBank > 0);
    if (hasBank) {
      let code = '';
      await expectToast('계좌 등록 → 1원 인증 요청', /1원|입금자명/, async () => { await submit('bank', { bank: '국민은행', number: '123456789012', holder: '신규회원' }); });
      code = ((await toast()).match(/스마일(\d{4})/) ?? [])[1] ?? '';
      if (code) await expectToast('1원 인증 번호 입력', /계좌 인증이 완료/, () => submit('bank-confirm', { code }));
      else ok('데모 인증번호 표시', false, await toast());
    }
    await go('app/user/attendance');
    await expectToast('출석체크', /출석 완료/, () => click('main [data-action="attend"]'));
    await go('app/user/profile');
    await expectToast('프로필 저장', /프로필을 저장/, () => submit('profile', { phone: '010-2222-3333' }));
    await expectToast('비밀번호 변경', /비밀번호를 변경/, async () => submit('password', { before: 'Test1234!pw', after: 'Next5678!pw', ...(await page.locator('form[data-form=password] [name=confirm]').count() ? { confirm: 'Next5678!pw' } : {}) }));
    await logout();
    await go('login');
    await expectToast('바꾼 비밀번호로 로그인', /환영합니다/, () => submit('login', { email: `e2e${stamp}@example.com`, password: 'Next5678!pw' }));
    await expectToast('로그아웃', /로그아웃/, async () => { await page.locator('.dash-tools [data-action="logout"]').click(); });
    await go('login');
    await expectToast('틀린 비밀번호 로그인 거절', /이메일|비밀번호/, () => submit('login', { email: `e2e${stamp}@example.com`, password: 'wrong-pass-1' }));
    // 비밀번호 찾기 (데모: 링크 표시)
    await click('[data-action="find-password"]');
    await submit('find', { email: `e2e${stamp}@example.com` }, 'modal');
    await page.waitForTimeout(500);
    const link = await page.locator('#modal a[href^="#reset/"]').getAttribute('href').catch(() => '');
    ok('비밀번호 찾기 → 재설정 링크(데모)', !!link, '링크 없음');
    if (link) {
      await page.locator('#modal a[href^="#reset/"]').click();
      await page.waitForTimeout(500);
      await expectToast('재설정 링크로 새 비밀번호 저장', /비밀번호를 바꿨/, () => submit('reset', { password: 'Third9012!pw', confirm: 'Third9012!pw' }));
      await expectToast('재설정한 비밀번호로 로그인', /환영합니다/, () => submit('login', { email: `e2e${stamp}@example.com`, password: 'Third9012!pw' }));
      await logout();
    }
  }
  // ───────── 2. 회원(u1): 전환 → 확정 → 출금 → 쇼핑 → 충전 → 선물 → 문의 ─────────
  let withdrawalId = '', ticketOk = false;
  {
    await testLogin('u1');
    const before = await bal('u1');
    await go('app/user/exchange');
    // 자동 승인 웹하드(클라우드박스): 전환 → 확정 → 3초 뒤 자동 승인
    await click('main [data-action="simulate"][data-id="cloud"]');
    await expectToast('웹하드 전환 신청(데모) 클라우드박스 10,000 P → 미확정 10,000 P', /10,000 P가 미확정/, () => submit('simulate', { amount: 10000 }, 'modal'));
    await click('main [data-action="confirm"][data-id="cloud"]');
    await expectToast('포인트 확정 요청 (클라우드박스 전액)', /확정/, () => submit('confirm', {}, 'modal'));
    let after = before;
    for (let i = 0; i < 24; i++) { await page.waitForTimeout(500); after = await bal('u1'); if (after.available - before.available === 10000) break; }
    ok('자동 승인 후 사용 가능 포인트 +10,000', after.available - before.available === 10000, `사용 가능 ${before.available} → ${after.available}`);
    // 담당자 승인 웹하드(그린파일): 전환 → 일부 확정 → 나중에 웹하드 관리자가 화면에서 승인
    await click('main [data-action="simulate"][data-id="green"]');
    await expectToast('웹하드 전환 신청(데모) 그린파일 10,000 P → 미확정 5,000 P', /5,000 P가 미확정/, () => submit('simulate', { amount: 10000 }, 'modal'));
    const mid = await bal('u1');
    ok('미확정 포인트 +5,000', mid.unconfirmed - before.unconfirmed === 5000, `${before.unconfirmed} → ${mid.unconfirmed}`);
    await click('main [data-action="confirm"][data-id="green"]');
    await page.locator('#confirm-amount').fill('6000');
    ok('확정 후 남는 미확정 미리보기', (await page.locator('#confirm-left').textContent()) === '3,000 P', await page.locator('#confirm-left').textContent());
    await expectToast('포인트 일부 확정 요청 (그린파일 6,000 P)', /6,000 P 확정을 요청/, () => submit('confirm', { amount: 6000 }, 'modal'));
    const part = await bal('u1');
    ok('일부 확정 후 미확정 3,000 P 남음', part.unconfirmed === 3000, String(part.unconfirmed));
    // 출금
    await go('app/user/withdrawal');
    const feeText = async () => page.evaluate(() => [document.getElementById('withdraw-fee')?.textContent, document.getElementById('withdraw-net')?.textContent].join(' / '));
    await page.locator('#withdraw-amount').fill('20000');
    ok('출금 수수료·실수령액 미리보기 (20,000 P · 5.5%)', /1,100 P \/ 18,900원/.test(await feeText()), await feeText());
    await expectToast('출금 신청 20,000 P', /출금을 신청/, () => submit('withdrawal', { amount: 20000 }));
    const s1 = await state();
    const w = s1.transactions.find(r => r.type === 'withdrawal' && ['pending', 'processing'].includes(r.status));
    withdrawalId = w?.id ?? '';
    ok('출금 거래 생성 (수수료 1,100 P)', w?.points === 20000 && w?.fee === 1100, JSON.stringify(w ?? {}).slice(0, 200));
    // 쇼핑
    await go('app/user/shop');
    await click('main [data-action="product"][data-id="market"]');
    await click('[data-action="qty"][data-value="1"]', 'modal');
    ok('수량 2개 합계 표시', (await page.locator('#qty-total').textContent()) === '10,000 P', await page.locator('#qty-total').textContent());
    await expectToast('쿠폰 2장 구매', /쿠폰 2장을 발급/, () => submit('purchase', {}, 'modal'));
    ok('구매 후 쿠폰함으로 이동', (await page.evaluate(() => location.hash)) === '#app/user/coupons', await page.evaluate(() => location.hash));
    await click('main [data-action="coupon-reveal"]');
    await click('[data-action="coupon-reveal-confirm"]', 'modal');
    await page.waitForTimeout(500);
    ok('쿠폰 번호 표시', /\d{4}/.test(await page.locator('#modal .barcode-large code').textContent().catch(() => '')), await page.locator('#modal').innerText().catch(() => ''));
    await page.evaluate(() => document.getElementById('modal').close());
    // 번호를 보지 않은 쿠폰 취소
    await click('main [data-action="coupon-cancel"]');
    await expectToast('번호 확인 전 쿠폰 취소·환불', /5,000 P를 돌려/, () => click('[data-action="coupon-cancel-confirm"]', 'modal'));
    // 충전
    await go('app/user/charge');
    await expectToast('포인트 충전 10,000 P (모의 결제)', /10,000 P를 충전/, () => submit('charge', { amount: 10000 }));
    // 선물
    await go('app/user/gift');
    await expectToast('포인트 선물 1,000 P', /1,000 P를 선물/, () => submit('gift', { email: 'haneul@example.com', amount: 1000, message: '테스트 선물' }));
    await expectToast('자기 자신에게 선물 거절', /선물할 수 없는 이메일/, () => submit('gift', { email: 'user@smilepoint.kr', amount: 1000 }));
    // 문의
    await go('app/user/support');
    ticketOk = await expectToast('고객센터 문의 등록', /문의를 등록/, async () => {
      const form = page.locator('form[data-form=ticket]').first();
      await form.locator('[name=message]').fill('E2E 점검 문의입니다. 출금 일정이 궁금합니다.');
      await form.locator('button[type=submit]').click();
    });
    // 로그인 기록 · 다른 기기 모두 로그아웃
    await go('app/user/profile');
    ok('프로필에 로그인 기록(기기·시각) 표시', (await page.locator('main .login-list li').count()) >= 1 && /Chrome|브라우저/.test(await page.locator('main .login-list li').first().innerText()), await page.locator('main .login-list').innerText().catch(() => '없음'));
    {
      const other = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' });
      const phone = await other.newPage();
      await phone.goto(base + '/', { waitUntil: 'networkidle' });
      await phone.evaluate(async () => { await fetch('./api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1' }, body: JSON.stringify({ op: 'loginAs', payload: { id: 'u1' } }) }); });
      await page.reload({ waitUntil: 'networkidle' });
      await go('app/user/profile');
      const panel = await page.locator('main section:has(.login-list)').innerText();
      ok('다른 기기에서 로그인하면 기록과 기기 수가 보인다', /iPhone · Safari/.test(panel) && /다른 기기 1곳 로그인 중/.test(panel), panel.replace(/\s+/g, ' ').slice(0, 200));
      ok('처음 보는 기기 로그인 알림', (await state()).notifications.some(item => /새 기기에서 로그인했습니다 \(iPhone · Safari/.test(item.text)));
      await expectToast('다른 기기 모두 로그아웃', /다른 기기 1곳에서 로그아웃/, async () => { await click('main [data-action="logout-others"]'); await confirmYes(); });
      ok('다른 기기는 로그아웃되고 이 기기는 유지', (await phone.evaluate(async () => (await (await fetch('./api/state')).json()).state.session)) === null && (await state()).session?.accountId === 'u1');
      await other.close();
    }
    // 알림·거래 내역
    await click('.dash-tools [data-action="notifications"]');
    ok('알림 창 열림', await page.evaluate(() => document.getElementById('modal').open && document.getElementById('modal').innerText.length > 10));
    await page.evaluate(() => document.getElementById('modal').close());
    await go('app/user/activity');
    await click('main [data-action="transaction"]');
    ok('거래 상세 창', /거래 상세/.test(await page.locator('#modal h2').textContent()));
    await page.evaluate(() => document.getElementById('modal').close());
    await logout();
  }
  // ───────── 3. 최고 관리자 ─────────
  {
    await testLogin('a1');
    // 출금 승인
    await go('app/admin/payouts');
    if (withdrawalId) {
      await click(`main [data-action="transaction"][data-id="${withdrawalId}"]`);
      await expectToast('출금 심사 승인', /승인했습니다|처리를 완료/, () => click('[data-action="status"][data-value="complete"]', 'modal'));
      let row;
      for (let i = 0; i < 24; i++) { await page.waitForTimeout(500); row = (await state()).transactions.find(r => r.id === withdrawalId); if (row?.status === 'complete') break; }
      ok('모의 지급대행 이체 후 출금 완료', row?.status === 'complete', `${row?.status} / ${row?.payout?.status}`);
    } else ok('출금 심사 승인', false, '출금 거래 없음');
    // 회원 상세: 메모·포인트 조정·개별 수수료
    await go('app/admin/members');
    await click('main [data-action="member"][data-id="u1"]');
    await expectToast('회원 메모 추가', /메모를 추가/, () => submit('memo', { text: 'E2E 점검 메모' }, 'modal'));
    await expectToast('포인트 조정 +500', /포인트를 조정/, () => submit('adjust', { amount: 500, reason: 'E2E 점검 지급' }, 'modal'));
    await click('main [data-action="member"][data-id="u1"]');
    await expectToast('회원 개별 수수료 2.2% 저장', /개별 수수료를 저장/, () => submit('member-fees', { withdraw: '2.2' }, 'modal'));
    await expectToast('회원 개별 수수료 비우기', /개별 수수료를 저장/, () => submit('member-fees', { withdraw: '' }, 'modal'));
    await page.evaluate(() => document.getElementById('modal').close());
    // 제휴사 정책 수정
    await go('app/admin/partners');
    await click('main [data-action="partner-edit"][data-id="green"]');
    await expectToast('제휴사 정책 저장', /제휴사 정책을 저장/, () => submit('partner', {}, 'modal'));
    // 상품 수정
    await go('app/admin/products');
    await click('main [data-action="product-edit"][data-id="coffee"]');
    await expectToast('상품 저장', /상품을 저장/, () => submit('product-edit', { stock: 121 }, 'modal'));
    // 운영 설정
    await go('app/admin/settings');
    await expectToast('운영 설정 저장', /운영 설정을 저장/, () => submit('settings', {}));
    // 공지
    await go('app/admin/content');
    await expectToast('공지 등록', /공지를 등록/, async () => { await page.locator('details.create-box:has(form[data-form=announce]) > summary').click().catch(() => {}); await submit('announce', { title: 'E2E 점검 공지', body: '점검용 공지 본문입니다.' }); });
    // 문의 답변
    await go('app/admin/support');
    if (ticketOk) await expectToast('문의 답변 등록', /답변을 등록/, () => submit('reply', { reply: '안녕하세요. 승인 후 다음 영업일에 입금됩니다.' }));
    // 원장 점검
    await go('app/admin/integrations');
    await expectToast('원장 점검 실행 → 이상 없음', /원장 점검: 이상 없음/, () => click('main [data-action="ledger-check"]'));
    // 정산서: 발행 가능한 기간이 있는 제휴사 탭을 찾아 발행 → 입금 확인
    await go('app/admin/statements');
    const tabs = await page.locator('main .tabs [data-action="ui"][data-key="sp"]').evaluateAll(list => list.map(el => el.dataset.value));
    let issued = 0;
    for (const tab of tabs) {
      await click(`main .tabs [data-action="ui"][data-key="sp"][data-value="${tab}"]`);
      if (!(await page.locator('main [data-action="statement-issue"]').count())) continue;
      issued++;
      await expectToast('정산서 발행', /정산서를 발행/, async () => { await page.locator('main [data-action="statement-issue"]').first().click(); await confirmYes(); });
      await click('main [data-action="statement-paid"]');
      await expectToast('정산 입금 확인', /입금 확인으로 처리/, () => submit('statement-paid', {}, 'modal'));
      break;
    }
    ok('정산서 발행 가능한 기간이 있음 (새 데모 데이터)', issued >= 1, `발행 ${issued}건`);
    // 화면에 남아 있던 버튼의 대상이 이미 사라진 경우(다른 운영진이 먼저 처리): 영문 스크립트 오류 대신 안내하고 화면을 새로 그린다.
    await go('app/admin/partners');
    await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('beforeend', '<button type="button" id="stale-button" data-action="partner-edit" data-id="gone-partner">없어진 제휴사</button>'));
    await expectToast('대상이 사라진 버튼 → 안내 후 화면 갱신', /화면 정보가 최신이 아닙니다/, () => click('#stale-button'));
    await page.waitForTimeout(400);
    ok('갱신된 화면에서 낡은 버튼이 사라짐', (await page.locator('#stale-button').count()) === 0);
    // 운영진 계정 생성
    await go('app/admin/staff');
    await expectToast('운영진 계정 생성', /운영진 계정을 만들/, async () => { await page.locator('details.create-box:has(form[data-form=staff-create]) > summary').click().catch(() => {}); await submit('staff-create', { name: '점검담당', email: `staff${Date.now().toString(36)}@example.com`, password: 'Staff1234!pw' }); });
    // 전체 거래 CSV
    await go('app/admin/transactions');
    const download = page.waitForEvent('download', { timeout: 4000 }).catch(() => null);
    await page.locator('main [data-action="csv"]').first().click();
    const file = await download;
    ok('전체 거래 CSV 내려받기', !!file, '내려받기 없음');
    await logout();
  }
  // ───────── 4. 웹하드 관리자 ─────────
  {
    await testLogin('p1');
    for (const menu of ['confirms', 'requests', 'members', 'statements', 'settlement', 'report', 'policy', 'integration', 'activity']) { await go('app/partner/' + menu); }
    await go('app/partner/integration');
    await expectToast('테스트 웹훅 보내기', /테스트 웹훅|웹훅/, () => click('main [data-action="test-webhook"]'));
    const form = page.locator('form[data-form="partner-transfer"]');
    if (await form.count()) {
      await page.locator('details:has(form[data-form="partner-transfer"]) > summary').click().catch(() => {});
      await expectToast('담당자 전환 직접 등록', /전환을 등록/, () => submit('partner-transfer', { transferId: 'E2E-' + Date.now().toString(36), member: 'smile_green', source: 4000, points: 2000 }));
    }
    // 회원이 요청한 확정을 웹하드 관리자가 화면에서 승인
    await go('app/partner/confirms');
    const u1Before = await page.evaluate(async () => { const st = (await (await fetch('./api/state')).json()).state; return st.confirmations.filter(c => c.status === 'pending').length; });
    ok('확정 승인 대기 건이 보임', u1Before >= 1, String(u1Before));
    await expectToast('확정 요청 승인 (웹하드 관리자)', /확정 요청을 승인|2차 승인/, () => click('main [data-action="confirm-approve"]'));
    await logout();
    await testLogin('u1');
    const fin = await page.evaluate(async () => { const S = await import('./state.js'); const st = (await (await fetch('./api/state')).json()).state; return S.balances(st, 'u1'); });
    ok('승인 후 회원 미확정 3,000 P · 승인 대기 0', fin.unconfirmed === 3000 && (fin.confirming ?? 0) === 0, JSON.stringify(fin));
    await logout();
  }
  // ───────── 5. 연결이 끊겼을 때 ─────────
  {
    await testLogin('u1');
    await go('app/user/support');
    await page.context().setOffline(true);
    await expectToast('연결이 끊긴 상태에서 문의 등록 → 한글 안내', /서버에 연결하지 못했습니다/, async () => {
      const form = page.locator('form[data-form=ticket]').first();
      await form.locator('[name=message]').fill('연결 끊김 점검');
      await form.locator('button[type=submit]').click();
    });
    await page.context().setOffline(false);
  }
  await page.context().close();
  const failed = results.filter(item => !item.pass);
  return { summary: `화면 조작 ${width}px: ${results.length - failed.length}/${results.length} 통과 · 스크립트·서버 오류 ${new Set(errors).size}건`, failed: failed.length + new Set(errors).size,
    lines: [...failed.map(item => `${item.name} ← ${item.detail}`), ...new Set(errors)] };
}
