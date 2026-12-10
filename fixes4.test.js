// 5차 점검에서 찾은 문제의 재발 방지 테스트
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, dispatch } from './actions.js';
import { pendingJobs } from './provider-jobs.mjs';
import * as S from './state.js';

const fresh = () => S.normalize(S.freshState(), true);
const terms = { terms: true, privacy: true, age: true };
const join = (state, email, name = '새회원') => S.signup(state, { name, email, password: 'abcd1234', confirm: 'abcd1234', ...terms });

// ───────── 1. 웹하드 전환 재전송 (일부 확정 뒤) ─────────
test('전환 재전송: 일부만 확정해 행이 나뉜 뒤에도 같은 거래번호·금액이면 중복으로 답한다', () => {
  const state = fresh();
  const member = S.account(state, 'u1').links.green.loginId;
  const input = { transferId: 'T-PART-1', member, source: 10000, points: 5000 };
  assert.equal(S.transferIn(state, 'green', input).duplicate, false);
  // 가장 최근 전환의 일부(2,000 P)만 미확정으로 남도록 확정한다 → 이 전환이 두 행으로 나뉜다
  S.requestConfirm(state, 'u1', 'green', S.unconfirmedFor(state, 'u1', 'green') - 2000);
  const rows = state.transactions.filter(row => row.transferId === 'T-PART-1');
  assert.equal(rows.length, 2, '일부 확정으로 행이 나뉜다');
  const again = S.transferIn(state, 'green', input);
  assert.equal(again.duplicate, true, '웹하드의 재전송을 충돌로 거절하지 않는다');
  assert.deepEqual([again.transfer.source, again.transfer.points, again.transfer.unconfirmed, again.transfer.confirming], [10000, 5000, 2000, 3000]);
  assert.equal(state.transactions.filter(row => row.transferId === 'T-PART-1').reduce((sum, row) => sum + row.points, 0), 5000, '다시 적립하지 않는다');
  // 금액이나 회원이 다르면 여전히 충돌로 알린다
  assert.throws(() => S.transferIn(state, 'green', { ...input, points: 4000 }), error => error.code === 'transfer_conflict' && error.status === 409);
  assert.throws(() => S.transferIn(state, 'green', { ...input, member: 'someone_else' }), error => error.code === 'transfer_conflict');
});

// ───────── 2. 제휴사 내부 정책 노출 ─────────
test('화면 데이터: 제휴사 심사 기준·한도·정산 조건은 최고 관리자와 해당 제휴사 담당자에게만 보낸다', () => {
  const state = fresh();
  const hidden = ['dailyLimit', 'reviewOver', 'creditLimit', 'signedRequests', 'demoAutoApprove', 'settleCycle', 'settleDue', 'apiKey', 'webhookSecret', 'webhook', 'ip'];
  const leaked = partner => hidden.filter(key => key in partner);
  for (const viewer of [null, S.account(state, 'u1')]) {
    for (const partner of S.snapshot(state, viewer).partners) assert.deepEqual(leaked(partner), [], `${viewer ? '회원' : '방문자'}에게 ${partner.name} 내부 정책이 보이면 안 된다`);
  }
  const manager = S.account(state, 'p1');
  const forPartner = S.snapshot(state, manager).partners;
  const own = forPartner.find(partner => partner.id === manager.partnerId);
  assert.ok('reviewOver' in own && 'dailyLimit' in own && 'settleCycle' in own, '자사 정책은 담당자가 볼 수 있다');
  for (const other of forPartner.filter(partner => partner.id !== manager.partnerId)) assert.deepEqual(leaked(other), [], '다른 제휴사의 정책은 보이지 않는다');
  const forAdmin = S.snapshot(state, S.account(state, 'a1')).partners[0];
  assert.ok('reviewOver' in forAdmin && 'creditLimit' in forAdmin && !('apiKey' in forAdmin) && !('webhookSecret' in forAdmin));
  // 회원 화면에 필요한 값은 그대로 간다
  const shown = S.snapshot(state, null).partners[0];
  for (const key of ['id', 'name', 'divisor', 'min', 'active', 'flow', 'approval']) assert.ok(key in shown, key);
});

test('제휴사 등록 결과에 API 키·웹훅 서명 키가 섞여 나가지 않는다', () => {
  const state = fresh();
  const result = clean(dispatch(state, 'a1', 'createPartner', { name: '새웹하드', divisor: 2, min: 2000 }));
  assert.equal(result.name, '새웹하드');
  assert.ok(!('apiKey' in result) && !('webhookSecret' in result));
});

// ───────── 3. 회원 탈퇴 ─────────
test('탈퇴: 결제 승인 확인 중인 충전이 있으면 미루고, 결제하지 않은 대기 충전은 닫는다', () => {
  const state = fresh();
  const member = join(state, 'leave@example.com');
  const waiting = S.startCharge(state, member.id, 10000, 'card');
  S.chargePaymentKey(state, waiting.id, 'pay_key_1', '토스페이먼츠');
  assert.throws(() => S.deleteAccount(state, member.id, { password: 'abcd1234' }), /결제 승인 결과를 확인/);
  assert.equal(S.account(state, member.id).status, 'active');
  S.failCharge(state, waiting.id, '테스트');
  const idle = S.startCharge(state, member.id, 5000, 'card'); // 결제창만 띄우고 결제하지 않은 충전
  S.deleteAccount(state, member.id, { password: 'abcd1234' });
  assert.equal(S.account(state, member.id).status, 'deleted');
  assert.equal(idle.status, 'canceled', '결제 대기 충전은 탈퇴와 함께 닫힌다');
  assert.throws(() => S.completeCharge(state, idle.id, {}), /결제 대기 중인 충전을 찾을 수 없습니다/);
});

test('탈퇴: 인증 요청과 발송 대기 메일에 남은 이메일도 파기한다', () => {
  const state = fresh();
  const member = join(state, 'purge@example.com');
  member.emailVerified = true;
  S.notify(state, member.id, '알림 메일 테스트');
  assert.ok(state.mailQueue.some(item => item.to === 'purge@example.com'));
  S.log(state, member.id, '이메일 인증', member.email, '인증 링크 사용');
  member.emailVerified = false;
  S.requestEmailVerify(state, member.id);
  assert.ok(state.verifies.some(item => item.accountId === member.id));
  S.deleteAccount(state, member.id, { password: 'abcd1234' });
  assert.ok(!JSON.stringify(state.mailQueue).includes('purge@example.com'), '발송 대기 메일 파기');
  assert.ok(!state.verifies.some(item => item.accountId === member.id), '인증 요청 파기');
  assert.ok(!JSON.stringify(state.accounts).includes('purge@example.com'));
  assert.ok(!JSON.stringify(state.audit).includes('purge@example.com'), '감사 기록의 이메일은 회원 번호로 바뀐다');
  assert.ok(!state.notifications.some(item => item.to === member.id), '탈퇴 회원의 알림함 삭제');
});

// ───────── 4. 알림 메일은 확인된 주소로만 ─────────
test('알림 메일: 이메일 인증 전에는 쌓지 않고, 인증하면 쌓는다', () => {
  const state = fresh();
  state.mailQueue = [];
  const member = join(state, 'notyet@example.com');
  assert.equal(state.mailQueue.filter(item => item.to === 'notyet@example.com').length, 0, '가입 직후(미인증)에는 알림 메일 없음');
  const { token } = S.requestEmailVerify(state, member.id);
  S.verifyEmail(state, token);
  assert.ok(state.mailQueue.some(item => item.to === 'notyet@example.com' && /이메일 인증이 완료/.test(item.text)));
  // 기존 회원(인증 여부 값이 없는 예전 데이터)은 그대로 받는다
  S.notify(state, 'u1', '기존 회원 알림');
  assert.ok(state.mailQueue.some(item => item.to === S.account(state, 'u1').email));
});

// ───────── 5. 공급사 작업 목록 순서 ─────────
test('공급사 작업 목록: 거래번호가 SP-9999에서 SP-10000으로 넘어가도 순서와 이어받기가 맞다', () => {
  const state = fresh();
  state.seq = 9997;
  const rows = [1, 2, 3, 4].flatMap(() => S.order(state, 'u1', 'coffee', 1, 'SKU-COFFEE'));
  assert.deepEqual(rows.map(row => row.id), ['SP-9998', 'SP-9999', 'SP-10000', 'SP-10001']);
  assert.deepEqual(pendingJobs(state, 'voucher').map(job => job.id), ['SP-9998', 'SP-9999', 'SP-10000', 'SP-10001'], '숫자 순서');
  assert.deepEqual(pendingJobs(state, 'voucher', 'SP-9999').map(job => job.id), ['SP-10000', 'SP-10001'], '자릿수가 늘어난 새 작업을 빠뜨리지 않는다');
  assert.deepEqual(pendingJobs(state, 'voucher', 'SP-10000').map(job => job.id), ['SP-10001']);
});

// ───────── 6. 점검 중 가입 ─────────
test('점검 중에는 이메일·소셜 모두 새로 가입할 수 없고, 기존 소셜 회원 로그인은 된다', () => {
  const state = fresh();
  const existing = S.socialLogin(state, 'kakao', { id: 'k-old', name: '기존회원' }, new Date(), terms);
  state.settings.maintenance = true;
  assert.throws(() => dispatch(state, null, 'signup', { name: '점검가입', email: 'm1@example.com', password: 'abcd1234', confirm: 'abcd1234', ...terms }), /점검 중/);
  assert.throws(() => S.socialLogin(state, 'kakao', { id: 'k-new', name: '새회원' }, new Date(), terms), /점검 중/);
  assert.equal(S.socialLogin(state, 'kakao', { id: 'k-old' }, new Date(), terms).id, existing.id);
});
