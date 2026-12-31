// 8차 점검(무작위 업무 시뮬레이션 등)에서 찾은 문제의 재발 방지 테스트
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dispatch } from './actions.js';
import { finishJob } from './provider-jobs.mjs';
import * as S from './state.js';

const fresh = () => S.normalize(S.freshState(), false);
// 거래가 없는 새 회원을 만들어 cloud 웹하드(1:1)에 연결한다.
function member(state, name = '새회원') {
  const created = S.signup(state, { name, email: `${name}${state.accounts.length}@example.com`, password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
  state.session = null;
  const sent = S.linkPartner(state, created.id, 'cloud', 'id' + state.accounts.length + 'x');
  S.confirmLink(state, created.id, 'cloud', sent.code);
  return created.id;
}
// cloud 웹하드에서 points만큼 전환 → 확정 → 승인. 승인 시각(updated)을 day로 옮긴다.
let seq = 0;
function approved(state, userId, points, day) {
  const loginId = S.account(state, userId).links.cloud.loginId;
  S.transferIn(state, 'cloud', { transferId: 'X' + ++seq, member: loginId, source: points, points });
  const confirm = S.requestConfirm(state, userId, 'cloud', points);
  S.approveConfirm(state, 'a1', confirm.id);
  const rows = state.transactions.filter(row => row.confirmId === confirm.id);
  if (day) for (const row of rows) row.updated = row.date = day + 'T03:00:00.000Z';
  return rows[0];
}
// 정산 테스트는 두 달 전 기간을 쓴다. 데모 데이터의 교환은 최근 2주 안에 있어서, 지난달을 쓰면 매월 초(1~11일쯤)에는
// 데모 교환이 같은 정산 기간에 섞여 건수·금액이 달라진다 (14차 점검: 날짜를 옮겨 돌려서 발견).
const monthStart = (offset = -2) => { const [y, m] = S.kstDay().split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + offset, 1)); return d.toISOString().slice(0, 10); };

// ───────── 1. 정산 주기를 바꿔도 같은 교환을 두 번 청구하지 않는다 ─────────
test('정산: 월 정산서를 발행한 뒤 주 단위로 바꿔도 같은 교환이 다시 청구되지 않는다', () => {
  const state = fresh();
  state.statements = [];
  const partner = state.partners.find(p => p.id === 'cloud');
  partner.settleCycle = 'monthly';
  const id = member(state);
  const from = monthStart();
  const days = [S.dayAdd(from, 2), S.dayAdd(from, 9), S.dayAdd(from, 16)];
  for (const [i, day] of days.entries()) approved(state, id, (i + 1) * 1000, day);
  const monthly = S.issueStatement(state, 'a1', 'cloud', from);
  assert.deepEqual([monthly.count, monthly.points], [3, 6000]);
  assert.ok(state.transactions.filter(row => row.settled === monthly.id).length === 3, '들어간 교환에 정산서 번호를 기록한다');

  partner.settleCycle = 'weekly';
  const week = S.periodOf('weekly', days[1]);
  assert.throws(() => S.issueStatement(state, 'a1', 'cloud', week.from), /정산할 거래가 없습니다/, '이미 월 정산서에 들어간 교환은 주 정산서에 다시 들어가지 않는다');
  // 이전 주기 정산서는 목록에 계속 보여 입금 확인할 수 있다
  const listed = S.statementPeriods(state, 'cloud', 4).find(item => item.record?.id === monthly.id);
  assert.ok(listed, '주기를 바꿔도 입금 전 월 정산서가 목록에 남는다');
  assert.deepEqual([listed.from, listed.to, listed.changed], [monthly.from, monthly.to, false]);
  S.markStatementPaid(state, 'a1', monthly.id, {});
  assert.equal(monthly.status, 'paid');
});

test('정산: 정산서를 취소하면 들어 있던 교환을 다시 청구할 수 있고, 회수는 들어간 정산서 기준으로 반영한다', () => {
  const state = fresh();
  state.statements = [];
  const partner = state.partners.find(p => p.id === 'cloud');
  partner.settleCycle = 'monthly';
  const id = member(state);
  const from = monthStart();
  const row = approved(state, id, 5000, S.dayAdd(from, 3));
  approved(state, id, 2000, S.dayAdd(from, 4));
  const first = S.issueStatement(state, 'a1', 'cloud', from);
  S.cancelStatement(state, 'a1', first.id, '재발행');
  assert.equal(state.transactions.filter(item => item.settled === first.id).length, 0, '취소하면 기록을 지운다');
  const second = S.issueStatement(state, 'a1', 'cloud', from);
  assert.equal(second.points, 7000);
  S.reverseExchange(state, 'a1', row.id, '판매 취소');
  assert.deepEqual([second.points, second.count], [2000, 1], '회수하면 들어간 정산서 금액을 다시 계산한다');
});

test('정산: 이전 버전 데이터의 정산서는 처음 읽을 때 기간 안의 교환에 번호를 채운다', () => {
  const state = fresh();
  state.statements = [];
  state.partners.find(p => p.id === 'cloud').settleCycle = 'monthly';
  const id = member(state);
  const from = monthStart();
  approved(state, id, 3000, S.dayAdd(from, 5));
  const statement = S.issueStatement(state, 'a1', 'cloud', from);
  for (const row of state.transactions) delete row.settled;
  delete statement.tagged;
  S.normalize(state, false);
  assert.equal(state.transactions.filter(row => row.settled === statement.id).length, 1);
  assert.equal(statement.tagged, true);
});

// ───────── 2. 차감·회수가 어느 포인트에서 빠졌는지 기록 ─────────
test('관리자 차감은 출금 가능 포인트부터 빼고, 모자라면 충전 포인트를 줄인다 (나중에 받은 포인트의 출금이 막히지 않음)', () => {
  const state = fresh();
  const id = member(state);
  approved(state, id, 50000);                                     // 출금 가능 50,000
  const charge = S.startCharge(state, id, 80000, 'card');
  S.completeCharge(state, charge.id, {});                          // 충전 80,000
  const before = S.balances(state, id);
  S.adjust(state, 'a1', id, -50000 - before.bonus - 20000, '잘못 적립된 포인트 회수');
  const after = S.balances(state, id);
  assert.equal(after.charged, 60000, '출금 가능·혜택 포인트를 다 쓰고 남은 차감 20,000은 충전 포인트에서 뺀다');
  assert.equal(after.charged, after.available);
  approved(state, id, 30000);
  assert.equal(S.balances(state, id).withdrawable, 30000, '새로 받은 포인트는 그대로 출금할 수 있다');
});

test('교환 회수는 일반 포인트에서 먼저 빼고, 이미 써서 모자라면 충전 포인트·마이너스 순으로 기록한다', () => {
  const state = fresh();
  const id = member(state);
  const exchange = approved(state, id, 40000);
  const charge = S.startCharge(state, id, 10000, 'card');
  S.completeCharge(state, charge.id, {});
  state.accounts.find(a => a.id === id).bank = { bank: '국민은행', number: '12345678901', holder: '새회원', verified: true };
  S.withdraw(state, id, 30000);                                     // 일반 포인트 30,000 사용
  S.reverseExchange(state, 'a1', exchange.id, '판매 취소');
  const reversal = state.transactions.find(row => row.type === 'reversal' && row.ref === exchange.id);
  const bonus = reversal.paid.bonus;
  assert.equal(reversal.paid.charge, 10000);
  assert.equal(reversal.paid.point, 40000 - 10000 - bonus);
  assert.equal(S.balances(state, id).charged, 0, '회수로 사라진 충전 포인트는 다시 남지 않는다');
});

// ───────── 3. 탈퇴 회원에게 알림이 쌓이지 않는다 ─────────
test('탈퇴한 회원에게는 알림을 쌓지 않는다 (탈퇴 뒤 처리된 쿠폰 환불 등)', () => {
  const state = fresh();
  const id = member(state);
  S.notify(state, id, '탈퇴 전 알림');
  S.deleteAccount(state, id, { password: 'abcd1234' });
  S.notify(state, id, '탈퇴 뒤 알림');
  assert.equal(state.notifications.filter(item => item.to === id).length, 0);
});

// ───────── 4. 공급사 결과가 오지 않는 쿠폰 주문 직접 마감 ─────────
test('쿠폰: 공급사 결과가 오지 않는 주문을 운영팀이 발행 확인(번호 전달) 또는 환불로 마감한다', () => {
  const state = fresh();
  S.adjust(state, 'a1', 'u1', 100000, '테스트');
  const product = state.products.find(item => item.id === 'coffee');
  const stock = product.stock;
  const [issued, refunded] = [S.order(state, 'u1', 'coffee', 1, 'SKU-1')[0], S.order(state, 'u1', 'coffee', 1, 'SKU-1')[0]];
  const balance = S.balances(state, 'u1').available;
  assert.throws(() => dispatch(state, 'u1', 'resolveCoupon', { id: issued.id, outcome: 'refund', note: '확인' }), error => error.status === 403, '회원은 쓸 수 없다');
  assert.throws(() => S.resolveCoupon(state, 'a1', issued.id, { outcome: 'issued', code: 'ABCD-1234', expires: '2099-12-31', note: '' }), /확인 근거/);
  assert.throws(() => S.resolveCoupon(state, 'a1', issued.id, { outcome: 'issued', code: 'ABCD-1234', expires: '2020-01-01', note: '공급사 화면' }), /유효기간/);
  S.resolveCoupon(state, 'a1', issued.id, { outcome: 'issued', code: 'ABCD-1234', expires: '2099-12-31', note: '공급사 화면에서 발행 확인' });
  assert.deepEqual([issued.status, issued.coupon.code, issued.fulfillment.results.issue, issued.fulfillment.manual.outcome], ['complete', 'ABCD-1234', 'issued', 'issued']);
  S.resolveCoupon(state, 'a1', refunded.id, { outcome: 'refund', note: '공급사 주문 없음 확인' });
  assert.deepEqual([refunded.status, product.stock, S.balances(state, 'u1').available], ['canceled', stock - 1, balance + refunded.points]);
  assert.throws(() => finishJob(state, 'voucher', { id: refunded.id, operation: 'issue', result: 'issued', code: 'LATE-1', expires: '2099-01-01' }), error => error.status === 409, '나중에 다른 결과가 오면 거절한다');
  assert.throws(() => S.resolveCoupon(state, 'a1', issued.id, { outcome: 'refund', note: '다시' }), error => error.status === 404, '이미 마감한 주문');
  assert.ok(state.audit.filter(item => item.action === '쿠폰 결과 직접 확인').length === 2);
});

// ───────── 5. 서버: 지급대행 연결이 없어지면 진행 중이던 출금을 운영팀 처리로 넘긴다 ─────────
test('서버 시작: 지급대행 연결 없이 시작하면 보내지 못한 출금은 이체 실패, 결과 모르는 출금은 확인 중으로 바꾼다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'smilepoint-fix7-'));
  try {
    const state = S.normalize(S.freshState(), false);
    state.settings.payoutMode = 'api';
    S.account(state, 'a1').email = 'owner@example.com';
    const queued = S.withdraw(state, 'u1', 10000);
    S.update(state, 'a1', queued.id, 'complete');
    const sent = S.withdraw(state, 'u1', 11000);
    S.update(state, 'a1', sent.id, 'complete');
    S.payoutSent(state, sent.id, { ref: 'TK', provider: '지급대행' });
    writeFileSync(join(dir, 'db.json'), JSON.stringify(state));
    const proc = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: '0', DATA_DIR: dir, DEMO_MODE: 'off', WEBHOOK_DELIVERY: 'off', ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'Owner2026pass', PAYOUT_API_URL: '', PAYOUT_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    await new Promise((resolve, reject) => {
      proc.stdout.on('data', chunk => { log += chunk; if (/서버 http/.test(log)) resolve(); });
      proc.stderr.on('data', chunk => { log += chunk; });
      proc.on('exit', code => reject(new Error('exit ' + code + log)));
      setTimeout(() => reject(new Error('timeout ' + log)), 8000);
    });
    proc.removeAllListeners('exit');
    await new Promise(resolve => { proc.once('exit', resolve); proc.kill(); });
    const saved = JSON.parse(readFileSync(join(dir, 'db.json'), 'utf8'));
    const rowOf = id => saved.transactions.find(row => row.id === id);
    assert.deepEqual([rowOf(queued.id).payout.status, rowOf(queued.id).payout.confirmedUnpaid], ['failed', true], '보내지 않은 출금 → 이체 실패 (수동 지급·반려 가능)');
    assert.equal(rowOf(sent.id).payout.status, 'checking', '결과를 모르는 출금 → 확인 중 (직접 확인 결과 기록)');
    assert.equal(saved.settings.payoutMode, 'manual');
    assert.ok(saved.notifications.some(item => item.to === 'admin' && /운영팀 처리로 넘겼습니다/.test(item.text)));
    assert.match(log, /수동 처리로 넘겼습니다/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ───────── 6. 무작위 업무 시뮬레이션 (짧게) ─────────
test('무작위 업무 시뮬레이션: 원장 불변식이 깨지지 않는다 (시드 2개 × 1,200단계)', async () => {
  const { runFuzz } = await import('./tools/fuzz.mjs');
  for (const seed of [101, 202]) {
    const { failures, stats } = runFuzz(seed, 1200);
    assert.deepEqual(failures.map(item => `${item.step} ${item.op}: ${item.problems[0]}`), [], `시드 ${seed}`);
    assert.ok(stats.ok > 600, '충분히 많은 동작이 실제로 처리된다');
  }
});
