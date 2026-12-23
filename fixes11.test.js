// 11차 점검: 호출 방식(포인트리 호환 규격) 보완 — 통지 범위, 연동 방식 변경 제한, 원장 점검, 수수료 안내·집계
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatch } from './actions.js';
import * as S from './state.js';
import { runFuzz } from './tools/fuzz.mjs';

function setup({ autoApprove = true } = {}) {
  const state = S.normalize(S.freshState(), false);
  state.settings.mockWebhardBalance = false;
  state.settings.signupBonus = 0;
  const partner = S.createPartner(state, 'a1', { name: '포인트디스크', divisor: 2, min: 2000 });
  S.updatePartner(state, 'a1', partner.id, { divisor: 2, min: 2000, active: true, flow: 'call', adapter: 'pointree', callUrl: 'https://wh.example.com/point.php', feeRate: 50, autoApprove });
  const created = S.signup(state, { name: '호출회원', email: 'call@example.com', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
  state.session = null;
  const started = S.callLinkStart(state, created.id, partner.id, 'seller01');
  S.callLinkFinish(state, created.id, partner.id, started.loginId, 100000);
  return { state, pid: partner.id, uid: created.id };
}
function exchange(state, uid, pid, amount) {
  const attempt = S.callExchangeStart(state, uid, pid, amount);
  return { attempt, row: S.callExchangeFinish(state, attempt.id, { result: 'ok', balance: 50000 }).row };
}
const events = (state, pid) => (state.webhooks ?? []).filter(item => item.partner === pid).map(item => item.event);
const codes = state => S.ledgerCheck(state).map(item => item.code);

test('호출 방식 웹하드에는 상태 통지만 쌓는다 (사용 요청·승인 결과·회수·정산 웹훅은 보내지 않는다)', () => {
  const { state, pid, uid } = setup({ autoApprove: false });
  const { row } = exchange(state, uid, pid, 8000);
  const ask = S.requestConfirm(state, uid, pid, 4000);
  S.rejectConfirm(state, 'a1', ask.id, '확인 필요');           // 운영팀 거절 → 표준 규격이면 points.confirm_rejected
  const again = S.requestConfirm(state, uid, pid, 4000);
  S.approveConfirm(state, 'a1', again.id);                      // 운영팀 승인 → 표준 규격이면 points.confirm_approved
  S.reverseExchange(state, 'a1', row.id, '판매 취소');          // 회수 → 표준 규격이면 exchange.reversed
  S.queueWebhook(state, pid, 'settlement.issued', { id: 'ST-1' });
  S.queueWebhook(state, pid, 'ping', {});
  assert.deepEqual(events(state, pid).reverse(), ['transfer.approved', 'transfer.completed']);
  // 표준 규격 웹하드는 그대로 받는다
  S.queueWebhook(state, 'cloud', 'settlement.issued', { id: 'ST-2' });
  assert.ok(events(state, 'cloud').includes('settlement.issued'));
});
test('호출 방식: 사용 요청 재전송은 안내 문구로 막는다', () => {
  const { state, pid, uid } = setup({ autoApprove: false });
  exchange(state, uid, pid, 8000);
  const ask = S.requestConfirm(state, uid, pid, 4000);
  assert.throws(() => S.resendConfirm(state, 'a1', ask.id), /사용 요청을 보내지 않는 연동 방식/);
  assert.equal(ask.resent, undefined);
});
test('호출 방식: 확정 전 전환이나 확인 중인 신청이 있으면 연동 방식을 바꿀 수 없다', () => {
  const { state, pid, uid } = setup();
  const base = { divisor: 2, min: 2000, active: true };
  const { attempt } = exchange(state, uid, pid, 8000);
  assert.throws(() => S.updatePartner(state, 'a1', pid, { ...base, flow: 'push' }), /연동 방식을 바꿀 수 없습니다/);
  S.updatePartner(state, 'a1', pid, { ...base, flow: 'call', feeRate: 40 });   // 같은 방식 안에서의 설정 변경은 된다
  S.requestConfirm(state, uid, pid, 4000);                                     // 모두 확정
  const lost = S.callExchangeStart(state, uid, pid, 4000);
  S.callExchangeFinish(state, lost.id, { result: 'unknown' });
  assert.throws(() => S.updatePartner(state, 'a1', pid, { ...base, flow: 'push' }), /연동 방식을 바꿀 수 없습니다/, '결과를 모르는 신청이 남아 있음');
  S.resolveCallAttempt(state, 'a1', lost.id, 'void', '웹하드 확인: 차감 없음');
  S.updatePartner(state, 'a1', pid, { ...base, flow: 'push' });
  assert.equal(state.partners.find(item => item.id === pid).flow, 'push');
  assert.equal(attempt.status, 'done');
});
test('호출 방식: 최소 신청 금액은 교환 비율의 배수가 아니어도 된다 (다른 방식은 그대로 배수여야 함)', () => {
  const { state, pid } = setup();
  S.updatePartner(state, 'a1', pid, { divisor: 2, min: 2501, active: true });
  assert.equal(state.partners.find(item => item.id === pid).min, 2501);
  assert.throws(() => S.updatePartner(state, 'a1', pid, { divisor: 2, min: 0, active: true }), /1 P 이상/);
  assert.throws(() => S.updatePartner(state, 'a1', 'green', { divisor: 2, min: 2501, active: true }), /교환 비율의 배수/);
});

// ───────── 원장 점검 ─────────
test('원장 점검: 정상 흐름(적립·일부 확정·되돌리기·응답 없음)에서는 아무것도 잡지 않는다', () => {
  const { state, pid, uid } = setup();
  exchange(state, uid, pid, 8000);
  S.requestConfirm(state, uid, pid, 1000);
  const two = exchange(state, uid, pid, 6000);
  S.cancelMyTransfer(state, uid, pid, two.attempt.id);
  const lost = S.callExchangeStart(state, uid, pid, 4000);
  S.callExchangeFinish(state, lost.id, { result: 'unknown' });
  const refused = S.callExchangeStart;
  assert.deepEqual(codes(state), []);
  S.resolveCallAttempt(state, 'a1', lost.id, 'credit', '웹하드 확인: 차감됨');
  const no = refused(state, uid, pid, 4000);
  S.callExchangeFinish(state, no.id, { result: 'refused', code: '04', message: '부족' });
  assert.deepEqual(codes(state), []);
});
test('원장 점검: 전환 신청과 원장이 어긋나거나 웹하드 통지가 빠지면 잡아낸다', () => {
  const fresh = () => { const s = setup(); const done = exchange(s.state, s.uid, s.pid, 8000); return { ...s, ...done }; };
  let c = fresh();
  c.row.points += 1;
  assert.ok(codes(c.state).includes('call_attempt'), '금액 불일치');
  c = fresh();
  c.state.transactions = c.state.transactions.filter(item => item.id !== c.row.id);
  assert.ok(codes(c.state).includes('call_attempt'), '적립 완료인데 원장 없음');
  c = fresh();
  c.state.callAttempts = [];
  assert.ok(codes(c.state).includes('call_attempt'), '원장만 있고 신청 기록 없음');
  c = fresh();
  c.attempt.status = 'voided';
  assert.ok(codes(c.state).includes('call_attempt'), '닫힌 신청에 원장이 있음');
  c = fresh();
  S.requestConfirm(c.state, c.uid, c.pid, 4000);
  assert.deepEqual(codes(c.state), []);
  delete c.attempt.queued.Y;
  assert.ok(codes(c.state).includes('call_notice'), '모두 확정됐는데 교환완료 통지 없음');
  delete c.attempt.queued.S;
  assert.equal(codes(c.state).filter(code => code === 'call_notice').length, 2);
  // 시간 기준 알림: 하루 넘게 결과를 모르는 신청, 10분 넘게 호출 중인 신청
  c = setup();
  const lost = S.callExchangeStart(c.state, c.uid, c.pid, 4000);
  lost.date = new Date(Date.now() - 11 * 60000).toISOString();
  assert.ok(codes(c.state).includes('call_stuck'));
  S.callExchangeFinish(c.state, lost.id, { result: 'unknown' });
  assert.deepEqual(codes(c.state), [], '방금 결과 불명이 된 신청은 아직 알리지 않는다');
  lost.updated = new Date(Date.now() - 25 * 3600000).toISOString();
  assert.ok(codes(c.state).includes('call_stuck'));
});
test('원장 점검: 선물 수수료가 보낸 금액 이상이면 잡아낸다', () => {
  const state = S.normalize(S.freshState(), true);
  S.updateSettings(state, 'a1', { giftFeeRate: 10 });
  const sender = state.accounts.find(item => item.role === 'user' && S.balances(state, item.id).withdrawable >= 20000 && state.transactions.some(row => row.userId === item.id && row.type === 'exchange' && row.status === 'complete'));
  const receiver = state.accounts.find(item => item.role === 'user' && item.id !== sender.id && item.status === 'active');
  const row = S.gift(state, sender.id, receiver.email, 3000);
  assert.deepEqual(codes(state), []);
  row.fee = row.points;
  assert.ok(codes(state).includes('gift_fee'));
});

// ───────── 수수료 ─────────
test('개별 수수료 알림은 바뀐 뒤 실제로 적용되는 수수료율을 알려 준다', () => {
  const state = S.normalize(S.freshState(), true);
  const last = () => state.notifications.find(item => item.to === 'u1' && /수수료 안내/.test(item.text))?.text;
  S.setMemberFees(state, 'a1', 'u1', { withdraw: 2.2 });
  assert.match(last(), /출금 수수료 2\.2%가 적용됩니다/);
  S.setMemberFees(state, 'a1', 'u1', { withdraw: '', gift: 3 });
  assert.match(last(), /출금 수수료 5\.5% · 선물 수수료 3%가 적용됩니다/, '비우면 전체 설정 값으로 안내');
});
test('호출 방식 전환은 화면에서 직접 등록할 수 없고, 점검 모드에서는 연결·신청·되돌리기를 막는다', () => {
  const { state, pid, uid } = setup();
  const { attempt } = exchange(state, uid, pid, 8000);
  state.settings.maintenance = true;
  for (const [op, payload] of [['callLink', { partnerId: pid, loginId: 'x1', password: 'p' }], ['callBalance', { partnerId: pid, password: 'p' }], ['callExchange', { partnerId: pid, amount: 4000, password: 'p' }], ['cancelMyTransfer', { partnerId: pid, transferId: attempt.id }]]) {
    assert.throws(() => dispatch(state, uid, op, payload, { demo: false, callLive: () => true }), /점검 중/, op);
  }
  state.settings.maintenance = false;
  // 권한: 회원은 남의 수수료·전환 신청 결과를 바꿀 수 없다
  assert.throws(() => dispatch(state, uid, 'setMemberFees', { userId: uid, withdraw: 0 }, { demo: false }), /권한/);
  assert.throws(() => dispatch(state, uid, 'resolveCallAttempt', { id: attempt.id, outcome: 'void', note: 'x' }, { demo: false }), /권한/);
});

// ───────── 무작위 업무 시뮬레이션: 호출 방식·수수료를 섞어도 양쪽 장부가 맞는다 ─────────
test('무작위 업무 시뮬레이션: 호출 방식 전환·응답 없음·되돌리기·개별 수수료를 섞어도 불변식이 유지된다', () => {
  for (const seed of [4, 19]) {
    const { failures, state } = runFuzz(seed, 900);
    assert.deepEqual(failures.map(item => item.problems[0]), [], `시드 ${seed}`);
    assert.ok((state.callAttempts ?? []).length > 5, '호출 방식 전환이 실제로 섞였는지');
  }
});
