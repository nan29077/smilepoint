// 17차 점검에서 고친 내용: 인증 중 계좌 교체, 신청 방식 신용 한도, 회원에게 보이던 심사 기준, 알림톡 스위치, 입력 상한, 탈퇴 기록, 많은 거래에서의 속도
import assert from 'node:assert/strict';
import test from 'node:test';
import { clean } from './actions.js';
import * as S from './state.js';
import { adminPage } from './views/admin.js';
import { partnerPage } from './views/partner.js';

const fresh = () => { const state = S.freshState(); S.normalize(state, true); state.server = { demo: true }; return state; };
// 신청 방식(pull) 웹하드에 교환을 신청한 상태
function pullExchange(state, policy, points = 50000) {
  const partner = state.partners[0];
  Object.assign(partner, { flow: 'pull', reviewOver: 0, dailyLimit: 0, creditLimit: 0, ...policy });
  S.account(state, 'u1').links[partner.id] = { loginId: 'zz_test', verified: true };
  state.webhardBalances[S.ledgerKey(partner.id, 'zz_test')] = 10000000;
  const manager = state.accounts.find(item => item.role === 'partner' && item.partnerId === partner.id);
  return { partner, manager, row: S.exchange(state, 'u1', partner.id, partner.divisor * points) };
}

test('계좌 인증을 기다리는 사이 이전 계좌로 신청한 출금이 있으면, 끝날 때까지 계좌를 바꾸지 않는다', () => {
  const state = fresh();
  state.settings.payoutMode = 'manual';
  const member = S.account(state, 'u1');
  S.adjust(state, 'a1', 'u1', 100000, '점검');
  const old = { ...member.bank };
  const { code } = S.setBank(state, 'u1', { bank: '신한은행', number: '99998888777766', holder: member.name });
  const row = S.withdraw(state, 'u1', 10000);
  assert.throws(() => S.confirmBank(state, 'u1', code), /이전 계좌로 신청한 출금/);
  assert.throws(() => S.approveBank(state, 'a1', 'u1'), /이전 계좌로 신청한 출금/);
  assert.equal(S.payoutAccount(state, 'a1', row.id).number, old.number);
  S.update(state, 'a1', row.id, 'complete');
  S.confirmBank(state, 'u1', code);
  assert.equal(member.bank.number, '99998888777766');
});

test('신청 방식 웹하드의 승인도 신용 한도를 넘으면 최고 관리자 2차 승인으로 넘어간다', () => {
  const state = fresh();
  const { partner, manager, row } = pullExchange(state, { creditLimit: 1000 });
  S.update(state, manager.id, row.id, 'complete');
  assert.equal(row.status, 'pending');
  assert.match(row.review, /신용 한도/);
  S.update(state, 'a1', row.id, 'complete');
  assert.equal(row.status, 'complete');
  const open = fresh();
  const free = pullExchange(open, {});
  S.update(open, free.manager.id, free.row.id, 'complete');
  assert.equal(free.row.status, 'complete');
  assert.ok(partner.creditLimit);
});

test('회원에게는 2차 승인 사유(제휴사별 심사 기준)와 처리한 운영진을 보내지 않는다', () => {
  const state = fresh();
  const { manager, row } = pullExchange(state, { reviewOver: 100 });
  S.update(state, manager.id, row.id, 'complete');
  assert.match(row.review, /고액/);
  const member = S.account(state, 'u1');
  const mine = S.snapshot(state, member).transactions.find(item => item.id === row.id);
  assert.equal(mine.partnerApproved, true);
  assert.equal('review' in mine, false);
  const confirm = { id: 'CF-1', userId: 'u1', partner: 'green', transfers: [], rows: [], points: 1, status: 'pending', review: '고액(100 P 초과)', partnerApproved: { by: 'p1' }, by: 'p1' };
  state.confirmations.unshift(confirm);
  for (const seen of [S.snapshot(state, member).confirmations[0], clean(confirm, 'user')]) {
    assert.deepEqual([seen.partnerApproved, 'review' in seen, 'by' in seen], [true, false, false]);
  }
  assert.equal(clean(confirm, 'admin').review, confirm.review);
});

test('휴대폰 번호를 지우면 알림톡 스위치도 꺼진다', () => {
  const state = fresh();
  S.updateProfile(state, 'u1', { phone: '010-1234-5678' });
  S.updateProfile(state, 'u1', { notify: { alimtalk: true } });
  S.updateProfile(state, 'u1', { phone: '010-9999-5678' });
  assert.equal(S.account(state, 'u1').notify.alimtalk, true);
  S.updateProfile(state, 'u1', { phone: '02-123-4567' });
  assert.equal(S.account(state, 'u1').notify.alimtalk, false);
});

test('너무 긴 이메일과 지나치게 큰 최소 금액은 받지 않는다', () => {
  const state = fresh();
  const form = { name: '홍길동', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true };
  assert.throws(() => S.signup(state, { ...form, email: 'a'.repeat(300) + '@test.com' }), /이메일/);
  assert.ok(S.signup(state, { ...form, email: 'a'.repeat(60) + '@test.com' }));
  assert.throws(() => S.createPartner(state, 'a1', { name: '새 제휴사', divisor: 2, min: 20000000 }), /최소 금액/);
});

test('마이너스 잔액으로 탈퇴하면 감사 기록과 운영팀 알림에 남는다', () => {
  const state = fresh();
  const member = S.signup(state, { name: '홍길동', email: 'minus@test.com', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
  state.transactions.unshift({ id: 'X-1', userId: member.id, type: 'reversal', points: 5000, status: 'complete', date: new Date().toISOString() });
  S.deleteAccount(state, member.id, { password: 'abcd1234' });
  assert.match(state.audit[0].detail, /마이너스 잔액 -5,000 P/);
  assert.ok(state.notifications.some(item => item.to === 'admin' && /마이너스 잔액/.test(item.text)));
});

test('한국 날짜 계산은 자정·연말·윤일 경계에서 형식기와 같다', () => {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' });
  for (const at of ['2026-12-31T14:59:59.999Z', '2026-12-31T15:00:00.000Z', '2028-02-28T15:00:00Z', '2028-02-29T14:59:59Z', '2027-06-15T03:00:00+09:00']) assert.equal(S.kstDay(at), format.format(new Date(at)), at);
  for (let i = 0; i < 2000; i++) { const at = Date.UTC(2000, 0, 1) + i * 5.03 * 86400000; assert.equal(S.kstDay(at), format.format(new Date(at))); }
  assert.throws(() => S.kstDay('없는 날짜'), RangeError);
});

test('회원별로 나눠 계산한 잔액·등급은 전체 원장으로 계산한 값과 같고, 많은 거래에서도 관리자 화면이 빨리 열린다', () => {
  const state = fresh();
  const base = S.account(state, 'u1');
  for (let i = 0; i < 1500; i++) state.accounts.push({ ...base, id: 'z' + i, name: '회원' + i, email: `z${i}@test.com`, referral: 'ZZ' + i, links: {}, bank: null });
  for (let i = 0; i < 15000; i++) {
    const at = new Date(Date.now() - (i + 1) * 600000).toISOString();
    state.transactions.push({ id: 'B-' + i, userId: 'z' + (i % 1500), type: 'exchange', partner: 'green', member: 'm' + (i % 1500), source: 2000, points: 1000, rate: 2, status: 'complete', date: at, updated: at });
  }
  const owned = S.rowsByUser(state);
  for (const member of state.accounts.slice(0, 40)) {
    assert.deepEqual(S.balances(state, member.id, owned.of(member.id)), S.balances(state, member.id));
    assert.deepEqual(S.grade(state, member.id, owned.of(member.id)), S.grade(state, member.id));
  }
  state.session = { accountId: 'a1' };
  const started = performance.now();
  assert.ok(adminPage(state, S.account(state, 'a1'), 'report', {}, {}).length > 1000);
  assert.ok(performance.now() - started < 1500, '통계 리포트가 느림');
  state.session = { accountId: 'p1' };
  const html = partnerPage(state, S.account(state, 'p1'), 'members', {});
  assert.ok((html.match(/<tr>/g) ?? []).length <= 52, '회원 현황은 50명씩 보여 준다');
  assert.match(html, /data-more/);
});
