// 2026-11-26 점검 보고서의 문제 수정 검증 (전환 취소 범위, 신용 한도, 마이너스 잔액 출금, 쿠폰 운영 차단,
// 화면 데이터 노출 범위, 실패 요청 재시도, 첫 교환 이벤트, 만료 쿠폰, 미확정 보유 중 연결 해제)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { dispatch } from './actions.js';
import * as S from './state.js';

const fresh = () => S.freshState();
const newMember = (state, partnerId, loginId) => {
  const member = S.signup(state, { name: '신규회원', email: `${loginId}@test.kr`, password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
  const link = S.linkPartner(state, member.id, partnerId, loginId);
  S.confirmLink(state, member.id, partnerId, link.code);
  return member;
};
const eventBonus = (state, userId) => state.transactions.filter(row => row.userId === userId && row.type === 'reward' && row.event === 'e1').map(row => row.points);

test('6-1 최고 관리자의 전환 취소는 지정한 웹하드 건만 취소한다', () => {
  const state = fresh();
  S.transferIn(state, 'green', { transferId: '1001', member: 'smile_green', source: 20000, points: 10000 });
  S.transferIn(state, 'cloud', { transferId: '1001', member: 'smile_cloud', source: 5000, points: 5000 });
  assert.throws(() => S.cancelTransfer(state, 'a1', '1001', '취소'), /여러 곳/, '제휴사를 정하지 않으면 겹치는 번호는 취소하지 않는다');
  S.cancelTransfer(state, 'a1', '1001', '그린파일 건 취소', 'green');
  const rows = state.transactions.filter(row => row.transferId === '1001');
  assert.equal(rows.find(row => row.partner === 'green').status, 'canceled');
  assert.equal(rows.find(row => row.partner === 'cloud').status, 'held', '클라우드박스 건은 그대로');
  // 웹하드 관리자는 지정값과 무관하게 자사 건만
  S.transferIn(state, 'green', { transferId: '2002', member: 'smile_green', source: 2000, points: 1000 });
  S.transferIn(state, 'cloud', { transferId: '2002', member: 'smile_cloud', source: 1000, points: 1000 });
  S.cancelTransfer(state, 'p2', '2002', '', 'green');
  assert.equal(state.transactions.find(row => row.transferId === '2002' && row.partner === 'green').status, 'held');
  assert.equal(state.transactions.find(row => row.transferId === '2002' && row.partner === 'cloud').status, 'canceled');
  // 번호가 한 곳에만 있으면 제휴사를 정하지 않아도 취소된다 (이전 동작 유지)
  S.transferIn(state, 'green', { transferId: '3003', member: 'smile_green', source: 2000, points: 1000 });
  S.cancelTransfer(state, 'a1', '3003', '취소');
  assert.equal(state.transactions.find(row => row.transferId === '3003').status, 'canceled');
});

test('6-2 신용 한도는 실제 입금액만큼만 복구된다', () => {
  const state = fresh();
  const statement = state.statements[0];
  const before = S.unsettledFor(state, 'cloud');
  S.markStatementPaid(state, 'a1', statement.id, { amount: 3000, memo: '일부 입금' });
  assert.equal(S.unsettledFor(state, 'cloud'), before - 3000);
  const state2 = fresh();
  S.markStatementPaid(state2, 'a1', state2.statements[0].id, {});
  assert.equal(S.unsettledFor(state2, 'cloud'), before - state2.statements[0].points, '전액 입금은 이전과 같다');
});

test('6-3 회수로 잔액이 마이너스면 출금 승인·재시도를 막고 운영팀에 알린다', () => {
  const state = fresh();
  state.settings.payoutMode = 'manual';
  const row = S.withdraw(state, 'u1', 30000);
  for (const exchange of state.transactions.filter(item => item.userId === 'u1' && item.type === 'exchange' && item.status === 'complete')) S.reverseExchange(state, 'a1', exchange.id, '부정 적립');
  assert.ok(S.balances(state, 'u1').available < 0);
  assert.match(state.notifications.find(item => item.to === 'admin').text, /진행 중인 출금 1건/);
  assert.throws(() => S.update(state, 'a1', row.id, 'complete'), error => error.code === 'negative_balance');
  S.update(state, 'a1', row.id, 'rejected', '회수로 잔액 부족');
  assert.equal(row.status, 'rejected', '반려는 가능');
  // 이체 실패 건 재시도도 막는다 (이미 송금된 것으로 조회되면 완료 처리는 허용)
  const state2 = fresh();
  const w = S.withdraw(state2, 'u1', 30000);
  S.update(state2, 'a1', w.id, 'complete');
  S.payoutResult(state2, w.id, { ok: false, error: '응답 없음' });
  for (const exchange of state2.transactions.filter(item => item.userId === 'u1' && item.type === 'exchange' && item.status === 'complete')) S.reverseExchange(state2, 'a1', exchange.id, '부정 적립');
  assert.throws(() => S.retryPayout(state2, 'a1', w.id, { state: 'failed' }), /마이너스/);
  assert.equal(S.retryPayout(state2, 'a1', w.id, { state: 'paid' }).retryOutcome, 'already_paid');
  // 잔액이 충분하면 이전처럼 승인된다
  const state3 = fresh();
  state3.settings.payoutMode = 'manual';
  assert.equal(S.update(state3, 'a1', S.withdraw(state3, 'u1', 30000).id, 'complete').status, 'complete');
});

test('6-4 운영 모드에서는 쿠폰 공급사 연동 전 구매를 막는다', () => {
  const state = fresh();
  assert.throws(() => dispatch(state, 'u1', 'order', { productId: 'coffee', quantity: 1 }, { demo: false }), error => error.status === 503);
  assert.equal(dispatch(state, 'u1', 'order', { productId: 'coffee', quantity: 1 }, { demo: false, coupon: true, couponSkus: { coffee: "COFFEE" } }).length, 1, '연동되면 판매');
  assert.equal(dispatch(state, 'u1', 'order', { productId: 'coffee', quantity: 1 }, { demo: true }).length, 1, '데모는 그대로');
});

test('6-5 최고 관리자 화면 데이터에도 열어 보지 않은 쿠폰 번호는 없다', () => {
  const state = fresh();
  const [coupon] = S.order(state, 'u1', 'coffee');
  const admin = S.snapshot(state, S.account(state, 'a1'));
  assert.equal(admin.transactions.find(row => row.id === coupon.id).coupon.code, '');
  S.revealCoupon(state, 'u1', coupon.id);
  assert.match(S.snapshot(state, S.account(state, 'a1')).transactions.find(row => row.id === coupon.id).coupon.code, /^\d{12}$/, '회원이 연 뒤에는 CS 확인용으로 보인다');
  assert.equal(state.transactions.find(row => row.id === coupon.id).coupon.code.length, 12, '원장은 그대로');
});

test('6-6 비로그인·회원 화면 데이터에서 공급가와 운영진 설정을 뺀다', () => {
  const state = fresh();
  const anon = S.snapshot(state, null);
  assert.ok(anon.products.every(product => !('supplyPrice' in product)));
  for (const key of ['payoutAutoLimit', 'payoutMode', 'mockWebhardBalance', 'requireStaffTotp', 'withdrawHoldHours']) assert.ok(!(key in anon.settings), key);
  for (const key of ['withdrawFeeRate', 'withdrawalMinimum', 'signupBonus', 'referralBonus', 'attendancePoints', 'giftMinimum', 'dailyGiftLimit', 'maintenance']) assert.ok(key in anon.settings, key);
  const user = S.snapshot(state, S.account(state, 'u1'));
  assert.ok(user.products.every(product => !('supplyPrice' in product)));
  assert.ok(!('requireStaffTotp' in user.settings) && !('mockWebhardBalance' in user.settings));
  assert.ok('payoutMode' in user.settings && 'withdrawHoldHours' in user.settings && 'rewardCashout' in user.settings, '회원 화면 계산에 필요한 값은 유지');
  const partner = S.snapshot(state, S.account(state, 'p1'));
  assert.ok(!('payoutAutoLimit' in partner.settings) && 'requireStaffTotp' in partner.settings);
  const admin = S.snapshot(state, S.account(state, 'a1'));
  assert.ok(admin.products.every(product => 'supplyPrice' in product) && 'payoutAutoLimit' in admin.settings, '최고 관리자는 전체');
  assert.equal(state.products[0].supplyPrice > 0, true, '원본은 그대로');
});

test('6-7 운영 모드에서 2단계 인증 전 웹하드 관리자에게 API 키를 보내지 않는다', () => {
  const state = fresh();
  const locked = S.snapshot(state, S.account(state, 'p1'), { demo: false }).partners.find(p => p.id === 'green');
  assert.equal(locked.apiKey, '');
  assert.equal(locked.webhookSecret, '');
  assert.ok(locked.keyLocked && locked.apiKeyHint.startsWith('sp_live_'));
  S.account(state, 'p1').totp = { enabled: true, secret: 'X' };
  assert.ok(S.snapshot(state, S.account(state, 'p1'), { demo: false }).partners.find(p => p.id === 'green').apiKey.startsWith('sp_live_'), '인증을 켜면 보인다');
  delete S.account(state, 'p1').totp;
  state.settings.requireStaffTotp = false;
  assert.ok(S.snapshot(state, S.account(state, 'p1'), { demo: false }).partners.find(p => p.id === 'green').apiKey, '필수 설정을 끄면 보인다');
  assert.ok(S.snapshot(fresh(), S.account(fresh(), 'p1')).partners.find(p => p.id === 'green').apiKey, '데모는 그대로');
});

test('6-9 첫 교환 이벤트 보너스는 확정 요청 단위로 계산한다', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-20T03:00:00Z') });
  // 전환 2건을 한 번에 확정
  let state = fresh();
  let member = newMember(state, 'disk', 'newdisk1');
  S.transferIn(state, 'disk', { transferId: 'A', member: 'newdisk1', source: 40000, points: 10000 });
  S.transferIn(state, 'disk', { transferId: 'B', member: 'newdisk1', source: 40000, points: 10000 });
  let confirm = S.requestConfirm(state, member.id, 'disk', 20000);
  S.approveConfirm(state, 'a1', confirm.id);
  assert.deepEqual(eventBonus(state, member.id), [1000]);
  // 1 P를 먼저 확정해 보너스가 0이어도 다음 확정에서 받는다 (한 번만)
  state = fresh();
  member = newMember(state, 'disk', 'newdisk2');
  S.transferIn(state, 'disk', { transferId: 'C', member: 'newdisk2', source: 80000, points: 20000 });
  for (const amount of [1, 19999]) { confirm = S.requestConfirm(state, member.id, 'disk', amount); S.approveConfirm(state, 'a1', confirm.id); }
  assert.deepEqual(eventBonus(state, member.id), [999]);
  S.transferIn(state, 'disk', { transferId: 'D', member: 'newdisk2', source: 40000, points: 10000 });
  confirm = S.requestConfirm(state, member.id, 'disk', 10000);
  S.approveConfirm(state, 'a1', confirm.id);
  assert.deepEqual(eventBonus(state, member.id), [999], '두 번째 보너스는 없다');
  // 이벤트 시작 전에 교환한 회원은 제외
  state = fresh();
  member = newMember(state, 'disk', 'newdisk3');
  S.transferIn(state, 'disk', { transferId: 'E', member: 'newdisk3', source: 40000, points: 10000 });
  confirm = S.requestConfirm(state, member.id, 'disk', 10000);
  S.approveConfirm(state, 'a1', confirm.id);
  state.transactions.find(row => row.userId === member.id && row.type === 'reward' && row.event === 'e1').event = 'old';
  state.transactions.find(row => row.userId === member.id && row.type === 'reward' && row.event === 'old').memo = '예전 이벤트';
  state.transactions.find(row => row.transferId === 'E').updated = '2026-01-01T00:00:00Z';
  S.transferIn(state, 'disk', { transferId: 'F', member: 'newdisk3', source: 40000, points: 10000 });
  confirm = S.requestConfirm(state, member.id, 'disk', 10000);
  S.approveConfirm(state, 'a1', confirm.id);
  assert.deepEqual(eventBonus(state, member.id), []);
  // 가입·추천 보너스도 확정 1건에 한 번만 지급
  state = fresh();
  state.settings.bonusMinExchange = 0;
  member = S.signup(state, { name: '추천가입', email: 'ref@test.kr', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true, referral: 'SMILE3070' });
  const link = S.linkPartner(state, member.id, 'cloud', 'refcloud1');
  S.confirmLink(state, member.id, 'cloud', link.code);
  S.transferIn(state, 'cloud', { transferId: 'G', member: 'refcloud1', source: 3000, points: 3000 });
  S.transferIn(state, 'cloud', { transferId: 'H', member: 'refcloud1', source: 3000, points: 3000 });
  confirm = S.requestConfirm(state, member.id, 'cloud', 6000);
  S.approveConfirm(state, 'p2', confirm.id);
  assert.equal(S.balances(state, member.id).available, 6000 + 1000 + 500);
  assert.equal(state.transactions.filter(row => row.userId === 'u1' && /추천 보너스/.test(row.memo ?? '')).length, 1);
});

test('작은 사항: 만료 쿠폰 번호 보기 차단, 미확정 보유 중 연결 해제 차단, 이벤트 시작일', () => {
  const state = fresh();
  const [coupon] = S.order(state, 'u1', 'coffee');
  state.transactions.find(row => row.id === coupon.id).coupon.expires = '2020-01-01T00:00:00Z';
  assert.throws(() => S.revealCoupon(state, 'u1', coupon.id), /유효기간/);
  assert.ok(S.unconfirmedFor(state, 'u1', 'green') > 0);
  assert.throws(() => S.unlinkPartner(state, 'u1', 'green'), /미확정 포인트/);
  assert.doesNotThrow(() => S.unlinkPartner(state, 'u1', 'cloud'), '미확정이 없으면 해제 가능');
  assert.match(state.events[0].from, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(S.createEvent(state, 'a1', { partner: 'green', rate: 10, until: '2099-12-31' }).from, S.kstDay());
});

// ───────── 서버: 실패 요청 재시도, 운영 모드 쿠폰·키 ─────────
const port = 5500 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const dirs = [];
function start(extra = {}, initialState) {
  const dir = mkdtempSync(join(tmpdir(), 'smilepoint-fix-'));
  dirs.push(dir);
  if (initialState) writeFileSync(join(dir, 'db.json'), JSON.stringify(initialState));
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, WEBHOOK_DELIVERY: 'off', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.on('data', chunk => { if (String(chunk).includes('서버 http')) resolve(proc); });
    proc.on('exit', code => reject(new Error('server exited ' + code)));
    setTimeout(() => reject(new Error('timeout')), 8000);
  });
}
const stop = proc => new Promise(resolve => { if (proc.exitCode !== null) return resolve(); proc.removeAllListeners('exit'); proc.once('exit', resolve); proc.kill(); });
async function call(op, payload = {}, cookie = '') {
  const response = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', cookie }, body: JSON.stringify({ op, payload }) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie };
}
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

test('서버(데모): 실패한 요청은 바로 다시 보낼 수 있고, 성공한 요청은 3초 중복 방지', async () => {
  const proc = await start();
  try {
    const user = await call('loginAs', { id: 'u1' });
    const tooMuch = await call('withdraw', { amount: 99999999 }, user.cookie);
    assert.equal(tooMuch.status, 400);
    const again = await call('withdraw', { amount: 99999999 }, user.cookie);
    assert.equal(again.status, 400, '실패 직후 재시도는 "방금 처리" 409가 아니라 실제 결과');
    assert.doesNotMatch(again.body.error, /방금 처리/);
    assert.equal((await call('withdraw', { amount: 10000 }, user.cookie)).status, 200);
    assert.equal((await call('withdraw', { amount: 10000 }, user.cookie)).status, 409, '성공한 같은 요청은 3초 안에 막는다');
    const anon = await (await fetch(base + '/api/state')).json();
    assert.ok(anon.state.products.every(product => !('supplyPrice' in product)));
    assert.ok(!('payoutAutoLimit' in anon.state.settings));
    assert.equal(anon.server.coupon, false);
  } finally { await stop(proc); }
});

test('서버(운영): 쿠폰 공급사 연동 전 구매 503', async () => {
  const proc = await start({ DEMO_MODE: 'off', ADMIN_PASSWORD: 'Owner2026pass' });
  try {
    const admin = await call('login', { email: 'admin@smilepoint.kr', password: 'Owner2026pass' });
    const partners = admin.body.state.partners;
    assert.deepEqual(partners, [], '운영 초기 데이터');
    const member = await call('signup', { name: '홍길동', email: 'hong@test.kr', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
    const order = await call('order', { productId: 'coffee', quantity: 1 }, member.cookie);
    assert.equal(order.status, 503);
    assert.match(order.body.error, /쿠폰 발행 연동/);
  } finally { await stop(proc); }
});

test('운영 서버에서 채널 인증을 분리하고 두 간편 로그인 인증 요청을 구성한다', async () => {
  const v = 'V'.repeat(40), a = 'A'.repeat(40);
  const initial = S.freshState();
  const recipient = S.signup(initial, { name: '검수회원', email: 'connector@example.test', password: 'Testing1234', confirm: 'Testing1234', terms: true, privacy: true, age: true });
  S.adjust(initial, 'a1', recipient.id, 10000, '검수 적립');
  recipient.notify.alimtalk = true;
  recipient.phone = '010-1234-5678'; // 알림톡은 연락처의 휴대폰 번호로 발송한다
  const proc = await start({ DEMO_MODE: 'off', ADMIN_PASSWORD: 'IntegrationTest2026!',
    VOUCHER_ENABLED: 'on', VOUCHER_CONNECTOR_TOKEN: v, VOUCHER_PRODUCT_MAP: '{"market":"CERT"}',
    ALIMTALK_ENABLED: 'on', ALIMTALK_CONNECTOR_TOKEN: a,
    KAKAO_CLIENT_ID: 'test-kakao', KAKAO_CLIENT_SECRET: 'test-secret',
    NAVER_CLIENT_ID: 'test-naver', NAVER_CLIENT_SECRET: 'test-secret' }, initial);
  try {
    for (const [channel, token, wrong] of [['voucher', v, a], ['alimtalk', a, v]]) {
      const jobs = key => fetch(base + '/api/connectors/' + channel + '/jobs', { headers: { Authorization: 'Bearer ' + key } });
      assert.equal((await jobs(wrong)).status, 401);
      assert.deepEqual(await (await jobs(token)).json(), { jobs: [] });
    }
    const health = await (await fetch(base + '/api/health')).json();
    assert.deepEqual(health.couponProducts, ['market']);
    assert.equal(health.alimtalk, true);
    const member = await call('login', { email: recipient.email, password: 'Testing1234' });
    const receipt = await call('order', { productId: 'market', quantity: 1 }, member.cookie);
    assert.equal(receipt.status, 200);
    const id = receipt.body.result[0].id;
    const report = (key, channel, body) => fetch(base + '/api/connectors/' + channel + '/result', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const issued = { id, operation: 'issue', result: 'issued', code: 'TEST-12345', expires: '2099-01-01' };
    assert.equal((await report(a, 'voucher', issued)).status, 401);
    assert.equal((await report(v, 'voucher', issued)).status, 200);
    assert.equal((await report(v, 'voucher', issued)).status, 200);
    const alerts = await (await fetch(base + '/api/connectors/alimtalk/jobs', { headers: { Authorization: 'Bearer ' + a } })).json();
    assert.deepEqual(alerts.jobs.map(({ id, operation, recipientId, phone }) => ({ id, operation, recipientId, phone })), [{ id, operation: 'voucher_issued', recipientId: recipient.id, phone: '01012345678' }]);
    assert.equal(alerts.jobs[0].params.points, 5000);
    assert.equal((await report(a, 'alimtalk', { id, operation: 'voucher_issued', result: 'sent' })).status, 200);
    assert.equal((await call('revealCoupon', { id }, member.cookie)).body.result.code, issued.code);
    for (const [provider, host] of [['kakao', 'kauth.kakao.com'], ['naver', 'nid.naver.com']]) {
      const res = await fetch(base + '/auth/' + provider, { redirect: 'manual' });
      const target = new URL(res.headers.get('location'));
      assert.equal(target.hostname, host);
      assert.equal(target.searchParams.get('client_id'), 'test-' + provider);
      assert.ok(target.searchParams.get('state'));
      assert.ok(target.searchParams.get('redirect_uri').endsWith('/auth/' + provider + '/callback'));
    }
  } finally { await stop(proc); }
});
