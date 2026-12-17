// 9차 점검에서 고친 내용·추가한 기능의 재발 방지 테스트
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatch } from './actions.js';
import * as S from './state.js';

const fresh = () => S.normalize(S.freshState(), false);
let seq = 0;
function member(state) {
  const created = S.signup(state, { name: '이벤트회원', email: `ev${state.accounts.length}@example.com`, password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
  state.session = null;
  const sent = S.linkPartner(state, created.id, 'cloud', 'ev' + state.accounts.length);
  S.confirmLink(state, created.id, 'cloud', sent.code);
  return created.id;
}
const transfer = (state, id, points) => S.transferIn(state, 'cloud', { transferId: 'EV' + ++seq, member: S.account(state, id).links.cloud.loginId, source: points, points });

// ───────── 1. 교환 회수 시 이벤트 추가 적립도 회수 ─────────
test('이벤트: 교환을 회수하면 그 교환으로 받은 추가 적립도 회수한다 (일부 회수는 몫만큼, 모두 회수하면 전액)', () => {
  const state = fresh();
  S.createEvent(state, 'a1', { partner: 'cloud', rate: 10, until: S.dayAdd(S.kstDay(), 7) });
  const id = member(state);
  transfer(state, id, 33333);
  transfer(state, id, 22222);
  const confirm = S.requestConfirm(state, id, 'cloud', 55555);
  S.approveConfirm(state, 'a1', confirm.id);
  const reward = state.transactions.find(row => row.type === 'reward' && row.event && row.userId === id);
  assert.equal(reward.points, 5555, '두 전환을 묶어 10% 추가 적립');
  assert.deepEqual(reward.refs.length, 2, '근거 교환을 기록한다');
  const [first, second] = reward.refs.map(rowId => state.transactions.find(row => row.id === rowId));
  const before = S.balances(state, id).available;
  S.reverseExchange(state, 'a1', first.id, '판매 취소');
  const claw1 = state.transactions.filter(row => row.type === 'reversal' && row.ref === reward.id);
  assert.equal(claw1.length, 1);
  assert.equal(claw1[0].points, Math.floor(first.points * 10 / 100), '회수된 교환 몫만큼');
  assert.equal(S.balances(state, id).available, before - first.points - claw1[0].points);
  S.reverseExchange(state, 'a1', second.id, '판매 취소');
  const total = state.transactions.filter(row => row.type === 'reversal' && row.ref === reward.id).reduce((sum, row) => sum + row.points, 0);
  assert.equal(total, reward.points, '근거 교환이 모두 회수되면 남은 끝수까지 전액');
  assert.ok(state.notifications.some(item => item.to === id && /추가 적립 .* 함께 회수/.test(item.text)));
  assert.deepEqual(S.ledgerCheck(state), []);
});

test('이벤트 추가 적립 회수는 혜택 포인트에서 먼저 뺀다', () => {
  assert.deepEqual(S.deductionSplit({ available: 10000, charged: 2000, bonus: 3000 }, 4000, true), { charge: 0, bonus: 3000, point: 1000 });
  assert.deepEqual(S.deductionSplit({ available: 10000, charged: 2000, bonus: 3000 }, 4000), { charge: 0, bonus: 0, point: 4000 }, '일반 차감은 기존대로 일반 포인트부터');
  assert.deepEqual(S.deductionSplit({ available: 1000, charged: 1000, bonus: 0 }, 3000, true), { charge: 1000, bonus: 0, point: 2000 }, '모자라면 충전, 그래도 모자라면 마이너스');
});

test('근거를 기록하지 않은 예전 이벤트 적립은 회수하지 않는다', () => {
  const state = fresh();
  S.createEvent(state, 'a1', { partner: 'cloud', rate: 10, until: S.dayAdd(S.kstDay(), 7) });
  const id = member(state);
  transfer(state, id, 10000);
  S.approveConfirm(state, 'a1', S.requestConfirm(state, id, 'cloud', 10000).id);
  const reward = state.transactions.find(row => row.type === 'reward' && row.event && row.userId === id);
  delete reward.refs;
  S.reverseExchange(state, 'a1', state.transactions.find(row => row.type === 'exchange' && row.userId === id).id, '판매 취소');
  assert.equal(state.transactions.filter(row => row.type === 'reversal' && row.ref === reward.id).length, 0);
});

// ───────── 2. 원장 점검 ─────────
test('원장 점검: 정상 데이터는 0건, 깨진 데이터는 종류별로 잡는다', () => {
  const state = S.normalize(S.freshState(), true);
  assert.deepEqual(S.ledgerCheck(state), []);
  const broken = structuredClone(state);
  const withdrawal = broken.transactions.find(row => row.type === 'withdrawal');
  Object.assign(withdrawal, { status: 'processing' }); delete withdrawal.payout;
  const exchange = broken.transactions.find(row => row.type === 'exchange' && row.status === 'complete');
  exchange.settled = 'ST-none';
  broken.transactions.push({ ...exchange, settled: undefined });                         // 같은 거래번호
  broken.products[0].stock = -1;
  broken.statements.push({ id: 'ST-x', partner: 'green', from: '2020-01-01', to: '2020-01-31', gross: 100, deduct: 0, points: 50, count: 0, status: 'paid' });
  const deleted = broken.accounts.find(item => item.role === 'user');
  Object.assign(deleted, { status: 'deleted', bank: { bank: '국민은행' } });
  const codes = new Set(S.ledgerCheck(broken).map(item => item.code));
  for (const code of ['payout_missing', 'statement_ref', 'duplicate_id', 'stock', 'statement_math', 'deleted_private']) assert.ok(codes.has(code), code);
});

test('원장 점검 실행: 결과를 남기고, 건수가 바뀔 때만 운영팀에 알리며, 최고 관리자만 실행할 수 있다', () => {
  const state = S.normalize(S.freshState(), true);
  const notes = () => state.notifications.filter(item => item.to === 'admin' && /원장 점검/.test(item.text)).length;
  const clean = dispatch(state, 'a1', 'ledgerCheck', {});
  assert.deepEqual([clean.count, notes()], [0, 0]);
  assert.ok(state.audit.some(item => item.action === '원장 점검'));
  state.products[0].stock = -2;
  assert.equal(S.runLedgerCheck(state).count, 1);
  assert.equal(notes(), 1);
  S.runLedgerCheck(state);
  assert.equal(notes(), 1, '같은 결과면 다시 알리지 않는다');
  assert.ok(S.snapshot(state, S.account(state, 'a1')).ledgerCheck.count === 1);
  assert.equal(S.snapshot(state, S.account(state, 'u1')).ledgerCheck, undefined, '회원에게는 보내지 않는다');
  for (const actor of ['u1', 'p1']) assert.throws(() => dispatch(state, actor, 'ledgerCheck', {}), error => error.status === 403);
});
