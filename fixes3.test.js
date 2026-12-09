// 2026-12-02 3차 점검 보고서의 문제 수정 검증
// (소셜 회원 이메일 인증, 출금 '확인 중' 처리, PG 카드 충전, 쿠폰 발행 대기 취소, 알림톡 번호, 웹하드 API 보강, 사업자 정보·약관, 재설정 링크 확인)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { dispatch } from './actions.js';
import { finishJob, pendingJobs, staleVoucherJobs } from './provider-jobs.mjs';
import * as S from './state.js';

const fresh = () => S.freshState();
const terms = { terms: true, privacy: true, age: true };

// ───────── 문제 1·2: 소셜 회원 이메일 인증 ─────────
test('소셜 가입: 제공자가 인증한 이메일·임시 이메일은 인증된 것으로, 미인증 실제 이메일만 인증 메일 필요', () => {
  const state = fresh();
  const verified = S.socialLogin(state, 'kakao', { id: 'k1', name: '카카오', email: 'kakao1@example.com', emailVerified: true }, new Date(), terms);
  assert.equal(verified.emailVerified, true);
  assert.equal(S.emailVerified(verified), true);
  const noEmail = S.socialLogin(state, 'kakao', { id: 'k2', name: '이메일없음' }, new Date(), terms);
  assert.match(noEmail.email, /@social\.smilepoint\.kr$/);
  assert.equal(noEmail.emailVerified, true, '임시 주소는 메일을 받을 수 없으므로 인증된 것으로 본다');
  assert.equal(noEmail.emailVerifiedBy, 'social-no-email');
  const unverified = S.socialLogin(state, 'google', { id: 'g1', name: '구글', email: 'g1@example.com', emailVerified: false }, new Date(), terms);
  assert.equal(unverified.emailVerified, false, '제공자가 인증하지 않은 실제 이메일은 인증 메일로 확인');
  // 출금 차단 여부 (메일 발송이 설정된 운영 서버 조건)
  assert.throws(() => dispatch(state, unverified.id, 'withdraw', { amount: 10000 }, { emailVerify: true }), /이메일 인증/);
  assert.doesNotThrow(() => { try { dispatch(state, noEmail.id, 'withdraw', { amount: 10000 }, { emailVerify: true }); } catch (error) { if (/이메일 인증/.test(error.message)) throw error; } });
  // 임시 주소로는 알림 메일을 쌓지 않는다
  state.mailQueue = [];
  S.notify(state, noEmail.id, '테스트 알림');
  assert.equal(state.mailQueue.length, 0);
});

test('이전 버전에서 막혀 있던 임시 이메일 소셜 회원은 데이터 보정으로 풀린다', () => {
  const state = fresh();
  const member = S.socialLogin(state, 'naver', { id: 'n1', name: '네이버' }, new Date(), terms);
  member.emailVerified = false; // 이전 버전 데이터
  delete member.emailVerifiedBy;
  S.normalize(state, false);
  assert.equal(member.emailVerified, true);
  const emailUser = S.signup(state, { name: '이메일회원', email: 'mail@example.com', password: 'abcd1234', confirm: 'abcd1234', ...terms });
  S.normalize(state, false);
  assert.equal(emailUser.emailVerified, false, '이메일 가입 회원은 그대로 인증 필요');
});

// ───────── 문제 3·4·5: 출금 '확인 중' ─────────
function checkingPayout() {
  const state = fresh();
  state.settings.payoutMode = 'api';
  const member = state.accounts.find(item => item.id === 'u1');
  const row = S.withdraw(state, member.id, 10000);
  S.update(state, 'a1', row.id, 'complete');
  S.payoutSending(state, row.id, '테스트페이');
  state.notifications = [];
  S.payoutChecking(state, row.id, '응답 없음: timeout');
  return { state, row, member };
}
test('확인 중으로 바뀌면 운영팀에 한 번 알리고, 관리자가 직접 확인 결과(송금·미송금)를 기록할 수 있다', () => {
  const { state, row } = checkingPayout();
  assert.equal(row.payout.status, 'checking');
  assert.equal(state.notifications.filter(item => item.to === 'admin' && /지급 결과 확인 필요/.test(item.text)).length, 1);
  S.payoutChecking(state, row.id, '다시');
  assert.equal(state.notifications.filter(item => item.to === 'admin' && /지급 결과 확인 필요/.test(item.text)).length, 1, '같은 건은 한 번만 알린다');
  // 근거 없이는 기록할 수 없다
  assert.throws(() => S.resolvePayout(state, 'a1', row.id, 'unpaid', ''), /확인 근거/);
  assert.throws(() => S.resolvePayout(state, 'p1', row.id, 'unpaid', '확인함'), /최고 관리자/);
  // 미송금 확인 → 이체 실패로 바뀌고 기존 처리(반려·포인트 복원)가 가능해진다
  const before = S.balances(state, row.userId).available;
  S.resolvePayout(state, 'a1', row.id, 'unpaid', '지급대행사 화면에서 미송금 확인');
  assert.equal(row.payout.status, 'failed');
  assert.equal(row.payout.confirmedUnpaid, true);
  S.refundPayout(state, 'a1', row.id, '계좌 확인 필요');
  assert.equal(row.status, 'rejected');
  assert.equal(S.balances(state, row.userId).available, before + 10000);
  assert.ok(state.audit.some(item => item.action === '지급 결과 직접 확인'));
});
test('확인 중 건을 송금 확인으로 마감하면 지급 완료 + 회원 알림', () => {
  const { state, row } = checkingPayout();
  S.resolvePayout(state, 'a1', row.id, 'paid', '통장 내역에서 송금 확인');
  assert.equal(row.status, 'complete');
  assert.equal(row.payout.status, 'paid');
  assert.ok(state.notifications.some(item => item.to === row.userId && /입금되었습니다/.test(item.text)));
  assert.throws(() => S.resolvePayout(state, 'a1', row.id, 'paid', '다시'), /이체 중인 출금/);
});

// ───────── 문제 8: 쿠폰 발행 대기 ─────────
function pendingVoucher() {
  const state = fresh();
  const [row] = S.order(state, 'u1', 'coffee', 1, 'SKU-COFFEE');
  return { state, row };
}
test('발행 대기 쿠폰: 회원은 정확한 안내, 관리자는 공급사 취소 요청 → 미발행 환불', () => {
  const { state, row } = pendingVoucher();
  assert.equal(row.status, 'pending');
  assert.throws(() => S.cancelCoupon(state, 'u1', row.id), /발행 중인 쿠폰/);
  assert.throws(() => S.cancelCoupon(state, 'a1', row.id, ''), /취소 사유/);
  const before = S.balances(state, 'u1').available;
  S.cancelCoupon(state, 'a1', row.id, '공급사 발행 지연');
  assert.equal(row.fulfillment.operation, 'cancel');
  assert.throws(() => S.cancelCoupon(state, 'a1', row.id, '또'), /이미 공급사에 취소/);
  assert.deepEqual(pendingJobs(state, 'voucher').map(job => job.operation), ['cancel']);
  // 늦게 온 발행 결과는 받지 않는다 (커넥터는 취소 작업을 처리해야 함)
  assert.throws(() => finishJob(state, 'voucher', { id: row.id, operation: 'issue', result: 'issued', code: 'LATE-1234', expires: '2099-01-01' }), /맞지 않습니다/);
  finishJob(state, 'voucher', { id: row.id, operation: 'cancel', result: 'canceled' });
  assert.equal(row.status, 'canceled');
  assert.equal(S.balances(state, 'u1').available, before + row.points);
});
test('발행 대기 중 취소를 요청했는데 이미 발행돼 취소가 거절되면, 발행 번호를 받아 회원에게 전달', () => {
  const { state, row } = pendingVoucher();
  S.cancelCoupon(state, 'a1', row.id, '발행 지연');
  assert.throws(() => finishJob(state, 'voucher', { id: row.id, operation: 'cancel', result: 'not_canceled' }), /발행 번호/);
  finishJob(state, 'voucher', { id: row.id, operation: 'cancel', result: 'not_canceled', code: 'ISSUED-5555', expires: '2099-01-01' });
  assert.equal(row.status, 'complete');
  assert.equal(row.coupon.code, 'ISSUED-5555');
  assert.ok(state.notifications.some(item => item.to === 'u1' && /이미 발행되어/.test(item.text)));
});
test('공급사 작업이 30분 넘게 끝나지 않으면 운영팀에 한 번 알린다', () => {
  const { state, row } = pendingVoucher();
  assert.equal(staleVoucherJobs(state), 0);
  assert.equal(staleVoucherJobs(state, Date.now() + 31 * 60000), 1);
  assert.equal(staleVoucherJobs(state, Date.now() + 62 * 60000), 0, '같은 건은 한 번만');
  assert.ok(state.notifications.some(item => item.to === 'admin' && item.text.includes(row.id)));
});

// ───────── 문제 9: 알림톡 ─────────
test('알림톡: 휴대폰 번호가 있어야 켤 수 있고, 작업에 번호와 템플릿 변수가 담긴다', () => {
  const state = fresh();
  const member = state.accounts.find(item => item.id === 'u1');
  member.phone = '';
  assert.throws(() => S.updateProfile(state, 'u1', { notify: { alimtalk: true } }), /휴대폰 번호/);
  S.updateProfile(state, 'u1', { phone: '+82 10-2222-3333', notify: { alimtalk: true } });
  assert.equal(S.mobileNumber(member.phone), '01022223333');
  assert.equal(S.mobileNumber('02-123-4567'), '', '일반 전화는 알림톡 번호가 아니다');
  const row = S.withdraw(state, 'u1', 10000);
  S.update(state, 'a1', row.id, 'rejected', '계좌 확인 필요');
  const [job] = pendingJobs(state, 'alimtalk');
  assert.equal(job.operation, 'withdrawal_rejected');
  assert.equal(job.phone, '01022223333');
  assert.equal(job.params.reason, '계좌 확인 필요');
  assert.equal(job.params.amount, 10000 - row.fee);
});

// ───────── 문제 10: 웹하드 API ─────────
test('같은 거래번호를 다른 금액·회원으로 다시 보내면 409 transfer_conflict', () => {
  const state = fresh();
  S.transferIn(state, 'green', { transferId: 'T-1', member: 'smile_green', source: 2000, points: 1000 });
  assert.equal(S.transferIn(state, 'green', { transferId: 'T-1', member: 'smile_green', source: 2000, points: 1000 }).duplicate, true);
  assert.throws(() => S.transferIn(state, 'green', { transferId: 'T-1', member: 'smile_green', source: 4000, points: 2000 }), error => error.status === 409 && error.code === 'transfer_conflict');
  assert.throws(() => S.transferIn(state, 'green', { transferId: 'T-1', member: 'other', source: 2000, points: 1000 }), error => error.code === 'transfer_conflict');
});

// ───────── 문제 7: 사업자 정보·약관 ─────────
test('사업자 정보·약관: 형식 검사, 확정 조건, 비로그인 화면에 공개', () => {
  const state = fresh();
  assert.throws(() => S.updateSettings(state, 'a1', { business: { bizNo: '123' } }), /사업자등록번호/);
  assert.throws(() => S.updateSettings(state, 'a1', { legal: { effective: '2026-12-10', final: true } }), /확정하려면/);
  S.updateSettings(state, 'a1', { business: { company: '주식회사 이십세기 소년들', ceo: '대표', bizNo: '123-45-67890', privacyOfficer: '책임자 · privacy@example.com', email: 'help@example.com' }, legal: { effective: '2026-12-10', final: true } });
  const visitor = S.snapshot(state, null);
  assert.equal(visitor.settings.business.company, '주식회사 이십세기 소년들');
  assert.deepEqual(visitor.settings.legal, { effective: '2026-12-10', final: true });
});

// ───────── 재설정 링크 확인 ─────────
test('재설정 링크를 열 때 사용·만료 여부를 미리 알려 준다', () => {
  const state = fresh();
  const { token } = S.requestReset(state, 'user@smilepoint.kr');
  assert.deepEqual(S.resetTokenValid(state, token), { valid: true });
  S.resetWithToken(state, token, 'newpass123');
  assert.deepEqual(S.resetTokenValid(state, token), { valid: false });
  assert.deepEqual(dispatch(state, null, 'checkResetToken', { token: 'x'.repeat(30) }), { valid: false });
});

// ───────── 서버: PG(토스페이먼츠 규격) 충전 · 출금 확인 중 · 웹하드 요청 서명 ─────────
const port = 6100 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${port}`;
const dirs = [];
function start(extra = {}, initialState) {
  const dir = mkdtempSync(join(tmpdir(), 'smilepoint-fix3-'));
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

// 토스페이먼츠 API 흉내: confirm / 조회 / 취소
function mockToss() {
  const payments = new Map();
  const seen = [];
  const server = createServer((request, response) => {
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      seen.push({ method: request.method, url: request.url, auth: request.headers.authorization, idem: request.headers['idempotency-key'], body });
      const send = (status, data) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
      if (request.url === '/v1/payments/confirm') {
        if (body.paymentKey === 'pk-refuse') return send(400, { code: 'REJECT_CARD_COMPANY', message: '카드사 거절' });
        if (body.paymentKey === 'pk-timeout') { payments.set(body.paymentKey, { paymentKey: body.paymentKey, orderId: body.orderId, status: 'DONE', totalAmount: body.amount }); return send(500, { code: 'FAILED_INTERNAL_SYSTEM_PROCESSING' }); }
        const payment = { paymentKey: body.paymentKey, orderId: body.orderId, status: 'DONE', totalAmount: body.amount, method: '카드' };
        payments.set(body.paymentKey, payment);
        return send(200, payment);
      }
      const cancel = /^\/v1\/payments\/([^/]+)\/cancel$/.exec(request.url);
      if (cancel) {
        if (cancel[1] === 'pk-nocancel') return send(403, { code: 'NOT_CANCELABLE_PAYMENT', message: '취소할 수 없는 결제' });
        const payment = payments.get(cancel[1]); payment.status = 'CANCELED'; return send(200, payment);
      }
      const get = /^\/v1\/payments\/([^/]+)$/.exec(request.url);
      if (get && payments.has(get[1])) return send(200, payments.get(get[1]));
      send(404, { code: 'NOT_FOUND_PAYMENT' });
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, seen, payments, url: `http://127.0.0.1:${server.address().port}` })));
}
const pgEnv = url => ({ PG_PROVIDER: 'toss', TOSS_CLIENT_KEY: 'test_ck_demo', TOSS_SECRET_KEY: 'test_sk_demo', TOSS_API_URL: url });
const back = async (path, cookie = '') => { const r = await fetch(base + path, { redirect: 'manual', headers: cookie ? { cookie } : {} }); return r.headers.get('location'); };
const byOrder = (state, orderId) => state.transactions.find(item => item.type === 'charge' && item.pg?.orderId === orderId);

test('PG 설정이 잘못되면 서버가 시작하지 않는다', async () => {
  await assert.rejects(start({ PG_PROVIDER: 'toss', TOSS_CLIENT_KEY: 'test_ck_x' }), /exited/);
  await assert.rejects(start({ PG_PROVIDER: 'toss', TOSS_CLIENT_KEY: 'test_ck_x', TOSS_SECRET_KEY: 'live_sk_x' }), /exited/);
});

test('서버 PG 충전: 결제창 정보 → 승인 → 충전, 금액 위변조·거절·응답 없음·취소까지', async () => {
  const toss = await mockToss();
  const proc = await start(pgEnv(toss.url));
  try {
    const health = await (await fetch(base + '/api/health')).json();
    assert.deepEqual(health.pg, { provider: '토스페이먼츠', mode: 'test', modeLabel: '테스트' });
    const csp = (await fetch(base + '/')).headers.get('content-security-policy');
    assert.match(csp, /script-src 'self' https:\/\/js\.tosspayments\.com/);
    const user = await call('loginAs', { id: 'u1' });
    // 1) 정상 승인
    const started = await call('charge', { amount: 10000, method: 'card' }, user.cookie);
    assert.equal(started.status, 200);
    const checkout = started.body.result.pgCheckout;
    assert.equal(checkout.amount, 10000);
    assert.equal(checkout.clientKey, 'test_ck_demo');
    assert.match(checkout.successUrl, /\/pay\/toss\/success$/);
    assert.equal(started.body.result.status, 'pending', '결제 전에는 충전되지 않는다');
    assert.notEqual(checkout.orderId, started.body.result.id, '결제 주문번호는 거래번호(순번)가 아니다');
    assert.match(checkout.orderId, /^[A-Za-z0-9_-]{6,64}$/, '토스 주문번호 규격');
    assert.equal(await back(`/pay/toss/success?paymentKey=pk-ok&orderId=${checkout.orderId}&amount=10000`), '/#app/user/charge/pg-ok');
    const confirm = toss.seen.find(item => item.url === '/v1/payments/confirm');
    assert.equal(confirm.auth, 'Basic ' + Buffer.from('test_sk_demo:').toString('base64'));
    assert.deepEqual(confirm.body, { paymentKey: 'pk-ok', orderId: checkout.orderId, amount: 10000 });
    assert.ok(confirm.idem);
    let state = (await call('loginAs', { id: 'a1' })).body.state;
    let row = byOrder(state, checkout.orderId);
    assert.equal(row.status, 'complete');
    assert.equal(row.pg.paymentKey, 'pk-ok');
    assert.equal(await back(`/pay/toss/success?paymentKey=pk-ok&orderId=${checkout.orderId}&amount=10000`), '/#app/user/charge/pg-ok', '새로고침해도 다시 승인하지 않는다');
    assert.equal(toss.seen.filter(item => item.url === '/v1/payments/confirm').length, 1);
    // 2) 금액 위변조: 승인 API를 부르지 않는다
    const tampered = (await call('charge', { amount: 20000, method: 'card', n: 1 }, user.cookie)).body.result.pgCheckout;
    assert.equal(await back(`/pay/toss/success?paymentKey=pk-x&orderId=${tampered.orderId}&amount=100`), '/#app/user/charge/pg-failed');
    assert.equal(toss.seen.filter(item => item.url === '/v1/payments/confirm').length, 1);
    // 3) 카드사 거절
    const refused = (await call('charge', { amount: 30000, method: 'card', n: 2 }, user.cookie)).body.result.pgCheckout;
    assert.equal(await back(`/pay/toss/success?paymentKey=pk-refuse&orderId=${refused.orderId}&amount=30000`), '/#app/user/charge/pg-failed');
    // 4) 승인 응답 없음(500) → 대기, 웹훅이 오면 조회로 확인해 충전
    const unknown = (await call('charge', { amount: 40000, method: 'card', n: 3 }, user.cookie)).body.result.pgCheckout;
    assert.equal(await back(`/pay/toss/success?paymentKey=pk-timeout&orderId=${unknown.orderId}&amount=40000`), '/#app/user/charge/pg-pending');
    const admin = await call('loginAs', { id: 'a1' });
    assert.equal(byOrder(admin.body.state, unknown.orderId).status, 'pending');
    const hook = await fetch(base + '/pay/toss/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eventType: 'PAYMENT_STATUS_CHANGED', data: { paymentKey: 'pk-timeout', orderId: unknown.orderId, status: 'DONE' } }) });
    assert.equal(hook.status, 200);
    // 5) 결제창 취소
    const quit = (await call('charge', { amount: 50000, method: 'card', n: 4 }, user.cookie)).body.result.pgCheckout;
    assert.equal(await back(`/pay/toss/fail?code=PAY_PROCESS_CANCELED&message=x&orderId=${quit.orderId}`, user.cookie), '/#app/user/charge/pg-canceled');
    state = (await call('loginAs', { id: 'a1' })).body.state;
    const status = id => byOrder(state, id).status;
    assert.deepEqual([status(tampered.orderId), status(refused.orderId), status(unknown.orderId), status(quit.orderId)], ['canceled', 'canceled', 'complete', 'canceled']);
    // 6) 관리자 충전 취소 → PG 결제 취소까지
    const canceled = await call('cancelCharge', { id: byOrder(state, checkout.orderId).id, reason: '회원 요청' }, admin.cookie);
    assert.equal(canceled.status, 200);
    assert.equal(canceled.body.result.status, 'canceled');
    assert.equal(canceled.body.result.pg.cancel.status, 'done');
    assert.ok(toss.seen.some(item => item.url === '/v1/payments/pk-ok/cancel' && item.body.cancelReason === '회원 요청'));
  } finally { await stop(proc); toss.server.close(); }
});

test('서버 PG 결제 실패 주소: 본인만 대기 충전을 닫고, 승인 확인 중인 충전은 닫지 않는다', async () => {
  const toss = await mockToss();
  const proc = await start(pgEnv(toss.url));
  try {
    const owner = await call('loginAs', { id: 'u1' });
    const stranger = await call('signup', { name: '다른회원', email: 'stranger@test.kr', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
    assert.equal(stranger.status, 200);
    const admin = await call('loginAs', { id: 'a1' });
    const rowOf = async orderId => byOrder((await call('readAll', {}, admin.cookie)).body.state, orderId);
    // 1) 로그인하지 않은 사람·다른 회원은 주문번호를 알아도 닫을 수 없다
    const a = (await call('charge', { amount: 11000, method: 'card' }, owner.cookie)).body.result;
    assert.equal(await back(`/pay/toss/fail?code=X&message=hack&orderId=${a.pgCheckout.orderId}`), '/#app/user/charge/pg-failed');
    assert.equal(await back(`/pay/toss/fail?code=X&message=hack&orderId=${a.pgCheckout.orderId}`, stranger.cookie), '/#app/user/charge/pg-failed');
    assert.equal(await back(`/pay/toss/fail?code=X&orderId=${a.id}`, owner.cookie), '/#app/user/charge/pg-failed', '거래번호로는 찾지 않는다');
    assert.equal((await rowOf(a.pgCheckout.orderId)).status, 'pending');
    // 다른 회원의 브라우저로 성공 주소를 열어도 승인하지 않는다
    const confirms = () => toss.seen.filter(item => item.url === '/v1/payments/confirm').length;
    const before = confirms();
    assert.equal(await back(`/pay/toss/success?paymentKey=pk-x2&orderId=${a.pgCheckout.orderId}&amount=11000`, stranger.cookie), '/#app/user/charge/pg-failed');
    assert.equal(confirms(), before);
    assert.equal((await rowOf(a.pgCheckout.orderId)).status, 'pending');
    // 본인은 닫을 수 있다
    assert.equal(await back(`/pay/toss/fail?code=PAY_PROCESS_CANCELED&orderId=${a.pgCheckout.orderId}`, owner.cookie), '/#app/user/charge/pg-canceled');
    assert.equal((await rowOf(a.pgCheckout.orderId)).status, 'canceled');
    // 2) 승인 응답이 없어 확인 중인 충전(결제 키 있음)은 본인이라도 실패 주소로 닫히지 않는다
    const b = (await call('charge', { amount: 12000, method: 'card' }, owner.cookie)).body.result;
    assert.equal(await back(`/pay/toss/success?paymentKey=pk-timeout&orderId=${b.pgCheckout.orderId}&amount=12000`, owner.cookie), '/#app/user/charge/pg-pending');
    await back(`/pay/toss/fail?code=X&orderId=${b.pgCheckout.orderId}`, owner.cookie);
    let row = await rowOf(b.pgCheckout.orderId);
    assert.equal(row.status, 'pending');
    assert.equal(row.pg.paymentKey, 'pk-timeout');
    assert.equal((await call('closeCharge', { id: row.id }, owner.cookie)).status, 409, '회원도 승인 확인 중인 건은 닫지 못한다');
    // 다른 결제 키로 덮어쓰지 않는다
    assert.equal(await back(`/pay/toss/success?paymentKey=pk-other&orderId=${b.pgCheckout.orderId}&amount=12000`, owner.cookie), '/#app/user/charge/pg-pending');
    assert.equal((await rowOf(b.pgCheckout.orderId)).pg.paymentKey, 'pk-timeout');
    // 웹훅이 오면 조회로 확정된다
    const hook = await fetch(base + '/pay/toss/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eventType: 'PAYMENT_STATUS_CHANGED', data: { paymentKey: 'pk-timeout', orderId: b.pgCheckout.orderId, status: 'DONE' } }) });
    assert.equal(hook.status, 200);
    assert.equal((await rowOf(b.pgCheckout.orderId)).status, 'complete');
    // 3) 결제창을 닫고 남은 대기는 회원이 직접 닫을 수 있다 (다른 회원은 불가)
    const c = (await call('charge', { amount: 13000, method: 'card' }, owner.cookie)).body.result;
    assert.equal((await call('closeCharge', { id: c.id }, stranger.cookie)).status, 404);
    const closed = await call('closeCharge', { id: c.id }, owner.cookie);
    assert.equal(closed.status, 200);
    assert.equal(closed.body.result.status, 'canceled');
  } finally { await stop(proc); toss.server.close(); }
});

test('서버 PG 충전 취소를 PG가 거절하면 원장을 되돌린다', async () => {
  const toss = await mockToss();
  const initial = fresh();
  const row = S.startCharge(initial, 'u1', 10000, 'card');
  S.chargePaymentKey(initial, row.id, 'pk-nocancel', '토스페이먼츠');
  S.completeCharge(initial, row.id, { ref: 'pk-nocancel', provider: '토스페이먼츠' });
  const proc = await start(pgEnv(toss.url), initial);
  try {
    const admin = await call('loginAs', { id: 'a1' });
    const result = await call('cancelCharge', { id: row.id, reason: '회원 요청' }, admin.cookie);
    assert.equal(result.status, 409);
    assert.match(result.body.error, /되돌렸습니다/);
    assert.equal(result.body.state.transactions.find(item => item.id === row.id).status, 'complete');
  } finally { await stop(proc); toss.server.close(); }
});

test('서버: 응답 없는 지급은 확인 중 + 운영팀 알림, 관리자가 직접 확인 결과를 기록', async () => {
  const sink = createServer((request, response) => { request.resume(); request.on('end', () => { response.writeHead(500); response.end('{}'); }); });
  await new Promise(resolve => sink.listen(0, '127.0.0.1', resolve));
  const proc = await start({ PAYOUT_API_URL: `http://127.0.0.1:${sink.address().port}`, PAYOUT_API_KEY: 'k' });
  try {
    const admin = await call('loginAs', { id: 'a1' });
    await call('updateSettings', { payoutMode: 'api' }, admin.cookie);
    const user = await call('loginAs', { id: 'u1' });
    const row = (await call('withdraw', { amount: 10000 }, user.cookie)).body.result;
    const a = await call('loginAs', { id: 'a1' });
    await call('review', { id: row.id, status: 'complete' }, a.cookie);
    let state;
    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      state = (await call('loginAs', { id: 'a1' })).body.state;
      if (state.transactions.find(item => item.id === row.id).payout?.status === 'checking') break;
    }
    assert.equal(state.transactions.find(item => item.id === row.id).payout.status, 'checking');
    assert.ok(state.notifications.some(item => /지급 결과 확인 필요/.test(item.text)));
    assert.equal((await call('resolvePayout', { id: row.id, outcome: 'unpaid', note: '지급대행사 화면 확인' }, a.cookie)).status, 200);
    assert.equal((await call('refundPayout', { id: row.id, reason: '재신청 안내' }, a.cookie)).status, 200);
  } finally { await stop(proc); sink.close(); }
});

test('서버: 요청 서명을 필수로 켠 웹하드는 서명 없는 요청·재전송을 거절한다', async () => {
  const initial = fresh();
  const partner = initial.partners.find(item => item.id === 'green');
  partner.signedRequests = true;
  const proc = await start({}, initial);
  try {
    const body = JSON.stringify({ transferId: 'SIG-1', member: 'smile_green', source: 2000, points: 1000 });
    const send = headers => fetch(base + '/api/v1/transfers', { method: 'POST', headers: { 'X-Api-Key': partner.apiKey, 'Content-Type': 'application/json', ...headers }, body });
    assert.equal((await send({})).status, 401);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = 'sha256=' + createHmac('sha256', partner.webhookSecret).update(`${timestamp}.POST./api/v1/transfers.${body}`).digest('hex');
    assert.equal((await send({ 'X-SmilePoint-Timestamp': timestamp, 'X-SmilePoint-Signature': 'sha256=00' })).status, 401);
    assert.equal((await send({ 'X-SmilePoint-Timestamp': timestamp, 'X-SmilePoint-Signature': signature })).status, 201);
    assert.equal((await send({ 'X-SmilePoint-Timestamp': timestamp, 'X-SmilePoint-Signature': signature })).status, 409, '같은 서명 재전송 거절');
    const old = String(Math.floor(Date.now() / 1000) - 600);
    const oldSig = 'sha256=' + createHmac('sha256', partner.webhookSecret).update(`${old}.POST./api/v1/transfers.${body}`).digest('hex');
    assert.equal((await send({ 'X-SmilePoint-Timestamp': old, 'X-SmilePoint-Signature': oldSig })).status, 401, '5분 지난 요청 거절');
    // 같은 거래번호 다른 금액 → 409 transfer_conflict
    const changed = JSON.stringify({ transferId: 'SIG-1', member: 'smile_green', source: 4000, points: 2000 });
    const t2 = String(Math.floor(Date.now() / 1000));
    const s2 = 'sha256=' + createHmac('sha256', partner.webhookSecret).update(`${t2}.POST./api/v1/transfers.${changed}`).digest('hex');
    const conflict = await fetch(base + '/api/v1/transfers', { method: 'POST', headers: { 'X-Api-Key': partner.apiKey, 'Content-Type': 'application/json', 'X-SmilePoint-Timestamp': t2, 'X-SmilePoint-Signature': s2 }, body: changed });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error, 'transfer_conflict');
  } finally { await stop(proc); }
});

test('1원 인증: 업체가 거절하면 바로 안내하고 요청을 닫는다, 지연되면 운영팀이 확인한다', async () => {
  const seen = [];
  let reply = 200;
  const bank = createServer((request, response) => {
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      seen.push({ auth: request.headers.authorization, body: JSON.parse(raw) });
      response.writeHead(reply, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(reply === 200 ? { ok: true } : { message: reply === 400 ? '계좌를 찾을 수 없습니다' : 'internal' }));
    });
  });
  await new Promise(resolve => bank.listen(0, '127.0.0.1', resolve));
  const proc = await start({ BANK_VERIFY_URL: `http://127.0.0.1:${bank.address().port}/verify`, BANK_VERIFY_TOKEN: 'bank-token' });
  try {
    const user = await call('signup', { name: '행복한하루', email: 'happy@test.kr', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
    assert.equal(user.status, 200);
    // 거절(400): 회원에게 바로 오류, 인증 요청은 남지 않는다
    reply = 400;
    const refused = await call('setBank', { bank: '부산은행', number: '1012345678', holder: '홍길동' }, user.cookie);
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /계좌를 찾을 수 없습니다/);
    assert.equal(seen[0].auth, 'Bearer bank-token');
    assert.deepEqual([seen[0].body.bank, seen[0].body.bankCode, seen[0].body.holder, seen[0].body.amount], ['부산은행', '032', '홍길동', 1], '은행 코드와 예금주 실명을 함께 보낸다');
    let me = refused.body.state.accounts.find(item => item.id === user.body.state.session.accountId);
    assert.equal(me.bankRequest, undefined);
    // 같은 정보로 바로 다시 시도할 수 있다 (중복 제출 방지에 걸리지 않음)
    reply = 200;
    const ok = await call('setBank', { bank: '부산은행', number: '1012345678', holder: '홍길동' }, user.cookie);
    assert.equal(ok.status, 200, JSON.stringify(ok.body.error));
    assert.equal(ok.body.result.rename, true);
    const confirmed = await call('confirmBank', { code: ok.body.result.code }, user.cookie);
    assert.equal(confirmed.status, 200);
    me = confirmed.body.state.accounts.find(item => item.id === user.body.state.session.accountId);
    assert.equal(me.name, '홍길동', '닉네임 회원도 예금주 실명으로 이름이 확정된다');
    // 업체 장애(500): 요청은 유지하고 회원에게 지연 안내, 운영팀 알림
    const other = await call('signup', { name: '둘째회원', email: 'second@test.kr', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
    reply = 500;
    const delayed = await call('setBank', { bank: '신협', number: '1312345678', holder: '둘째회원' }, other.cookie);
    assert.equal(delayed.status, 200);
    assert.equal(delayed.body.result.delayed, true);
    const admin = await call('loginAs', { id: 'a1' });
    const pending = admin.body.state.accounts.find(item => item.email === 'second@test.kr').bankRequest;
    assert.equal(pending.delayed, true);
    assert.equal(pending.holder, '둘째회원');
    assert.ok(admin.body.state.notifications.some(item => /1원 송금 요청 실패/.test(item.text)));
    assert.equal((await call('approveBank', { userId: admin.body.state.accounts.find(item => item.email === 'second@test.kr').id }, admin.cookie)).status, 200, '운영팀 승인으로 마무리');
  } finally { await stop(proc); bank.close(); }
});
