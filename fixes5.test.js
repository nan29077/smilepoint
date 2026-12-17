// 6차 점검에서 찾은 문제의 재발 방지 테스트
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { after, before, test } from 'node:test';
import { clean, dispatch } from './actions.js';
import * as S from './state.js';

const fresh = () => S.normalize(S.freshState(), true);
const terms = { terms: true, privacy: true, age: true };
const join = (state, email, name = '새회원') => S.signup(state, { name, email, password: 'abcd1234', confirm: 'abcd1234', ...terms });

// ───────── 1. 소셜 로그인: 이메일 소유가 확인되지 않은 계정 선점 ─────────
test('소셜 로그인: 누군가 먼저 가입해 둔 미인증 이메일 계정은 비밀번호를 없애고 넘겨받는다', () => {
  const state = fresh();
  const squatted = S.signup(state, { name: '선점자', email: 'victim@example.com', password: 'abcd1234', confirm: 'abcd1234', phone: '010-0000-0000', referral: 'SMILE3070', ...terms }); // 남의 이메일로 먼저 가입 (이메일 인증 전, 자기 추천 코드 입력)
  assert.equal(squatted.emailVerified, false);
  assert.equal(squatted.referredBy, 'u1');
  assert.ok(squatted.password, '선점자가 정한 비밀번호가 있다');
  state.session = null;
  const owner = S.socialLogin(state, 'kakao', { id: 'k-100', name: '진짜주인', email: 'victim@example.com', emailVerified: true });
  assert.equal(owner.id, squatted.id, '쓰지 않은 계정은 이메일 주인에게 넘어간다');
  assert.equal(owner.password, '', '선점자가 알고 있는 비밀번호는 더 이상 쓸 수 없다');
  assert.equal(owner.emailVerified, true);
  assert.equal(owner.social.kakao, 'k-100');
  assert.deepEqual([owner.name, owner.phone, owner.referredBy], ['진짜주인', '', undefined], '선점자가 넣은 이름·연락처·추천인은 지운다');
  assert.equal(state.transactions.filter(row => row.userId === owner.id && row.hold && row.status === 'pending').length, 1, '가입 축하 포인트(적립 예정)만 남는다');
  assert.equal(state.session.revokeOthers, true, '서버가 기존 로그인을 끊도록 표시한다');
  assert.throws(() => S.login(state, 'victim@example.com', 'abcd1234'), error => error.status === 401, '선점자의 비밀번호 로그인은 막힌다');
  assert.ok(state.audit.some(item => item.action === '소셜 계정 연결'), '감사 기록에 남는다');
});

test('소셜 로그인: 거래·계좌·웹하드 연결이 있는 미인증 계정은 넘겨주지 않고 이메일 로그인을 안내한다', () => {
  const state = fresh();
  const member = join(state, 'busy@example.com', '사용중');
  const sent = S.linkPartner(state, member.id, 'green', 'busy_green');
  S.confirmLink(state, member.id, 'green', sent.code);
  state.session = null;
  assert.throws(() => S.socialLogin(state, 'naver', { id: 'n-1', name: '누군가', email: 'busy@example.com', emailVerified: true }),
    error => error.status === 409 && error.code === 'social-email-exists' && /이메일과 비밀번호로 로그인/.test(error.message));
  assert.ok(member.password, '기존 비밀번호는 그대로다');
  assert.equal(member.social, undefined, '소셜 계정이 연결되지 않는다');
  assert.equal(state.session, null);
  assert.equal(state.accounts.filter(item => item.email === 'busy@example.com').length, 1, '계정이 새로 생기지 않는다');
});

test('소셜 로그인: 이메일 인증을 마친 계정에는 이전처럼 연결하고 비밀번호를 유지한다', () => {
  const state = fresh();
  const member = join(state, 'done@example.com', '인증완료');
  S.verifyEmail(state, S.requestEmailVerify(state, member.id).token);
  state.session = null;
  const linked = S.socialLogin(state, 'google', { id: 'g-7', name: '인증완료', email: 'done@example.com', emailVerified: true });
  assert.equal(linked.id, member.id);
  assert.ok(linked.password, '비밀번호 로그인도 계속 쓸 수 있다');
  assert.ok(!state.session.revokeOthers);
  // 이전 버전에서 가입한 회원(emailVerified 값 없음)도 인증된 것으로 본다
  const old = S.socialLogin(state, 'kakao', { id: 'k-u1', name: '스마일 회원', email: 'user@smilepoint.kr', emailVerified: true });
  assert.equal(old.id, 'u1');
  assert.ok(old.password);
});

test('로그인: 없는 이메일·비밀번호 없는 소셜 계정도 같은 문구로 거절한다', () => {
  const state = fresh();
  const social = S.socialLogin(state, 'kakao', null, new Date(), terms);
  for (const email of ['nobody@example.com', social.email]) {
    assert.throws(() => S.login(state, email, 'abcd1234'), error => error.status === 401 && error.message === '이메일 또는 비밀번호가 일치하지 않습니다.');
  }
});

// ───────── 2. 회원에게 보내는 거래 데이터 ─────────
test('화면 데이터: 회원에게는 쿠폰 공급가·처리 운영진·지급대행 거래번호·PG 주문번호를 보내지 않는다', () => {
  const state = fresh();
  state.settings.payoutAutoLimit = 0;
  const [coupon] = S.order(state, 'u1', 'coffee', 1);
  assert.ok(coupon.supply > 0, '원장에는 구매 시점 공급가가 남는다');
  const withdrawal = S.withdraw(state, 'u1', 10000);
  S.update(state, 'a1', withdrawal.id, 'complete');
  S.runMockPayouts(state);
  const charge = S.startCharge(state, 'u1', 5000, 'card');
  charge.pg = { orderId: 'SPCsecretOrderId', paymentKey: 'pay_key_123', provider: '토스페이먼츠' };
  const mine = S.snapshot(state, S.account(state, 'u1')).transactions;
  const text = JSON.stringify(mine);
  for (const secret of ['"supply"', '"a1"', 'MOCK-' + withdrawal.id, '모의 지급대행', 'SPCsecretOrderId', 'pay_key_123']) assert.ok(!text.includes(secret), `회원 화면 데이터에 ${secret}가 있으면 안 된다`);
  const paid = mine.find(row => row.id === withdrawal.id);
  assert.deepEqual(Object.keys(paid.payout).sort(), ['paidAt', 'status'], '이체 단계와 입금 시각만 남긴다');
  assert.equal(paid.handler, undefined);
  assert.deepEqual(mine.find(row => row.id === charge.id).pg, { paymentKey: 'set' }, '결제 승인 확인 중인지만 알 수 있다');
  assert.equal(mine.find(row => row.id === coupon.id).paid.charge, coupon.paid.charge, '결제 구성은 그대로 보인다');
  // 최고 관리자에게는 그대로 보낸다
  const all = S.snapshot(state, S.account(state, 'a1')).transactions;
  assert.equal(all.find(row => row.id === coupon.id).supply, coupon.supply);
  assert.equal(all.find(row => row.id === withdrawal.id).payout.provider, '모의 지급대행');
});

test('화면 데이터: 자동 승인 표시와 쿠폰 발행 진행 상태는 회원 화면에 필요한 만큼만 남긴다', () => {
  const row = { id: 'SP-1', type: 'withdrawal', userId: 'u1', points: 10000, status: 'processing', handler: 'auto', payout: { status: 'failed', provider: '지급대행', ref: 'R-1', error: '수취 계좌 오류', attempts: 2 } };
  assert.deepEqual(S.memberRow(row), { id: 'SP-1', type: 'withdrawal', userId: 'u1', points: 10000, status: 'processing', handler: 'auto', payout: { status: 'failed' } });
  const coupon = S.memberRow({ id: 'SP-2', type: 'coupon', status: 'pending', supply: 4000, alert: { event: 'voucher_issued', status: 'queued' }, coupon: { code: 'SECRET', revealed: false }, fulfillment: { operation: 'cancel', sku: 'SUPPLIER-SKU', review: 'expired', results: { issue: 'issued', cancel: 'not_canceled' }, requestedAt: 'x' } });
  assert.deepEqual(coupon, { id: 'SP-2', type: 'coupon', status: 'pending', coupon: { code: '', revealed: false }, fulfillment: { operation: 'cancel', review: 'expired', results: { cancel: 'not_canceled' } } });
  // 기능 응답도 같은 기준으로 정리한다
  const state = fresh();
  const result = clean(dispatch(state, 'u1', 'order', { productId: 'coffee', quantity: 1 }, { demo: true }), 'user');
  assert.equal(result[0].supply, undefined);
  assert.equal(clean(dispatch(state, 'u1', 'order', { productId: 'coffee', quantity: 1 }, { demo: true }), 'admin')[0].supply > 0, true);
});

// ───────── 3. 선물: 가입 여부 노출 ─────────
test('선물: 보낼 수 없는 금액이면 받는 분이 가입했든 아니든 같은 문구로 거절한다', () => {
  const state = fresh();
  const errors = ['haneul@example.com', 'nobody@example.com'].map(email => { try { S.gift(state, 'u1', email, 99999999); } catch (error) { return error.message; } return 'sent'; });
  assert.equal(errors[0], errors[1], '금액 오류 문구로 이메일 가입 여부를 알 수 없다');
  assert.match(errors[0], /사용 가능 포인트 이내/);
  // 교환 이력이 없는 회원도 마찬가지
  const rookie = join(state, 'rookie@example.com');
  const first = ['haneul@example.com', 'nobody@example.com'].map(email => { try { S.gift(state, rookie.id, email, 1000); } catch (error) { return error.message; } return 'sent'; });
  assert.equal(first[0], first[1]);
  // 보낼 수 있는 금액일 때만 받는 분을 확인한다
  assert.throws(() => S.gift(state, 'u1', 'nobody@example.com', 1000), /선물할 수 없는 이메일/);
  assert.equal(S.gift(state, 'u1', 'haneul@example.com', 1000).type, 'gift_out');
});

// ───────── 4. 충전 취소·포인트 조정 ─────────
test('충전 취소: 회원 잔액이 충전 금액보다 적으면 잔액이 마이너스가 되지 않게 막는다', () => {
  const state = fresh();
  const member = join(state, 'charger@example.com', '충전회원');
  const charge = S.completeCharge(state, S.startCharge(state, member.id, 10000, 'card').id, { provider: '모의 PG' });
  // 충전 포인트만 있는 회원에게서 7,000 P를 차감하면 충전 포인트에서 빠진다 (8차: 차감이 어느 포인트에서 빠졌는지 기록)
  S.adjust(state, 'a1', member.id, -7000, '오류 정정');
  assert.deepEqual([S.balances(state, member.id).available, S.balances(state, member.id).charged], [3000, 3000]);
  assert.throws(() => S.cancelCharge(state, 'a1', charge.id, '회원 요청'), /이미 사용한 충전 포인트/);
  assert.equal(charge.status, 'complete');
  // 차감을 되돌리는 지급은 일반 포인트로 들어오므로, 충전 10,000 P 전액 취소는 여전히 막는다 (빠진 7,000 P는 충전분이었기 때문)
  S.adjust(state, 'a1', member.id, 7000, '정정 취소');
  assert.throws(() => S.cancelCharge(state, 'a1', charge.id, '회원 요청'), /이미 사용한 충전 포인트/);
  assert.equal(S.balances(state, member.id).available, 10000);
});

test('포인트 조정: 탈퇴한 회원은 조정할 수 없다', () => {
  const state = fresh();
  const member = join(state, 'bye@example.com', '탈퇴예정');
  S.deleteAccount(state, member.id, { password: 'abcd1234' });
  assert.throws(() => S.adjust(state, 'a1', member.id, 1000, '이벤트'), /탈퇴한 회원/);
});

// ───────── 5. 알림 보관 ─────────
test('알림: 받는 사람별로 최근 200건만 보관하고 다른 사람의 알림은 건드리지 않는다', () => {
  const state = fresh();
  const others = state.notifications.filter(item => item.to !== 'admin').length;
  for (let i = 0; i < S.NOTIFY_KEEP + 30; i++) S.notify(state, 'admin', `알림 ${i}`);
  const mine = state.notifications.filter(item => item.to === 'admin');
  assert.equal(mine.length, S.NOTIFY_KEEP);
  assert.equal(mine[0].text, `알림 ${S.NOTIFY_KEEP + 29}`, '최근 알림이 남는다');
  assert.equal(state.notifications.filter(item => item.to !== 'admin').length, others);
  assert.equal(new Set(state.notifications.map(item => item.id)).size, state.notifications.length, '알림 번호가 겹치지 않는다');
});

// ───────── 정산서 입금 기한 ─────────
test('정산서: 입금 기한은 발행일부터 센다 (늦게 발행해도 발행 즉시 기한이 지나 있지 않다)', () => {
  const state = fresh();
  const partner = state.partners.find(item => item.id === 'green');
  Object.assign(partner, { settleCycle: 'monthly', settleDue: 10 });
  // 두 달 전에 승인된 교환 1건: 정산 기간은 이미 끝났고, 기간 종료일 + 10일도 지났다
  const old = new Date(Date.now() - 62 * 86400000).toISOString();
  state.transactions.push({ id: 'SP-OLD-1', userId: 'u1', type: 'exchange', partner: 'green', source: 20000, points: 10000, rate: 2, status: 'complete', date: old, updated: old });
  const period = S.periodOf('monthly', S.kstDay(old));
  assert.ok(S.dayAdd(period.to, 10) < S.kstDay(), '예전 기준(기간 종료 후 10일)으로는 이미 지난 날짜다');
  const statement = S.issueStatement(state, 'a1', 'green', period.from);
  assert.equal(statement.due, S.dayAdd(S.kstDay(), 10), '발행일로부터 10일');
  assert.ok(statement.due >= S.kstDay());
  const hook = state.webhooks.find(item => item.event === 'settlement.issued' && item.data.statementId === statement.id);
  assert.equal(hook.data.due, statement.due, '웹하드에 보내는 통지에도 같은 기한이 들어간다');
});

// ───────── 6. 서버: 요청 크기·재확인 시도 제한 ─────────
const dir = mkdtempSync(joinPath(tmpdir(), 'smilepoint-fix5-'));
let child, base;
function start() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: '0', DATA_DIR: dir, WEBHOOK_DELIVERY: 'off', DEMO_MODE: 'on' }, stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.on('data', chunk => { const match = String(chunk).match(/서버 http:\/\/localhost:(\d+)/); if (match) { proc.port = Number(match[1]); resolve(proc); } });
    proc.on('exit', code => reject(new Error('server exited ' + code)));
    setTimeout(() => reject(new Error('timeout')), 8000);
  });
}
async function call(op, payload = {}, cookie = '') {
  const response = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', cookie }, body: JSON.stringify({ op, payload }) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie };
}
before(async () => { child = await start(); base = `http://127.0.0.1:${child.port}`; });
// 서버는 종료 신호를 받으면 저장하고 끝나므로, 끝난 뒤에 임시 폴더를 지운다.
after(async () => { if (child) await new Promise(resolve => { child.removeAllListeners('exit'); child.once('exit', resolve); child.kill(); }); rmSync(dir, { recursive: true, force: true }); });

test('서버: 본문이 너무 큰 요청은 연결을 끊지 않고 413으로 답한다', async () => {
  const response = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1' }, body: JSON.stringify({ op: 'login', payload: { email: 'a@b.kr', password: 'x'.repeat(1200000) } }) });
  assert.equal(response.status, 413);
  assert.match((await response.json()).error, /너무 큽니다/);
  assert.equal((await fetch(base + '/api/health')).status, 200, '서버는 계속 응답한다');
});

test('서버: 로그인한 상태에서 비밀번호 확인을 10번 틀리면 잠시 막는다 (다른 회원은 영향 없음)', async () => {
  const member = await call('loginAs', { id: 'u1' });
  for (let i = 0; i < 10; i++) assert.equal((await call('changePassword', { before: 'wrong' + i, after: 'newpass123' }, member.cookie)).status, 400);
  const blocked = await call('changePassword', { before: 'smile1234', after: 'newpass123' }, member.cookie);
  assert.equal(blocked.status, 429, '맞는 비밀번호여도 제한 시간 동안은 받지 않는다');
  assert.equal((await call('deleteAccount', { password: 'smile1234' }, member.cookie)).status, 429, '탈퇴 비밀번호 확인도 같은 제한을 쓴다');
  assert.equal((await call('attend', {}, member.cookie)).status, 200, '다른 기능은 그대로 쓸 수 있다');
  const admin = await call('loginAs', { id: 'a1' });
  assert.equal((await call('changePassword', { before: 'smile1234', after: 'newpass123' }, admin.cookie)).status, 200, '다른 계정은 영향이 없다');
});

test('서버: 회원이 받는 기능 응답과 화면 데이터에 쿠폰 공급가가 없다', async () => {
  const member = await call('loginAs', { id: 'u1' });
  const ordered = await call('order', { productId: 'coffee', quantity: 1 }, member.cookie);
  assert.equal(ordered.status, 200);
  assert.equal(ordered.body.result[0].supply, undefined);
  assert.ok(!JSON.stringify(ordered.body.state.transactions).includes('"supply"'));
  const admin = await call('loginAs', { id: 'a1' });
  const state = (await (await fetch(base + '/api/state', { headers: { cookie: admin.cookie } })).json()).state;
  assert.ok(state.transactions.find(row => row.id === ordered.body.result[0].id).supply > 0, '최고 관리자는 마진을 볼 수 있다');
});
