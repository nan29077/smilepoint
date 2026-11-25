// 2026-11 운영 전 보완 사항 검증: 전환 흐름 2차 승인·신용 한도, 혜택 포인트·출금 대기, 이체 재시도 전 조회,
// 웹훅 대기열 보존, 허용 IP, 운영진 2단계 인증 필수 (상태 로직 단위 테스트)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatch } from './actions.js';
import * as S from './state.js';

const fresh = () => S.freshState(new Date('2026-11-12T03:00:00Z'));
let seq = 0;
// 그린파일(u1 연결 아이디 smile_green)에서 전환을 받아 확정 요청까지 만든다.
function confirmFor(state, points, partnerId = 'green', member = 'smile_green') {
  S.transferIn(state, partnerId, { transferId: `T-${++seq}`, member, source: points * 2, points });
  return S.requestConfirm(state, 'u1', partnerId, S.unconfirmedFor(state, 'u1', partnerId));
}

test('전환 흐름: 고액 확정은 웹하드가 승인해도 최고 관리자 2차 승인 후 반영', () => {
  const state = fresh();
  state.partners.find(p => p.id === 'green').reviewOver = 5000;
  const before = S.balances(state, 'u1').available;
  const item = confirmFor(state, 8000);
  const first = S.approveConfirm(state, 'p1', item.id);
  assert.equal(first.status, 'pending', '1차 승인 후에도 대기');
  assert.ok(first.partnerApproved && /고액/.test(first.review));
  assert.equal(S.balances(state, 'u1').available, before, '2차 승인 전에는 사용 가능 포인트가 늘지 않는다');
  assert.equal(S.approveConfirm(state, 'p1', item.id).status, 'pending', '웹하드가 다시 승인해도 그대로');
  assert.equal(S.mockConfirmQueue(state).some(c => c.id === item.id), false, '데모 자동 승인 대상에서 빠진다');
  assert.ok(state.notifications.some(n => n.to === 'admin' && /2차 승인 필요/.test(n.text)));
  const userView = S.snapshot(state, S.account(state, 'u1'));
  assert.ok(userView.confirmations.every(c => !('review' in c)), '회원 화면에는 심사 사유를 보내지 않는다');
  S.approveConfirm(state, 'a1', item.id);
  assert.equal(item.status, 'approved');
  assert.equal(item.reviewedBy, 'a1');
  assert.ok(S.balances(state, 'u1').available >= before + 8000, '2차 승인 후 반영 (교환 이벤트 보너스 포함)');
  // 기준 이하는 바로 승인
  const small = confirmFor(state, 3000);
  assert.equal(S.approveConfirm(state, 'p1', small.id).status, 'approved');
});

test('전환 흐름: 일일 승인 한도·신용 한도(미입금 정산금) 초과도 2차 승인, 일괄 승인 결과에 표시', () => {
  const state = fresh();
  const green = state.partners.find(p => p.id === 'green');
  green.dailyLimit = S.approvedToday(state, 'green') + 1000;
  const overDaily = confirmFor(state, 2000);
  assert.match(S.approveConfirm(state, 'p1', overDaily.id).review, /일일 승인 한도/);
  green.dailyLimit = 0;
  green.creditLimit = S.unsettledFor(state, 'green') + 500;
  const overCredit = confirmFor(state, 600);
  const result = S.approveConfirms(state, 'p1', [overCredit.id]);
  assert.deepEqual(result, { done: 0, review: 1 });
  assert.match(overCredit.review, /신용 한도/);
  assert.throws(() => S.updatePartner(state, 'a1', 'green', { divisor: 2, min: 2000, active: true, creditLimit: -1 }), /0 이상/);
  S.updatePartner(state, 'a1', 'green', { divisor: 2, min: 2000, active: true, creditLimit: 0 });
  assert.equal(green.creditLimit, 0);
  assert.equal(S.approveConfirm(state, 'p1', confirmFor(state, 600).id).status, 'approved', '한도를 풀면 바로 승인');
});

test('혜택 포인트: 기본은 쿠폰 전용(출금·선물 불가), 구매 시 충전 → 혜택 → 일반 순서로 사용', () => {
  const state = fresh();
  const bal = S.balances(state, 'u1');
  assert.ok(bal.bonus > 0, '샘플 회원은 출석·이벤트 포인트가 있다');
  assert.equal(bal.withdrawable, bal.available - bal.charged - bal.bonus);
  assert.throws(() => S.withdraw(state, 'u1', bal.withdrawable + 1), /혜택 포인트/);
  const [coupon] = S.order(state, 'u1', 'coffee');
  assert.equal(coupon.paid.charge + coupon.paid.bonus + coupon.paid.point, 4500);
  assert.equal(coupon.paid.charge, Math.min(bal.charged, 4500));
  assert.equal(S.balances(state, 'u1').withdrawable, bal.withdrawable, '쿠폰을 사도 출금 가능 포인트는 그대로');
  S.cancelCoupon(state, 'u1', coupon.id);
  assert.deepEqual(S.balances(state, 'u1'), bal, '쿠폰 취소 시 그대로 복원');
  S.updateSettings(state, 'a1', { rewardCashout: true });
  const open = S.balances(state, 'u1');
  assert.equal(open.bonus, 0);
  assert.equal(open.withdrawable, bal.withdrawable + bal.bonus, '설정을 켜면 혜택 포인트도 출금 가능');
});

test('출금 대기 시간: 확정 직후 포인트는 설정한 시간 동안 출금·선물 불가, 쇼핑은 가능', () => {
  const state = fresh();
  assert.throws(() => S.updateSettings(state, 'a1', { withdrawHoldHours: 1000 }), /0~720/);
  S.updateSettings(state, 'a1', { withdrawHoldHours: 24 });
  const before = S.balances(state, 'u1');
  const item = confirmFor(state, 20000);
  S.approveConfirm(state, 'a1', item.id);
  const after = S.balances(state, 'u1');
  assert.ok(after.available >= before.available + 20000);
  assert.ok(after.locked >= 20000 - 1 && after.withdrawable <= before.withdrawable + 1, '방금 확정된 포인트는 출금 대기');
  assert.throws(() => S.withdraw(state, 'u1', after.withdrawable + 1), /출금 대기 시간/);
  assert.ok(S.order(state, 'u1', 'gift30').length, '쇼핑은 가능');
  for (const row of state.transactions.filter(r => r.confirmId === item.id)) row.updated = new Date(Date.now() - 25 * 3600000).toISOString();
  assert.equal(S.balances(state, 'u1').locked, 0, '시간이 지나면 출금 가능');
});

test('이체 재시도 전 조회: 이미 송금됐으면 완료, 처리 중이면 대기, 조회 실패면 재시도 거부', () => {
  const state = fresh();
  state.settings.payoutMode = 'api';
  const make = () => { const row = S.withdraw(state, 'u1', 10000); S.update(state, 'a1', row.id, 'complete'); S.payoutResult(state, row.id, { ok: false, error: '응답 없음' }); return row; };
  const paid = make();
  assert.equal(S.retryPayout(state, 'a1', paid.id, { state: 'paid', ref: 'TK-9' }).retryOutcome, 'already_paid');
  assert.equal(paid.status, 'complete');
  assert.equal(paid.payout.status, 'paid');
  assert.equal(S.payoutQueue(state).some(r => r.id === paid.id), false, '다시 보내지 않는다');
  const busy = make();
  assert.equal(S.retryPayout(state, 'a1', busy.id, { state: 'accepted', ref: 'TK-10' }).retryOutcome, 'in_progress');
  assert.equal(busy.payout.status, 'sent');
  const unknown = make();
  assert.throws(() => S.retryPayout(state, 'a1', unknown.id, { state: 'unknown', error: 'timeout' }), /확인하지 못해/);
  assert.equal(unknown.payout.status, 'failed', '조회 실패 시 상태 그대로');
  assert.equal(S.retryPayout(state, 'a1', unknown.id, { state: 'failed' }).retryOutcome, 'requeued');
  assert.equal(unknown.payout.status, 'queued');
  assert.equal(S.retryPayout.length >= 3, true);
  assert.ok(!('retryOutcome' in unknown), '결과 표시는 원장에 저장하지 않는다');
});

test('웹훅 대기열: 처리 끝난 기록만 300건으로 줄이고 아직 보내지 못한 웹훅은 남긴다', () => {
  const state = fresh();
  state.webhooks = [];
  S.queueWebhook(state, 'green', 'points.confirm_requested', { confirmationId: 'KEEP' });
  for (let i = 0; i < 400; i++) { S.queueWebhook(state, 'green', 'ping', { i }); state.webhooks[0].status = 'delivered'; }
  assert.ok(state.webhooks.some(h => h.data.confirmationId === 'KEEP' && h.status === 'queued'), '오래된 미전송 웹훅도 보존');
  assert.ok(state.webhooks.filter(h => h.status === 'delivered').length <= 301);
  assert.ok(state.webhooks.length <= 302);
});

test('제휴사 허용 IP: 여러 개 등록·형식 검사·확인', () => {
  const state = fresh();
  S.updatePartner(state, 'a1', 'green', { divisor: 2, min: 2000, active: true, ip: '203.0.113.10, 203.0.113.11 2001:db8::1' });
  const green = state.partners.find(p => p.id === 'green');
  assert.equal(green.ip, '203.0.113.10,203.0.113.11,2001:db8::1');
  assert.ok(S.ipAllowed(green, '203.0.113.11'));
  assert.ok(S.ipAllowed(green, '::ffff:203.0.113.10'), 'IPv4 매핑 표기도 허용');
  assert.ok(!S.ipAllowed(green, '198.51.100.1'));
  assert.ok(S.ipAllowed({ ip: '' }, '198.51.100.1'), '등록하지 않으면 제한 없음');
  assert.throws(() => S.parseIpList('300.1.1.1'), /형식/);
  assert.throws(() => S.parseIpList('evil.example.com'), /형식/);
  assert.ok(!S.snapshot(state, S.account(state, 'a1')).partners.some(p => p.webhookSecret || p.apiKey), '관리자 화면에도 비밀키 없음');
  assert.ok(S.snapshot(state, S.account(state, 'p1')).partners.find(p => p.id === 'green').webhookSecret.startsWith('whsec_'), '자사 서명 키는 웹하드 관리자에게만');
  const before = green.webhookSecret;
  S.regenerateKey(state, 'p1');
  assert.notEqual(green.webhookSecret, before, '키 재발급 시 서명 키도 교체');
});

test('운영 모드: 2단계 인증을 켜지 않은 운영진은 인증 설정만 가능', () => {
  const state = fresh();
  const run = (op, payload = {}, demo = false) => dispatch(state, 'a1', op, payload, { demo });
  assert.throws(() => run('addAnnouncement', { title: '공지', body: '내용' }), error => error.need === 'totp' && error.status === 403);
  assert.doesNotThrow(() => run('addAnnouncement', { title: '공지', body: '내용' }, true), '데모 모드는 제외');
  assert.throws(() => run('setupTotp'), error => error.need !== 'totp', '인증 설정 기능은 막지 않는다 (여기서는 서버 환경이 아니라 다른 이유로 실패)');
  assert.throws(() => dispatch(state, 'p1', 'approveConfirm', { id: 'x' }, { demo: false }), error => error.need === 'totp');
  S.account(state, 'a1').totp = { enabled: true, secret: 'X' };
  assert.doesNotThrow(() => run('addAnnouncement', { title: '공지2', body: '내용' }));
  assert.doesNotThrow(() => dispatch(state, 'u1', 'attend', {}, { demo: false }), '일반 회원은 해당 없음');
  S.account(state, 'a1').totp = null;
  state.settings.requireStaffTotp = false;
  assert.doesNotThrow(() => run('addAnnouncement', { title: '공지3', body: '내용' }), '설정으로 끌 수 있다');
});
