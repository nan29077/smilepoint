import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from './state.js';
import { dispatch } from './actions.js';
import { providerConfig, pendingJobs, finishJob } from './provider-jobs.mjs';

const options = { demo: false, coupon: true, couponSkus: { coffee: 'COFFEE-01', market: 'GIFT-5000' } };
const buy = (db, productId) => dispatch(db, 'u1', 'order', { productId, quantity: 1 }, options)[0];
test('쿠폰·상품권 연결 키 분리, 계약 전 차단, 데모 격리', () => {
  const env = { VOUCHER_ENABLED: 'on', VOUCHER_CONNECTOR_TOKEN: 'v'.repeat(40), VOUCHER_PRODUCT_MAP: '{"coffee":"C1"}', ALIMTALK_ENABLED: 'on', ALIMTALK_CONNECTOR_TOKEN: 'a'.repeat(40) };
  assert.equal(providerConfig(env, false).skus.coffee, 'C1');
  assert.equal(providerConfig(env, true).voucher, '');
  assert.throws(() => providerConfig({ ...env, ALIMTALK_CONNECTOR_TOKEN: env.VOUCHER_CONNECTOR_TOKEN }, false));
  assert.throws(() => buy(S.freshState(), 'unmapped'), /연결된 상품/);
});
test('공급사 주문 재조회·재시작·중복 결과·취소와 잔액 복원', () => {
  let db = S.freshState();
  S.account(db, 'u1').notify.alimtalk = true;
  const before = S.balances(db, 'u1');
  const product = db.products.find(p => p.id === 'market');
  const stock = product.stock;
  const { id } = buy(db, 'market');
  assert.throws(() => S.revealCoupon(db, 'u1', id));
  const held = S.balances(db, 'u1');
  assert.equal(held.available, before.available - product.cost);
  db = JSON.parse(JSON.stringify(db));
  const jobs = pendingJobs(db, 'voucher');
  assert.deepEqual(jobs, [{ id, sku: 'GIFT-5000', operation: 'issue' }]);
  assert.deepEqual(pendingJobs(db, 'voucher'), jobs);
  const issued = { id, operation: 'issue', result: 'issued', code: 'GIFT-1234', expires: '2099-01-01' };
  assert.throws(() => finishJob(db, 'voucher', { ...issued, code: '' }));
  finishJob(db, 'voucher', issued);
  finishJob(db, 'voucher', issued);
  const alerts = pendingJobs(db, 'alimtalk');
  assert.deepEqual(alerts, [{ id, operation: 'voucher_issued', recipientId: 'u1' }]);
  S.account(db, 'u1').notify.alimtalk = false;
  assert.deepEqual(pendingJobs(db, 'alimtalk'), []);
  finishJob(db, 'alimtalk', { id, operation: 'voucher_issued', result: 'sent' });
  assert.equal(S.cancelCoupon(db, 'u1', id).status, 'pending');
  assert.throws(() => S.revealCoupon(db, 'u1', id));
  assert.equal(S.balances(db, 'u1').available, held.available);
  assert.equal(pendingJobs(db, 'voucher')[0].operation, 'cancel');
  const cancel = { id, operation: 'cancel', result: 'canceled' };
  finishJob(db, 'voucher', cancel);
  finishJob(db, 'voucher', cancel);
  finishJob(db, 'voucher', issued);
  assert.deepEqual(S.balances(db, 'u1'), before);
  assert.equal(db.products.find(p => p.id === 'market').stock, stock);
});
test('발행 불가 확정 시에만 재고·잔액 복원, 결과 충돌 거절', () => {
  const db = S.freshState();
  const before = S.balances(db, 'u1');
  const { id } = buy(db, 'coffee');
  assert.throws(() => finishJob(db, 'voucher', { id, operation: 'issue', result: 'timeout' }));
  finishJob(db, 'voucher', { id, operation: 'issue', result: 'not_issued' });
  assert.deepEqual(S.balances(db, 'u1'), before);
  assert.throws(() => finishJob(db, 'voucher', { id, operation: 'issue', result: 'issued' }));
  assert.deepEqual(pendingJobs(db, 'alimtalk'), []);
});

test('세 웹하드에서 같은 거래번호를 보내도 업체별로 한 번만 적립한다', () => {
  const db = S.freshState();
  const member = S.account(db, 'u1');
  const partners = db.partners.slice(0, 3);
  assert.equal(partners.length, 3);
  for (const [index, partner] of partners.entries()) {
    partner.active = true;
    const loginId = 'partner-member-' + index;
    member.links[partner.id] = { loginId, verified: true };
    const transfer = { transferId: 'SHARED-ORDER', member: loginId, source: 2000, points: 1000 };
    S.transferIn(db, partner.id, transfer);
    assert.equal(S.transferIn(db, partner.id, transfer).duplicate, true);
  }
  const rows = db.transactions.filter(row => row.transferId === 'SHARED-ORDER');
  assert.equal(rows.length, 3);
  assert.equal(new Set(rows.map(row => row.partner)).size, 3);
});
