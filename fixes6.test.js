// 7차 점검(연동 준비)에서 고친 내용의 재발 방지 테스트
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { test } from 'node:test';
import { clean, dispatch } from './actions.js';
import { createPayoutProvider } from './payout.mjs';
import { createPg } from './pg.mjs';
import { providerConfig } from './provider-jobs.mjs';
import * as S from './state.js';
import { adapterFor, adapterList, checkCommands, DECIDABLE, loadAdapters, standard } from './webhard.mjs';

const fresh = () => S.normalize(S.freshState(), true);
const partnerOf = (state, id) => state.partners.find(item => item.id === id);
// 테스트 회원 u1을 green 웹하드에 연결하고 전환 1건을 넣는다.
function withTransfer(state, transferId = 'T-1', points = 10000) {
  const loginId = S.account(state, 'u1').links?.green?.loginId ?? (() => { const sent = S.linkPartner(state, 'u1', 'green', 'u1_green'); S.confirmLink(state, 'u1', 'green', sent.code); return 'u1_green'; })();
  return S.transferIn(state, 'green', { transferId, member: loginId, source: points * 2, points });
}
// 거래가 없는 새 회원을 만들어 green 웹하드에 연결하고 전환 1건을 넣는다 (기본 데이터의 미확정 포인트와 섞이지 않게).
function newMember(state, transferId, points) {
  const member = S.signup(state, { name: '새회원', email: `new${state.accounts.length}@example.com`, password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
  state.session = null;
  const sent = S.linkPartner(state, member.id, 'green', 'login_' + member.id);
  S.confirmLink(state, member.id, 'green', sent.code);
  S.transferIn(state, 'green', { transferId, member: 'login_' + member.id, source: points * 2, points });
  return member.id;
}
const removeManagers = state => { state.accounts = state.accounts.filter(item => !(item.role === 'partner' && item.partnerId === 'green')); };

// ───────── 1. API 키로 인증한 웹하드 서버 = 처리 주체 ─────────
test('웹하드 담당자 계정이 없어도 API 처리 주체(api:제휴사)로 승인·거절·취소·회수할 수 있다', () => {
  const state = fresh();
  removeManagers(state);
  const actor = S.apiActor('green');
  assert.deepEqual([S.actorOf(state, actor).role, S.actorOf(state, actor).partnerId, S.actorName(state, actor)], ['partner', 'green', partnerOf(state, 'green').name + ' API']);
  assert.equal(S.actorOf(state, 'api:nope'), undefined, '없는 제휴사는 처리 주체가 될 수 없다');
  assert.equal(S.actorName(state, 'u1'), S.account(state, 'u1').name, '일반 계정은 이름 그대로');

  const me = newMember(state, 'T-1', 10000);
  const first = S.requestConfirm(state, me, 'green', 6000);
  const before = S.balances(state, me).available;
  assert.equal(S.approveConfirm(state, actor, first.id).status, 'approved');
  assert.equal(S.balances(state, me).available, before + 6000);
  assert.equal(state.confirmations.find(item => item.id === first.id).by, actor);
  assert.ok(state.audit.some(item => item.actor === actor && item.action === '포인트 확정 승인'), '감사 기록에 API 처리로 남는다');

  const second = S.requestConfirm(state, me, 'green', 3000);
  assert.equal(S.rejectConfirm(state, actor, second.id, '잔액 부족').status, 'rejected');
  assert.equal(S.balances(state, me).unconfirmed, 4000, '거절하면 미확정으로 돌아간다');
  S.transferIn(state, 'green', { transferId: 'T-2', member: 'login_' + me, source: 4000, points: 2000 });
  S.cancelTransfer(state, actor, 'T-2', '주문 취소', 'green');
  assert.equal(S.balances(state, me).unconfirmed, 4000, '미확정 전환 T-2만 취소한다');

  const done = state.transactions.find(row => row.type === 'exchange' && row.partner === 'green' && row.status === 'complete' && row.confirmId === first.id);
  S.reverseExchange(state, actor, done.id, '판매 취소');
  assert.ok(done.reversed, 'API 처리 주체로 회수');
  // 다른 웹하드의 거래에는 손댈 수 없다
  const other = state.transactions.find(row => row.type === 'exchange' && row.partner !== 'green' && row.status === 'complete' && !row.reversed);
  if (other) assert.throws(() => S.reverseExchange(state, actor, other.id, '남의 거래'), error => error.status === 404);
  assert.throws(() => S.approveConfirm(state, 'api:nope', first.id));
});

test('API 처리 주체의 고액 승인도 최고 관리자 2차 승인을 거친다', () => {
  const state = fresh();
  removeManagers(state);
  withTransfer(state, 'BIG-1', 300000);
  const confirm = S.requestConfirm(state, 'u1', 'green', 300000);
  const result = S.approveConfirm(state, S.apiActor('green'), confirm.id);
  assert.equal(result.status, 'pending');
  assert.ok(result.partnerApproved, '웹하드 승인은 기록되고');
  assert.equal(S.balances(state, 'u1').confirming, 300000, '적립은 2차 승인 뒤');
  assert.equal(S.approveConfirm(state, 'a1', confirm.id).status, 'approved');
});

// ───────── 2. 최고 관리자의 연동 설정 ─────────
test('최고 관리자가 제휴사 웹훅 주소·연동 규격·즉시 응답을 설정하고, 공개 데이터에는 드러나지 않는다', () => {
  const state = fresh();
  const partner = partnerOf(state, 'green');
  const policy = { divisor: partner.divisor, min: partner.min, active: true };
  S.updatePartner(state, 'a1', 'green', { ...policy, webhook: 'https://hooks.example.org/sp', adapter: 'acme', instantReply: true });
  assert.deepEqual([partner.webhook, partner.adapter, partner.instantReply], ['https://hooks.example.org/sp', 'acme', true]);
  for (const action of ['웹훅 변경', '연동 규격 변경', '웹훅 즉시 응답']) assert.ok(state.audit.some(item => item.action === action), action + ' 감사 기록');
  assert.throws(() => S.updatePartner(state, 'a1', 'green', { ...policy, webhook: 'http://hooks.example.org/sp' }), /https/);
  assert.throws(() => S.updatePartner(state, 'a1', 'green', { ...policy, webhook: 'https://192.168.0.10/sp' }), /내부망/);
  assert.throws(() => S.updatePartner(state, 'a1', 'green', { ...policy, adapter: 'Bad Name!' }), /연동 규격/);
  const count = state.audit.length;
  S.updatePartner(state, 'a1', 'green', policy); // 연동 값을 보내지 않으면 그대로 둔다
  assert.deepEqual([partner.webhook, partner.adapter, partner.instantReply], ['https://hooks.example.org/sp', 'acme', true]);
  assert.ok(!state.audit.slice(0, state.audit.length - count).some(item => item.action === '웹훅 변경'));
  S.updatePartner(state, 'a1', 'green', { ...policy, webhook: '' });
  assert.equal(partner.webhook, '', '빈 값이면 지운다');
  const visitor = S.snapshot(state, null).partners.find(item => item.id === 'green');
  const member = S.snapshot(state, S.account(state, 'u1')).partners.find(item => item.id === 'green');
  for (const view of [visitor, member]) for (const key of ['apiKey', 'webhookSecret', 'webhook', 'adapter', 'instantReply', 'ip']) assert.ok(!(key in view), `${key}는 방문자·회원에게 보내지 않는다`);
});

test('최고 관리자 API 키 발급: 이전 키 폐기, 응답에서 한 번만 전달, 담당자 알림', () => {
  const state = fresh();
  const partner = partnerOf(state, 'green');
  const old = { key: partner.apiKey, secret: partner.webhookSecret };
  const issued = dispatch(state, 'a1', 'issuePartnerKey', { partnerId: 'green' });
  assert.ok(issued.key.startsWith('sp_live_') && issued.secret.startsWith('whsec_'));
  assert.notEqual(issued.key, old.key);
  assert.notEqual(issued.secret, old.secret);
  assert.deepEqual([partner.apiKey, partner.webhookSecret], [issued.key, issued.secret]);
  assert.deepEqual(clean(issued, 'admin'), issued, '발급 응답에서는 키가 지워지지 않는다');
  assert.ok(!S.snapshot(state, S.account(state, 'a1')).partners.some(item => item.apiKey || item.webhookSecret), '화면 데이터에는 전체 키가 없다');
  assert.ok(state.audit.some(item => item.action === 'API 키 발급'));
  assert.ok(state.notifications.some(item => /API 키와 웹훅 서명 키를 새로 발급/.test(item.text)));
  const manager = state.accounts.find(item => item.role === 'partner');
  assert.throws(() => dispatch(state, manager.id, 'issuePartnerKey', { partnerId: manager.partnerId }), error => error.status === 403);
  assert.throws(() => dispatch(state, 'u1', 'issuePartnerKey', { partnerId: 'green' }), error => error.status === 403);
  assert.throws(() => dispatch(state, 'a1', 'issuePartnerKey', { partnerId: 'nope' }));
});

test('같은 밀리초에 만든 제휴사·상품·운영진·공지도 id가 겹치지 않는다', () => {
  const state = fresh();
  const realNow = Date.now;
  Date.now = () => 1800000000000;
  try {
    const partners = ['가나디스크', '다라하드', '마바파일'].map(name => S.createPartner(state, 'a1', { name, divisor: 2, min: 2000 }).id);
    const products = ['상품1', '상품2', '상품3'].map(name => S.createProduct(state, 'a1', { name, brand: '브랜드', category: '카페', cost: 1000, stock: 1 }).id);
    const staff = ['a@x.kr', 'b@x.kr'].map(email => S.createStaff(state, 'a1', { role: 'admin', name: '운영자', email, password: 'Staff2026pw' }).id);
    for (const list of [partners, products, staff]) assert.equal(new Set(list).size, list.length);
  } finally { Date.now = realNow; }
});

// ───────── 3. 정산 입금 통지 ─────────
test('정산서 입금 확인 시 웹하드에 settlement.paid 웹훅을 보낸다', () => {
  const state = fresh();
  // 지난달 15일에 완료된 교환 1건을 만든다
  withTransfer(state, 'PAID-1', 10000);
  const confirm = S.requestConfirm(state, 'u1', 'green', 10000);
  S.approveConfirm(state, S.apiActor('green'), confirm.id);
  const [y, m] = S.kstDay().split('-').map(Number);
  const day = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}-15`;
  for (const row of state.transactions) if (row.confirmId === confirm.id) { row.date = day + 'T03:00:00.000Z'; row.updated = day + 'T03:10:00.000Z'; }
  const period = S.periodOf(partnerOf(state, 'green').settleCycle ?? 'monthly', day);
  const statement = S.issueStatement(state, 'a1', 'green', period.from);
  S.markStatementPaid(state, 'a1', statement.id, { amount: statement.points, memo: '입금 확인' });
  const hook = state.webhooks.find(item => item.event === 'settlement.paid');
  assert.ok(hook && hook.partner === 'green' && hook.status === 'queued');
  assert.deepEqual([hook.data.statementId, hook.data.amount, hook.data.paidAmount, hook.data.from, hook.data.to], [statement.id, statement.points, statement.points, statement.from, statement.to]);
  assert.ok(hook.data.paidAt);
});

// ───────── 4. 쿠폰 공급사 상품 코드 ─────────
test('공급사 상품 코드: 상품에 저장, 형식 검사, 최고 관리자에게만 공개, 서버 설정값은 보조로만', () => {
  const state = fresh();
  const created = S.createProduct(state, 'a1', { name: '코드상품', brand: '브랜드', category: '카페', cost: 3000, stock: 10, sku: ' SUP:001/A ' });
  assert.equal(created.sku, 'SUP:001/A');
  assert.throws(() => S.createProduct(state, 'a1', { name: '나쁜코드', brand: '브랜드', category: '카페', cost: 3000, stock: 10, sku: 'has space' }));
  const [first, second] = state.products;
  S.updateProduct(state, 'a1', first.id, { cost: first.cost, stock: first.stock, active: true, sku: 'SUP-FIRST' });
  assert.equal(first.sku, 'SUP-FIRST');
  S.updateProduct(state, 'a1', first.id, { cost: first.cost, stock: first.stock, active: true }); // sku를 보내지 않으면 유지
  assert.equal(first.sku, 'SUP-FIRST');
  assert.throws(() => S.updateProduct(state, 'a1', first.id, { cost: first.cost, stock: first.stock, active: true, sku: 'x'.repeat(129) }));
  const map = S.supplierSkus(state, { [first.id]: 'ENV-FIRST', [second.id]: 'ENV-SECOND', ghost: 'ENV-GHOST' });
  assert.equal(map[first.id], 'SUP-FIRST', '화면에서 넣은 코드가 우선');
  assert.equal(map[second.id], 'ENV-SECOND', '코드가 없는 상품만 서버 설정값을 쓴다');
  assert.equal(map[created.id], 'SUP:001/A');
  S.updateProduct(state, 'a1', first.id, { cost: first.cost, stock: first.stock, active: true, sku: '' });
  assert.equal(S.supplierSkus(state, {})[first.id], undefined, '빈 값으로 저장하면 연결을 끊는다');
  assert.ok(S.snapshot(state, S.account(state, 'a1')).products.some(item => item.sku === 'SUP:001/A'));
  for (const viewer of [null, S.account(state, 'u1')]) assert.ok(S.snapshot(state, viewer).products.every(item => !('sku' in item) && !('supplyPrice' in item)), '공급사 코드·공급가는 최고 관리자에게만');
  // 운영 모드 구매: 코드가 있는 상품만
  const options = { demo: false, coupon: true, couponSkus: S.supplierSkus(state, {}) };
  S.adjust(state, 'a1', 'u1', 20000, '테스트 지급');
  assert.equal(dispatch(state, 'u1', 'order', { productId: created.id, quantity: 1 }, options)[0].status, 'pending');
  assert.equal(state.transactions.find(row => row.type === 'coupon' && row.product === created.id).fulfillment.sku, 'SUP:001/A');
  assert.throws(() => dispatch(state, 'u1', 'order', { productId: first.id, quantity: 1 }, options), /연결된 상품/);
});

test('쿠폰 커넥터 설정: 상품 코드 표(VOUCHER_PRODUCT_MAP)는 비워 둘 수 있고, 형식이 틀리면 이유를 알려 준다', () => {
  const env = { VOUCHER_ENABLED: 'on', VOUCHER_CONNECTOR_TOKEN: 'v'.repeat(40) };
  assert.deepEqual({ ...providerConfig(env, false).skus }, {});
  assert.equal(providerConfig(env, false).voucher, env.VOUCHER_CONNECTOR_TOKEN);
  assert.throws(() => providerConfig({ ...env, VOUCHER_PRODUCT_MAP: '{bad' }, false), /VOUCHER_PRODUCT_MAP.*JSON/);
  assert.throws(() => providerConfig({ ...env, VOUCHER_PRODUCT_MAP: '["a"]' }, false), /VOUCHER_PRODUCT_MAP/);
});

// ───────── 5. 지급대행 재시도 ─────────
test('지급대행: 실패로 확정된 이체의 재시도는 새 거래번호(-R2), 기록이 없으면 같은 번호', () => {
  const state = fresh();
  state.settings.payoutMode = 'api';
  const member = S.account(state, 'u1');
  const row = S.withdraw(state, 'u1', Math.max(state.settings.withdrawalMinimum, 10000));
  S.update(state, 'a1', row.id, 'complete');
  assert.equal(S.payoutRequest(state, row).transferId, row.id, '첫 시도는 출금 거래번호 그대로');
  S.payoutSending(state, row.id, '테스트페이');
  S.payoutResult(state, row.id, { ok: false, error: '수취 계좌 오류' });
  // 지급대행사에 기록이 없음(none) → 같은 번호로 다시 보낸다 (멱등 키 유지)
  assert.equal(S.retryPayout(state, 'a1', row.id, { state: 'none' }).retryOutcome, 'requeued');
  assert.equal(S.payoutTransferId(row), row.id);
  S.payoutSending(state, row.id, '테스트페이');
  S.payoutResult(state, row.id, { ok: false, error: '예금주 상이' });
  // 지급대행사가 실패로 확정 → 새 번호
  assert.equal(S.retryPayout(state, 'a1', row.id, { state: 'failed' }).retryOutcome, 'requeued');
  assert.equal(S.payoutTransferId(row), row.id + '-R3', '세 번째 시도');
  assert.equal(S.payoutRequest(state, row).transferId, row.id + '-R3');
  assert.deepEqual([S.payoutByTransfer(state, row.id + '-R3').row.id, S.payoutByTransfer(state, row.id + '-R3').current], [row.id, true]);
  assert.equal(S.payoutByTransfer(state, row.id).current, false, '이전 시도의 번호는 현재 시도가 아니다');
  assert.equal(S.payoutByTransfer(state, 'SP-0'), null);
  // 조회가 안 되면 재시도를 막고, 이미 송금됐으면 다시 보내지 않는다
  S.payoutSending(state, row.id, '테스트페이');
  S.payoutChecking(state, row.id, '응답 없음');
  assert.throws(() => S.retryPayout(state, 'a1', row.id, { state: 'unknown', error: 'timeout' }), error => error.status === 503);
  assert.equal(S.retryPayout(state, 'a1', row.id, { state: 'paid', ref: 'TK-1' }).retryOutcome, 'already_paid');
  assert.equal(row.status, 'complete');
  assert.ok(!('transferId' in (S.memberRow(row).payout ?? {})), '회원에게는 지급대행 거래번호를 보내지 않는다');
  assert.ok(member);
});

test('어댑터: 지급대행 조회 404는 none, PG 결제 조회 404는 none으로 해석한다', async () => {
  const server = createServer((request, response) => { response.writeHead(404, { 'Content-Type': 'application/json' }); response.end('{"code":"NOT_FOUND"}'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const payout = createPayoutProvider({ PAYOUT_API_URL: base, PAYOUT_API_KEY: 'k' });
    assert.equal((await payout.status({ transferId: 'SP-1' })).state, 'none');
    const pg = createPg({ PG_PROVIDER: 'toss', TOSS_CLIENT_KEY: 'test_ck_x', TOSS_SECRET_KEY: 'test_sk_x', TOSS_API_URL: base });
    assert.equal((await pg.get('pk_missing')).state, 'none');
  } finally { server.close(); }
});

// ───────── 6. 웹하드 연동 어댑터 ─────────
test('표준 규격: 웹훅 응답의 즉시 승인·거절은 켜 둔 웹하드에서만, 대상 이벤트에서만 해석한다', () => {
  const hook = event => ({ event, data: {} });
  const on = { instantReply: true, webhook: 'https://a.example.org/h' }, off = { webhook: 'https://a.example.org/h' };
  assert.deepEqual(standard.reply({ partner: on, hook: hook('points.confirm_requested'), status: 200, text: '{"result":"approved"}' }), { delivered: true, decision: { type: 'approve', reason: '' } });
  assert.deepEqual(standard.reply({ partner: on, hook: hook('exchange.requested'), status: 200, text: '{"result":"REJECTED","reason":"잔액 부족"}' }), { delivered: true, decision: { type: 'reject', reason: '잔액 부족' } });
  assert.deepEqual(standard.reply({ partner: off, hook: hook('points.confirm_requested'), status: 200, text: '{"result":"approved"}' }), { delivered: true }, '꺼 둔 웹하드는 무시');
  assert.deepEqual(standard.reply({ partner: on, hook: hook('settlement.issued'), status: 200, text: '{"result":"approved"}' }), { delivered: true }, '승인 대상이 아닌 이벤트');
  assert.deepEqual(standard.reply({ partner: on, hook: hook('points.confirm_requested'), status: 200, text: 'OK' }), { delivered: true }, 'JSON이 아니면 전달만 확인');
  assert.deepEqual(standard.reply({ partner: on, hook: hook('points.confirm_requested'), status: 200, text: '{"result":"maybe"}' }), { delivered: true });
  assert.deepEqual(standard.reply({ partner: on, hook: hook('points.confirm_requested'), status: 500, text: '{"result":"approved"}' }), { delivered: false }, '실패 응답의 본문은 믿지 않는다');
  assert.equal(standard.outbound({ partner: { webhook: '' }, body: '{}', standardHeaders: {} }), null);
  assert.deepEqual(Object.keys(DECIDABLE), ['points.confirm_requested', 'exchange.requested']);
  assert.equal(adapterFor({ adapter: 'not-installed' }), standard, '없는 규격은 표준으로 동작');
  assert.ok(adapterList().some(item => item.id === 'standard' && item.inbound === false));
  assert.throws(() => checkCommands([{ type: 'drop_table' }]), error => error.status === 500);
  assert.throws(() => checkCommands('nope'), error => error.status === 500);
  assert.equal(checkCommands([{ type: 'transfer' }, { type: 'approve' }]).length, 2);
});

test('업체 규격 어댑터 파일: 형식이 틀리면 시작 단계에서 알리고, 빠진 부분은 표준 규격으로 채운다', async () => {
  const dir = mkdtempSync(joinPath(tmpdir(), 'smilepoint-adapters-'));
  try {
    assert.deepEqual(await loadAdapters(joinPath(dir, 'missing')), [], '폴더가 없으면 표준만');
    writeFileSync(joinPath(dir, 'good.mjs'), "export default { id: 'goodhard', label: '굿하드 규격', inbound: () => ({ commands: [] }) };");
    writeFileSync(joinPath(dir, 'notes.txt'), '어댑터가 아닌 파일은 읽지 않는다');
    assert.deepEqual(await loadAdapters(dir), ['goodhard']);
    const loaded = adapterFor({ adapter: 'goodhard' });
    assert.equal(loaded.outbound, standard.outbound);
    assert.equal(loaded.reply, standard.reply);
    assert.ok(adapterList().some(item => item.id === 'goodhard' && item.inbound === true && item.label === '굿하드 규격'));
    await assert.rejects(loadAdapters(dir), /이미 있습니다/, '같은 id를 두 번 등록할 수 없다');
    const bad = mkdtempSync(joinPath(tmpdir(), 'smilepoint-adapters-bad-'));
    try {
      writeFileSync(joinPath(bad, 'bad.mjs'), "export default { id: 'X', outbound: 1 };");
      await assert.rejects(loadAdapters(bad), /id\(영문 소문자/);
    } finally { rmSync(bad, { recursive: true, force: true }); }
    for (const [name, source, pattern] of [['hook.mjs', "export default { id: 'badhook', outbound: 1 };", /outbound은 함수여야/], ['std.mjs', "export default { id: 'standard' };", /이미 있습니다/], ['empty.mjs', 'export const x = 1;', /id\(영문 소문자/]]) {
      const folder = mkdtempSync(joinPath(tmpdir(), 'smilepoint-adapters-bad-'));
      try { writeFileSync(joinPath(folder, name), source); await assert.rejects(loadAdapters(folder), pattern); }
      finally { rmSync(folder, { recursive: true, force: true }); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
