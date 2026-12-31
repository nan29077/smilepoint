// 15차 점검(핵심 로직·화면 코드 전체 읽기)에서 찾은 문제의 재발 방지 테스트
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as S from './state.js';
import { pendingJobs } from './provider-jobs.mjs';
import { memberDetail, partnerForm, productForm } from './views/admin.js';
import { dashboard, pages } from './views/dashboard.js';
import { statementDetail } from './views/settle.js';
import { details, showDate, showTime, transactionLabel } from './views/ui.js';

const fresh = () => S.normalize(S.freshState(), false);
const page = (state, id, name, ui = {}) => { state.session = { accountId: id }; return dashboard(state, S.account(state, id), name, ui); };
// 지정한 날에 승인된 교환 1건
let seq = 0;
function approved(state, partnerId, day, points) {
  const owner = state.accounts.find(item => item.links?.[partnerId]?.verified && item.status === 'active');
  S.transferIn(state, partnerId, { transferId: 'F15-' + ++seq, member: owner.links[partnerId].loginId, source: points, points });
  const confirm = S.requestConfirm(state, owner.id, partnerId, points);
  S.approveConfirm(state, 'a1', confirm.id);
  for (const row of state.transactions) if (row.confirmId === confirm.id) row.date = row.updated = day + 'T03:00:00.000Z';
}
const pastMonth = back => { const [y, m] = S.kstDay().split('-').map(Number); return new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 7); };
// 외부 연동을 모두 켠 운영 서버
const production = { mode: 'server', demo: false, coupon: true, couponProducts: ['coffee'], alimtalk: true, mail: true, webhooks: true, bankVerify: true, kakaoUnlink: true, emailVerify: true, publicUrl: 'https://smile.example', oauth: { kakao: true, naver: true, google: true, apple: true },
  pg: { provider: '토스페이먼츠', mode: 'live', modeLabel: '실결제' }, payout: { live: true, provider: '지급대행', webhook: true }, warnings: ['점검 문구'],
  adapters: [{ id: 'standard', label: '표준 규격' }, { id: 'pointree', label: '포인트리 호환 규격', call: true }], backup: { remote: 's3/bucket', keepDays: 14, encrypted: true, status: { ok: false, at: new Date().toISOString(), error: '연결 실패' } } };
const bare = { mode: 'server', demo: false, coupon: false, oauth: {}, payout: { live: false }, backup: { keepDays: 14 } };
// 실제 운영에서 생기는 상태를 골고루 넣은 데이터
function busyState() {
  const state = fresh();
  const now = new Date().toISOString();
  const row = item => state.transactions.unshift({ id: S.nextId(state), userId: 'u1', date: now, ...item });
  const sku = { sku: 'A-1' };
  row({ type: 'coupon', product: 'coffee', points: 4500, status: 'pending', fulfillment: { operation: 'issue', ...sku, results: {} }, coupon: { code: '', expires: '', used: false, revealed: false } });
  row({ type: 'coupon', product: 'coffee', points: 4500, status: 'pending', fulfillment: { operation: 'cancel', review: 'expired', ...sku, results: { issue: 'issued' } }, coupon: { code: 'AB12', expires: now, used: false, revealed: false } });
  row({ type: 'coupon', product: 'coffee', points: 4500, status: 'canceled', reason: '미발행', updated: now, fulfillment: { operation: 'issue', ...sku, results: { issue: 'not_issued' } }, coupon: { code: '', expires: '', used: false, revealed: false } });
  row({ type: 'coupon', product: '없는상품', points: 4500, status: 'complete', paid: { charge: 1000, bonus: 2000, point: 1500 }, fulfillment: { operation: 'cancel', ...sku, results: { issue: 'issued', cancel: 'not_canceled' } }, coupon: { code: 'AB12', expires: new Date(Date.now() + 864e5).toISOString(), used: false, revealed: now } });
  for (const status of ['queued', 'sending', 'sent', 'checking', 'failed']) row({ type: 'withdrawal', points: 10000, fee: 550, feeRate: 5.5, status: 'processing', bank: '국민은행 ••••3070', payout: { status, attempts: 1 } });
  row({ type: 'withdrawal', points: 10000, fee: 550, status: 'rejected', reason: '계좌 오류', updated: now, bank: '국민은행 ••••3070' });
  row({ type: 'charge', points: 10000, status: 'pending', method: 'card', pg: { orderId: 'o1' } });
  row({ type: 'charge', points: 10000, status: 'canceled', method: 'easy', reason: '취소' });
  row({ type: 'reversal', points: 500, status: 'complete', memo: '추천 보너스 회수 (홍길동님 교환 회수)' });
  row({ type: 'adjust', points: -100, status: 'complete', memo: '정정' });
  row({ type: 'gift_out', points: 1000, fee: 10, feeRate: 1, status: 'complete', counterpart: '없는회원', memo: '' });
  const disk = state.partners.find(item => item.id === 'disk');
  Object.assign(disk, { flow: 'call', feeRate: 30, callUrl: 'http://api.example.com/p', webhook: '', autoApprove: true, creditLimit: 1000000 });
  state.accounts.find(item => item.id === 'u1').links.disk = { loginId: 'call_user', verified: true, linkedAt: now };
  state.callAttempts = ['calling', 'done', 'refused', 'unknown', 'voided'].map((status, i) => ({ id: '2026123100000000000' + i, userId: 'u1', partner: 'disk', member: 'call_user', source: 10000, points: 7000, status, date: now, reason: '응답 없음' }));
  state.accounts.push({ id: 'p9', role: 'partner', partnerId: 'disk', name: '디스크 담당', email: 'p9@example.com', phone: '', provider: 'email', status: 'active', createdAt: now, password: 'x', avatar: 1, photo: '' });
  Object.assign(S.account(state, 'u3'), { bankRequest: { bank: '신한은행', number: '110222333444', holder: '이도윤', code: '1234', expires: Date.now() + 1e6, attempts: 0, requestedAt: now, delayed: true } });
  Object.assign(S.account(state, 'u9'), { status: 'deleted', deletedAt: now, name: '탈퇴 회원', email: 'deleted+u9@deleted.invalid', phone: '', password: '', bank: null, links: {}, referral: null });
  Object.assign(state.settings, { attendancePoints: 0, attendanceBonus: 0, giftFeeRate: 1, gradeFeeDiscount: true, withdrawHoldHours: 24, business: { company: '테스트상사', phone: '02-111-2222', email: 'cs@example.com', bizNo: '123-45-67890' } });
  S.runLedgerCheck(state);
  return state;
}
const broken = html => /undefined|\[object Object\]|\bNaN\b|Invalid|>null</.exec(html.replace(/data:image[^"]*/g, ''));

test('전 메뉴: 연동을 모두 켠 운영 서버·모두 끈 서버·데모에서, 처리 중·실패·환불 거래가 섞여 있어도 화면이 열리고 깨진 글자가 없다', () => {
  const tabs = { coupons: ['usable', 'used', 'expired', 'canceled'].map(couponTab => ({ couponTab })), payouts: ['review', 'moving', 'failed', 'done'].map(ptab => ({ ptab })), withdrawal: [{}, { bankEdit: '1' }], integration: [{}, { reveal: '1' }], statements: [{}, { sp: 'cloud' }, { sp: 'disk' }] };
  for (const server of [production, bare, undefined]) {
    const state = busyState();
    if (server) state.server = server;
    for (const id of ['u1', 'u3', 'u4', 'p1', 'p2', 'p9', 'a1']) {
      const viewer = S.account(state, id);
      // 서버 모드에서는 브라우저가 받는 것과 같은 데이터(역할별로 거른 데이터)로 그린다
      const seen = server ? { ...structuredClone(S.snapshot(state, viewer, { demo: false })), server } : state;
      for (const [name] of pages(viewer.role)) for (const ui of tabs[name] ?? [{}]) {
        const where = `${server === production ? '연동 전체' : server ? '연동 없음' : '데모'} · ${id} · ${name} · ${JSON.stringify(ui)}`;
        let html;
        assert.doesNotThrow(() => { html = page(seen, id, name, ui); }, where);
        const bad = broken(html);
        assert.equal(bad && html.slice(Math.max(0, bad.index - 120), bad.index + 40), null, where);
      }
      if (server === bare) continue;
      for (const row of S.visibleTransactions(seen, viewer)) assert.equal(broken(details(seen, row, viewer)), null, `거래 상세 ${id} ${row.type} ${row.status}`);
      if (viewer.role !== 'admin') continue;
      for (const item of seen.accounts.filter(entry => entry.role === 'user')) assert.equal(broken(memberDetail(seen, viewer, item.id)), null, '회원 상세 ' + item.id);
      for (const item of seen.partners) assert.equal(broken(partnerForm(item, false, server)), null, '제휴사 정책 ' + item.id);
      for (const item of seen.products) assert.equal(broken(productForm(item)), null, '상품 ' + item.id);
    }
  }
});
test('날짜 표시: 비었거나 잘못된 값은 오류 대신 —로 보여 준다', () => {
  for (const value of ['', null, undefined, 'x']) { assert.equal(showDate(value), '—'); assert.equal(showTime(value), '—'); }
  assert.match(showDate('2026-12-31T16:00:00Z'), /2027/);
});

test('정산: 월 2회 → 월 1회로 바꿔도, 1~15일 정산서 때문에 16일 이후 교환을 청구하지 못하는 일이 없다', () => {
  const state = fresh();
  const month = pastMonth(2);
  const partner = state.partners.find(item => item.id === 'green');
  Object.assign(partner, { settleCycle: 'semimonthly', reviewOver: 0 });
  approved(state, 'green', month + '-05', 3000);
  const first = S.issueStatement(state, 'a1', 'green', month + '-01');
  S.markStatementPaid(state, 'a1', first.id, {});
  partner.settleCycle = 'monthly';
  approved(state, 'green', month + '-20', 7000);
  const list = S.statementPeriods(state, 'green', 12).filter(item => item.from === month + '-01');
  assert.deepEqual(list.map(item => [item.live.points, item.record?.id ?? null]), [[7000, null], [3000, first.id]], '남은 교환만 새 기간으로, 기존 정산서는 그대로');
  const open = list[0];
  assert.match(statementDetail(state, S.account(state, 'a1'), `green:${open.from}:${open.to}`), /7,000원/);
  assert.match(statementDetail(state, S.account(state, 'a1'), `green:${first.from}:${first.to}`), /3,000원/);
  const second = S.issueStatement(state, 'a1', 'green', month + '-01');
  assert.equal(second.points, 7000);
  assert.notEqual(second.id, first.id);
  assert.throws(() => S.issueStatement(state, 'a1', 'green', month + '-01'), /이미 발행/);
  assert.deepEqual(S.ledgerCheck(state), []);
});
test('정산: 발행을 놓친 오래된 기간도 목록과 받을 돈에 남는다', () => {
  const state = fresh();
  Object.assign(state.partners.find(item => item.id === 'green'), { settleCycle: 'weekly', reviewOver: 0 });
  const before = S.receivables(state, 'green').unissued;
  const day = S.dayAdd(S.kstDay(), -140);
  approved(state, 'green', day, 9000);
  assert.equal(S.receivables(state, 'green').unissued, before + 9000);
  const old = S.statementPeriods(state, 'green', 8).find(item => item.from <= day && day <= item.to);
  assert.equal(S.issueStatement(state, 'a1', 'green', old.from).points, 9000);
});

test('출석 포인트를 0으로 설정하면 출석만 기록하고 0 P 거래를 남기지 않는다', () => {
  const state = fresh();
  S.updateSettings(state, 'a1', { attendancePoints: 0, attendanceBonus: 0 });
  const count = state.transactions.length;
  assert.equal(S.attend(state, 'u1').points, 0);
  assert.equal(state.transactions.length, count);
  assert.ok(state.attendance.u1.includes(S.kstDay()));
  assert.deepEqual(S.ledgerCheck(state), []);
});
test('수동 지급으로 끝난 출금도 입금 완료 알림톡을 보낸다 (지급 완료 처리 · 이체 실패 뒤 수동 지급)', () => {
  const state = fresh();
  Object.assign(S.account(state, 'u1').notify, { alimtalk: true });
  state.settings.payoutMode = 'manual';
  const first = S.withdraw(state, 'u1', 10000);
  S.update(state, 'a1', first.id, 'complete');
  assert.equal(first.alert?.event, 'payout_paid');
  assert.equal(pendingJobs(state, 'alimtalk')[0].params.amount, first.points - first.fee);
  state.settings.payoutMode = 'api';
  const second = S.withdraw(state, 'u1', 10000);
  S.update(state, 'a1', second.id, 'complete');
  S.payoutResult(state, second.id, { ok: false, error: '계좌 오류' });
  S.completePayoutManually(state, 'a1', second.id);
  assert.equal(second.alert?.event, 'payout_paid');
});
test('쿠폰 발행 알림톡의 유효기간은 한국 날짜로 보낸다', () => {
  const state = fresh();
  Object.assign(S.account(state, 'u1').notify, { alimtalk: true });
  const row = state.transactions.find(item => item.userId === 'u1' && item.type === 'coupon');
  row.coupon.expires = '2099-01-10T16:00:00.000Z';
  S.queueTransactionAlert(state, row, 'voucher_issued');
  assert.equal(pendingJobs(state, 'alimtalk').find(item => item.id === row.id).params.expires, '2099-01-11');
});

test('화면 숫자: 이체 중 출금·지급 전 초대 보너스·쿠폰 결제 구성·웹하드와 무관한 회수', () => {
  const state = fresh();
  const spent = () => Number(/계좌 출금<\/span><strong>([\d,]+)/.exec(page(state, 'u1', 'overview'))[1].replaceAll(',', ''));
  const before = spent();
  const row = S.withdraw(state, 'u1', 10000);
  S.update(state, 'a1', row.id, 'complete');
  assert.equal(row.status, 'processing');
  assert.equal(spent(), before + 10000, '이체 중인 출금도 사용처에 넣는다');
  state.transactions.unshift({ id: 'SP-HOLD', userId: 'u1', type: 'reward', points: 500, status: 'pending', hold: 'first-exchange', memo: '추천인 코드 입력 보너스', date: new Date().toISOString() });
  assert.match(page(state, 'u1', 'gift'), /초대로 받은 포인트 <b>0 P<\/b>/, '아직 지급되지 않은 보너스는 세지 않는다');
  assert.equal(transactionLabel(state, { type: 'reversal', memo: '추천 보너스 회수' }), '추천 보너스 회수');
  const coupon = { id: 'x', userId: 'u1', type: 'coupon', product: 'coffee', points: 4500, status: 'complete', date: new Date().toISOString(), paid: { charge: 1000, bonus: 2000, point: 1500 } };
  assert.match(details(state, coupon, S.account(state, 'u1')), /충전 1,000 P \+ 혜택 2,000 P \+ 일반 1,500 P/);
});
test('웹하드 통계: 월별 정산 금액은 실제 적립 포인트로 계산하고 회수된 교환은 뺀다', () => {
  const state = fresh();
  Object.assign(state.partners.find(item => item.id === 'green'), { flow: 'call', feeRate: 30 });
  const now = new Date().toISOString();
  const row = { userId: 'u1', type: 'exchange', partner: 'green', source: 10000, points: 7000, status: 'complete', date: now, updated: now };
  state.transactions = [{ ...row, id: 'A' }, { ...row, id: 'B', reversed: { at: now, by: 'a1', reason: '회수' } }];
  const line = new RegExp(`<td>${S.kstDay().slice(0, 7)}</td>.*?</tr>`).exec(page(state, 'p1', 'report'))[0].replace(/<[^>]+>/g, ' ');
  assert.match(line, / 10,000 +7,000 /);
});
test('출금 메뉴 배지: 지급 결과 확인 중인 출금도 센다', () => {
  const state = fresh();
  state.transactions = [{ id: 'W', userId: 'u1', type: 'withdrawal', points: 10000, fee: 0, status: 'processing', payout: { status: 'checking' }, date: new Date().toISOString() }];
  assert.match(page(state, 'a1', 'overview'), /출금 심사·지급<\/span><b class="badge">1<\/b>/);
});
