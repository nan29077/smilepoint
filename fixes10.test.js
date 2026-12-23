// 10차: 웹하드 호출 방식(포인트리 호환 규격) · 회원별 개별 수수료 · 선물 수수료
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatch } from './actions.js';
import * as S from './state.js';
import { adapters, callable, openValue, pointree, sealValue } from './webhard.mjs';

// 운영 모드와 같은 조건(모의 웹하드 잔액 없음)의 데이터에 호출 방식 웹하드 하나를 만든다.
function setup({ feeRate = 50, autoApprove = false } = {}) {
  const state = S.normalize(S.freshState(), false);
  state.settings.mockWebhardBalance = false;
  state.settings.signupBonus = 0; // 첫 확정 때 붙는 가입 보너스를 빼고 전환 금액만 본다
  const partner = S.createPartner(state, 'a1', { name: '포인트디스크', divisor: 2, min: 2000 });
  S.updatePartner(state, 'a1', partner.id, { divisor: 2, min: 2000, active: true, flow: 'call', adapter: 'pointree', callUrl: 'https://wh.example.com/point.php', feeRate, autoApprove });
  return { state, partner: state.partners.find(item => item.id === partner.id) };
}
function member(state, name = '회원') {
  const created = S.signup(state, { name, email: `${name}${state.accounts.length}@example.com`, password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
  state.session = null;
  return created.id;
}
// 서버가 하는 일을 흉내 낸다: 연결 → (웹하드 호출 성공) → 마무리
function link(state, userId, partnerId, loginId = 'seller01', balance = 100000) {
  const started = S.callLinkStart(state, userId, partnerId, loginId);
  return S.callLinkFinish(state, userId, partnerId, started.loginId, balance);
}
function exchangeOk(state, userId, partnerId, amount, balance) {
  const attempt = S.callExchangeStart(state, userId, partnerId, amount);
  return { attempt, ...S.callExchangeFinish(state, attempt.id, { result: 'ok', balance }) };
}
const hooks = (state, partnerId, event) => (state.webhooks ?? []).filter(item => item.partner === partnerId && (!event || item.event === event));

// ───────── 포인트리 호환 어댑터 ─────────
test('포인트리 호환 규격: 매뉴얼의 호출 예시와 같은 변수·순서로 주소를 만든다', () => {
  const partner = { id: 'w1', callUrl: 'http://www.test.co.kr/point.php', webhookSecret: 'whsec_test' };
  const seal = value => `E(${value})`;
  const url = kind => decodeURIComponent(pointree.request(kind, { partner, seal, loginId: 'test', password: 'test', amount: 100, exCode: '20110824124714165190' }).url);
  assert.equal(url('balance'), 'http://www.test.co.kr/point.php?user_id=E(test)&user_pass=E(test)&user_op=C&user_mode=U');
  assert.equal(url('exchange'), 'http://www.test.co.kr/point.php?user_id=E(test)&user_pass=E(test)&user_point=100&ex_code=E(20110824124714165190)&ex_status=N&user_op=M&user_mode=U');
  assert.equal(url('approved'), 'http://www.test.co.kr/point.php?ex_code=E(20110824124714165190)&ex_status=S&user_op=D&user_mode=A');
  assert.equal(url('canceled'), 'http://www.test.co.kr/point.php?ex_code=E(20110824124714165190)&ex_status=C&user_op=P&user_mode=A');
  assert.equal(url('completed'), 'http://www.test.co.kr/point.php?ex_code=E(20110824124714165190)&ex_status=Y&user_op=D&user_mode=A');
  assert.equal(pointree.request('balance', { partner, seal, loginId: 'a', password: 'b' }).method, 'GET');
  // 호출 주소에 이미 쿼리 문자열이 있어도 뒤에 붙인다
  assert.match(pointree.request('balance', { partner: { ...partner, callUrl: 'https://wh.example.com/api.php?site=smile' }, seal, loginId: 'a', password: 'b' }).url, /\?site=smile&user_id=/);
  assert.throws(() => pointree.request('balance', { partner: { id: 'w1' }, seal }), /호출 주소/);
});
test('포인트리 호환 규격: 응답 XML에서 결과 코드와 잔여 포인트를 읽는다', () => {
  const xml = '<?xml version="1.0" encoding="euc-kr"?>\n<information>\n<result>00</result>\n<point>200</point>\n</information>';
  assert.deepEqual(pointree.parse({ status: 200, text: xml }), { code: '00', point: 200 });
  assert.deepEqual(pointree.parse({ status: 200, text: '<information><result> 04 </result><point>1,234</point></information>' }), { code: '04', point: 1234 });
  assert.deepEqual(pointree.parse({ status: 200, text: '<information><result>91</result></information>' }), { code: '91' });
  assert.deepEqual(pointree.parse({ status: 200, text: '<html>점검 중</html>' }), {}, '규격에 없는 응답은 결과를 알 수 없는 것으로');
  assert.deepEqual(pointree.parse({ status: 500, text: xml }), {}, 'HTTP 오류는 본문이 있어도 믿지 않는다');
  assert.deepEqual(pointree.reply({ status: 200, text: xml }), { delivered: true, code: '00' });
  assert.deepEqual(pointree.reply({ status: 200, text: '<result>09</result>' }), { delivered: false, final: true, code: '09' }, '거절 코드는 다시 보내지 않는다');
  assert.deepEqual(pointree.reply({ status: 503, text: '' }), { delivered: false }, '응답을 못 읽으면 재시도');
  for (const code of ['01', '02', '04', '05', '09', '10', '11', '12', '13', '91', '92']) assert.ok(pointree.message(code).length > 5 && !/결과 코드/.test(pointree.message(code)), `코드 ${code} 안내 문구`);
  assert.match(pointree.message('77'), /결과 코드 77/);
  assert.equal(callable(pointree), true);
  assert.equal(callable(adapters.standard), false);
});
test('암호화 값: 제휴사별 키로만 풀리고, 변조·시간 초과·다른 제휴사 키로는 풀리지 않는다', () => {
  const a = { id: 'wabc', webhookSecret: 'whsec_a' }, b = { id: 'wxyz', webhookSecret: 'whsec_b' };
  const find = id => [a, b].find(item => item.id === id);
  const now = Date.now();
  const token = sealValue(a, 'p@ss^^|한글 +/=', now);
  assert.match(token, /^[\w-]+$/, 'URL에 그대로 넣을 수 있는 글자만');
  assert.deepEqual(openValue(token, find, now), { partner: a, value: 'p@ss^^|한글 +/=' });
  assert.notEqual(sealValue(a, 'same', now), sealValue(a, 'same', now), '같은 값도 매번 다르게 암호화');
  assert.equal(openValue(token, find, now + 9 * 60000)?.value, 'p@ss^^|한글 +/=', '10분 안에는 풀린다');
  assert.equal(openValue(token, find, now + 11 * 60000), null, '10분이 지나면 풀리지 않는다');
  assert.equal(openValue(token, id => ({ ...a, webhookSecret: 'whsec_changed' }), now), null, '키가 바뀌면 풀리지 않는다');
  assert.equal(openValue(token, () => null, now), null, '모르는 제휴사');
  const bad = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
  assert.equal(openValue(bad, find, now), null, '변조');
  for (const junk of ['', 'abc', '!!!!', 'A'.repeat(200)]) assert.equal(openValue(junk, find, now), null);
  assert.equal(openValue(sealValue(b, 'x', now), find, now).partner, b);
});

// ───────── 호출 방식: 계정 연결 ─────────
test('호출 방식: 아이디·비밀번호 연결 — 인증번호 방식은 막고, 중복 아이디·하루 시도 횟수를 확인한다', () => {
  const { state, partner } = setup();
  const u = member(state), other = member(state, '다른회원');
  assert.throws(() => S.linkPartner(state, u, partner.id, 'seller01'), /아이디와 비밀번호/);
  assert.throws(() => S.callLinkStart(state, u, 'cloud', 'seller01'), /아이디·비밀번호 방식으로 연동된 웹하드가 아닙니다/);
  assert.throws(() => S.callLinkStart(state, u, partner.id, 'a b'), /아이디를 확인/);
  const linked = link(state, u, partner.id, 'Seller01', 70000);
  assert.equal(linked.verified, true);
  assert.equal(linked.balance, 70000, '조회로 받은 웹하드 보유 포인트');
  assert.equal(S.partnerAvailable(state, u, partner.id), 70000);
  assert.equal(hooks(state, partner.id).length, 0, '연결 관련 웹훅은 보내지 않는다');
  assert.throws(() => S.callLinkStart(state, other, partner.id, 'seller01'), /다른 회원이 연결한/, '대소문자만 다른 같은 아이디');
  assert.throws(() => S.callLinkStart(state, u, partner.id, 'seller02'), /이미 연결된/);
  for (let i = 0; i < 10; i++) S.callLinkStart(state, other, partner.id, 'try' + i);
  assert.throws(() => S.callLinkStart(state, other, partner.id, 'try99'), /오늘 연결 시도/);
  assert.throws(() => S.callPassword(''), /비밀번호/);
  assert.throws(() => S.callPassword('x'.repeat(101)), /비밀번호/);
  assert.equal(S.callPassword('pw'), 'pw');
  assert.equal(JSON.stringify(state).includes('"password":"pw"'), false);
});

// ───────── 호출 방식: 전환 신청 ─────────
test('호출 방식: 전환 신청 — 호출 전에는 적립하지 않고, 성공해야 수수료를 뺀 포인트가 미확정으로 들어온다', () => {
  const { state, partner } = setup({ feeRate: 30 });
  const u = member(state);
  link(state, u, partner.id);
  assert.throws(() => S.callExchangeStart(state, u, partner.id, 1000), /2,000 P 이상/);
  assert.throws(() => S.callExchangeStart(state, u, partner.id, 20000000), /10,000,000 P 이하/);
  const attempt = S.callExchangeStart(state, u, partner.id, 10001);
  assert.match(attempt.id, /^\d{20}$/, '교환 고유키: 숫자 20자리');
  assert.equal(attempt.points, 7000, '30% 수수료 · 소수점 아래 버림');
  assert.equal(attempt.status, 'calling');
  assert.equal(state.transactions.filter(row => row.partner === partner.id).length, 0, '호출 전에는 원장에 아무것도 없다');
  assert.equal(S.balances(state, u).unconfirmed, 0);
  assert.throws(() => S.callExchangeStart(state, u, partner.id, 5000), /결과를 확인하고 있습니다/, '진행 중인 신청이 있으면 새로 신청할 수 없다');
  const done = S.callExchangeFinish(state, attempt.id, { result: 'ok', balance: 89999 });
  assert.equal(done.row.status, 'held');
  assert.equal(done.row.points, 7000);
  assert.equal(done.row.source, 10001);
  assert.equal(done.row.transferId, attempt.id);
  assert.equal(done.row.call, true);
  assert.equal(S.balances(state, u).unconfirmed, 7000);
  assert.equal(S.partnerAvailable(state, u, partner.id), 89999, '응답의 잔여 포인트를 기억');
  assert.equal(attempt.status, 'done');
  assert.deepEqual(S.callExchangeFinish(state, attempt.id, { result: 'ok' }).row, undefined, '같은 결과가 다시 와도 두 번 적립하지 않는다');
  assert.equal(S.balances(state, u).unconfirmed, 7000);
  assert.equal(S.feePercent(state.partners.find(p => p.id === partner.id)), 30);
  assert.equal(S.callPoints({ flow: 'call', feeRate: 0 }, 1234), 1234);
  assert.equal(S.callPoints({ flow: 'call', feeRate: 5.5 }, 10000), 9450);
  assert.equal(S.callPoints({ flow: 'call', divisor: 2 }, 10000), 5000, '수수료율을 정하지 않으면 교환 비율에서 계산');
});
test('호출 방식: 웹하드가 거절하면 적립 없이 닫고 바로 다시 신청할 수 있다', () => {
  const { state, partner } = setup();
  const u = member(state);
  link(state, u, partner.id);
  const attempt = S.callExchangeStart(state, u, partner.id, 4000);
  S.callExchangeFinish(state, attempt.id, { result: 'refused', code: '04', message: '웹하드 보유 포인트가 부족합니다.' });
  assert.equal(attempt.status, 'refused');
  assert.equal(attempt.code, '04');
  assert.equal(state.transactions.filter(row => row.partner === partner.id).length, 0);
  assert.equal(hooks(state, partner.id).length, 0, '거절된 신청은 취소를 보낼 필요가 없다');
  assert.ok(S.callExchangeStart(state, u, partner.id, 4000));
});
test('호출 방식: 응답이 없으면 적립하지 않고 웹하드에 취소를 예약한다 — 취소가 받아들여지면 닫힌다', () => {
  const { state, partner } = setup();
  const u = member(state);
  link(state, u, partner.id);
  const attempt = S.callExchangeStart(state, u, partner.id, 10000);
  S.callExchangeFinish(state, attempt.id, { result: 'unknown', error: 'TIMEOUT' });
  assert.equal(attempt.status, 'unknown');
  assert.equal(S.balances(state, u).unconfirmed, 0, '차감 여부를 모르면 적립하지 않는다');
  const [hook] = hooks(state, partner.id, 'transfer.canceled');
  assert.ok(hook && hook.data.transferId === attempt.id && hook.data.attempt === true);
  assert.equal(hook.status, 'retry', '바로 보내지 않고 기다렸다 보낸다');
  assert.ok(hook.next > Date.now() + 30000);
  assert.ok(state.notifications.some(item => item.to === 'admin' && item.text.includes(attempt.id)));
  assert.ok(state.notifications.some(item => item.to === u && /결과를 확인하고 있어요/.test(item.text)));
  assert.throws(() => S.unlinkPartner(state, u, partner.id), /결과를 확인 중인 전환 신청/);
  assert.throws(() => S.deleteAccount(state, u, { password: 'abcd1234' }), /결과를 확인 중인 웹하드 전환 신청/);
  // 회원 화면 데이터에는 확인 중인 내 신청만, 필요한 값만 내려간다
  const view = S.snapshot(state, S.account(state, u), { demo: false });
  assert.deepEqual(Object.keys(view.callAttempts[0]).sort(), ['date', 'id', 'partner', 'points', 'source', 'status']);
  // 웹하드가 취소에 00으로 답함
  S.callNoticeDone(state, hook, { ok: true, code: '00' });
  assert.equal(attempt.status, 'voided');
  assert.ok(attempt.notices.C);
  assert.ok(state.notifications.some(item => item.to === u && /처리되지 않았어요/.test(item.text)));
  assert.ok(S.callExchangeStart(state, u, partner.id, 10000), '닫힌 뒤에는 다시 신청할 수 있다');
  assert.equal(S.snapshot(state, S.account(state, u), { demo: false }).callAttempts.filter(item => item.id === attempt.id).length, 0);
});
test('호출 방식: 취소도 확인되지 않으면 최고 관리자가 확인한 결과로 마감한다', () => {
  const { state, partner } = setup();
  const u = member(state);
  link(state, u, partner.id);
  const first = S.callExchangeStart(state, u, partner.id, 10000);
  S.callExchangeFinish(state, first.id, { result: 'unknown' });
  const [hook] = hooks(state, partner.id, 'transfer.canceled');
  S.callNoticeDone(state, hook, { ok: false, final: false });
  assert.equal(state.notifications.filter(item => item.to === 'admin' && /통지 실패/.test(item.text)).length, 0, '재시도 중에는 알리지 않는다');
  S.callNoticeDone(state, hook, { ok: false, final: true, code: '09' });
  assert.equal(first.status, 'unknown', '웹하드가 거절한 취소로는 닫지 않는다');
  assert.ok(state.notifications.some(item => item.to === 'admin' && /통지 실패/.test(item.text) && /결과 코드 09/.test(item.text)));
  assert.throws(() => S.resolveCallAttempt(state, u, first.id, 'credit', '확인'), /최고 관리자/);
  assert.throws(() => S.resolveCallAttempt(state, 'a1', first.id, 'credit', ''), /확인 근거/);
  assert.throws(() => S.resolveCallAttempt(state, 'a1', first.id, 'maybe', '확인'), /처리 결과/);
  // 차감 확인 → 적립. 아직 보내지 않은 자동 취소는 멈춘다.
  const second = S.callExchangeStart; // (이름만 빌려 둔다)
  hook.status = 'retry';
  S.resolveCallAttempt(state, 'a1', first.id, 'credit', '웹하드 확인: 차감됨');
  assert.equal(first.status, 'done');
  assert.equal(hook.status, 'skipped', '적립으로 마감했으면 웹하드로 취소가 나가지 않는다');
  assert.equal(S.balances(state, u).unconfirmed, 5000);
  assert.ok(state.audit.some(item => item.action === '전환 시도 적립 처리' && item.target === first.id));
  assert.throws(() => S.resolveCallAttempt(state, 'a1', first.id, 'void', '다시'), /확인이 필요한 전환 신청이 아닙니다/);
  // 차감 안 됨 → 닫기
  const third = second(state, u, partner.id, 6000);
  S.callExchangeFinish(state, third.id, { result: 'unknown' });
  S.resolveCallAttempt(state, 'a1', third.id, 'void', '웹하드 확인: 차감 내역 없음');
  assert.equal(third.status, 'voided');
  assert.equal(S.balances(state, u).unconfirmed, 5000);
});
test('호출 방식: 호출 중에 머문 신청(서버 재시작 등)은 결과 불명으로 넘긴다', () => {
  const { state, partner } = setup();
  const u = member(state);
  link(state, u, partner.id);
  const attempt = S.callExchangeStart(state, u, partner.id, 4000);
  assert.equal(S.sweepCallAttempts(state, Date.now() + 10000), 0, '방금 시작한 호출은 건드리지 않는다');
  assert.equal(S.sweepCallAttempts(state, Date.now() + 120000), 1);
  assert.equal(attempt.status, 'unknown');
  assert.equal(hooks(state, partner.id, 'transfer.canceled').length, 1);
});
test('호출 방식: 호출하는 사이 회원이 정지되면 적립하지 않고 웹하드에 바로 취소를 보낸다', () => {
  const { state, partner } = setup();
  const u = member(state);
  link(state, u, partner.id);
  const attempt = S.callExchangeStart(state, u, partner.id, 4000);
  S.setMemberStatus(state, 'a1', u, 'suspended');
  S.callExchangeFinish(state, attempt.id, { result: 'ok', balance: 96000 });
  assert.equal(attempt.status, 'unknown');
  assert.equal(attempt.deducted, true);
  assert.equal(hooks(state, partner.id, 'transfer.canceled')[0].status, 'queued', '차감이 확실하므로 기다리지 않고 보낸다');
  assert.equal(state.transactions.filter(row => row.partner === partner.id).length, 0);
});

// ───────── 호출 방식: 확정·통지·취소 ─────────
test('호출 방식: 확정 자동 승인 → 매체승인·교환완료 통지를 한 번씩 순서대로 쌓는다', () => {
  const { state, partner } = setup({ autoApprove: true });
  const u = member(state);
  link(state, u, partner.id);
  const { attempt } = exchangeOk(state, u, partner.id, 20000);
  const confirm = S.requestConfirm(state, u, partner.id, 10000);
  assert.equal(confirm.status, 'approved', '자동 승인');
  assert.equal(confirm.by, S.autoActor(partner.id));
  assert.equal(S.actorName(state, confirm.by), '포인트디스크 자동 승인');
  assert.equal(S.balances(state, u).available, 10000);
  assert.equal(hooks(state, partner.id, 'points.confirm_requested').length, 0, '사용 요청 웹훅은 이 규격에 없다');
  const sent = hooks(state, partner.id).map(item => item.event).reverse();
  assert.deepEqual(sent, ['transfer.approved', 'transfer.completed']);
  assert.deepEqual(hooks(state, partner.id)[0].data, { transferId: attempt.id, member: 'seller01' });
  // 어댑터가 통지를 호출 주소로 바꾼다
  const target = pointree.outbound({ partner, hook: hooks(state, partner.id, 'transfer.approved')[0], seal: value => `E(${value})` });
  assert.equal(decodeURIComponent(target.url), `https://wh.example.com/point.php?ex_code=E(${attempt.id})&ex_status=S&user_op=D&user_mode=A`);
  assert.equal(pointree.outbound({ partner, hook: { event: 'settlement.issued', data: {} }, seal: String }), null, '정산 통지는 이 규격에 없으므로 보내지 않는다');
});
test('호출 방식: 일부만 확정하면 매체승인만, 전부 확정되면 교환완료 — 자동 승인도 고액은 2차 승인', () => {
  const { state, partner } = setup({ autoApprove: true });
  const u = member(state);
  link(state, u, partner.id);
  exchangeOk(state, u, partner.id, 8000);
  S.requestConfirm(state, u, partner.id, 1000);
  assert.deepEqual(hooks(state, partner.id).map(item => item.event), ['transfer.approved']);
  S.requestConfirm(state, u, partner.id, 3000);
  assert.deepEqual(hooks(state, partner.id).map(item => item.event).reverse(), ['transfer.approved', 'transfer.completed']);
  // 고액(2차 승인 기준 10만 P 초과): 자동 승인이어도 최고 관리자 승인 전에는 반영·통지하지 않는다
  const big = exchangeOk(state, u, partner.id, 400000);
  const ask = S.requestConfirm(state, u, partner.id, 200000);
  assert.equal(ask.status, 'pending');
  assert.ok(ask.partnerApproved && /고액/.test(ask.review));
  assert.equal(hooks(state, partner.id).filter(item => item.data.transferId === big.attempt.id).length, 0);
  S.approveConfirm(state, 'a1', ask.id);
  assert.deepEqual(hooks(state, partner.id).filter(item => item.data.transferId === big.attempt.id).map(item => item.event).reverse(), ['transfer.approved', 'transfer.completed']);
});
test('호출 방식: 자동 승인을 끄면 웹하드 담당자가 승인하고, 거절하면 미확정으로 돌아온다 (통지 없음)', () => {
  const { state, partner } = setup({ autoApprove: false });
  const u = member(state);
  link(state, u, partner.id);
  exchangeOk(state, u, partner.id, 8000);
  const ask = S.requestConfirm(state, u, partner.id, 4000);
  assert.equal(ask.status, 'pending');
  assert.ok(state.notifications.some(item => item.to === 'partner:' + partner.id && /사용 승인 요청/.test(item.text)));
  S.rejectConfirm(state, S.apiActor(partner.id), ask.id, '확인 필요');
  assert.equal(S.balances(state, u).unconfirmed, 4000);
  assert.equal(hooks(state, partner.id).length, 0);
  const again = S.requestConfirm(state, u, partner.id, 4000);
  S.approveConfirm(state, S.apiActor(partner.id), again.id);
  assert.deepEqual(hooks(state, partner.id).map(item => item.event).reverse(), ['transfer.approved', 'transfer.completed']);
});
test('호출 방식: 확정 전 전환은 회원·운영팀이 웹하드로 되돌릴 수 있고, 일부라도 확정하면 되돌릴 수 없다', () => {
  const { state, partner } = setup({ autoApprove: true });
  const u = member(state), other = member(state, '남의회원');
  link(state, u, partner.id);
  const one = exchangeOk(state, u, partner.id, 6000);
  assert.throws(() => S.cancelMyTransfer(state, other, partner.id, one.attempt.id), /찾을 수 없습니다/, '남의 전환');
  S.cancelMyTransfer(state, u, partner.id, one.attempt.id);
  assert.equal(one.row.status, 'canceled');
  assert.equal(S.balances(state, u).unconfirmed, 0);
  assert.deepEqual(hooks(state, partner.id).map(item => [item.event, item.data.transferId]), [['transfer.canceled', one.attempt.id]]);
  assert.throws(() => S.cancelMyTransfer(state, u, partner.id, one.attempt.id), /되돌릴 수 없습니다/);
  const two = exchangeOk(state, u, partner.id, 8000);
  S.requestConfirm(state, u, partner.id, 1000);
  assert.throws(() => S.cancelMyTransfer(state, u, partner.id, two.attempt.id), /되돌릴 수 없습니다/);
  assert.throws(() => S.cancelTransfer(state, 'a1', two.attempt.id, '취소', partner.id), /전환 1건 전체만/);
  const three = exchangeOk(state, u, partner.id, 4000);
  S.cancelTransfer(state, 'a1', three.attempt.id, '운영팀 취소', partner.id);
  assert.ok(hooks(state, partner.id, 'transfer.canceled').some(item => item.data.transferId === three.attempt.id), '운영팀 취소도 웹하드에 통지');
  // 표준 규격(웹하드가 보내 준) 전환은 회원이 되돌릴 수 없다
  const sent = S.linkPartner(state, u, 'cloud', 'cloud_user');
  S.confirmLink(state, u, 'cloud', sent.code);
  S.transferIn(state, 'cloud', { transferId: 'STD-1', member: 'cloud_user', source: 3000, points: 3000 });
  assert.throws(() => S.cancelMyTransfer(state, u, 'cloud', 'STD-1'), /찾을 수 없습니다/);
});
test('호출 방식: 제휴사 설정 — 호출 주소 형식, 수수료율 범위, 회원 화면에 내려가지 않는 값', () => {
  const { state, partner } = setup();
  const base = { divisor: 2, min: 2000, active: true };
  assert.throws(() => S.updatePartner(state, 'a1', partner.id, { ...base, callUrl: 'ftp://wh.example.com/point.php' }), /http:\/\/ 또는 https:\/\//);
  assert.throws(() => S.updatePartner(state, 'a1', partner.id, { ...base, callUrl: 'https://user:pw@wh.example.com/point.php' }), /계정 정보/);
  assert.throws(() => S.updatePartner(state, 'a1', partner.id, { ...base, callUrl: 'http://127.0.0.1/point.php' }), /내부망/);
  assert.throws(() => S.updatePartner(state, 'a1', partner.id, { ...base, callUrl: '' }), /호출 주소를 입력해야/);
  assert.throws(() => S.updatePartner(state, 'a1', partner.id, { ...base, feeRate: 96 }), /0~95%/);
  S.updatePartner(state, 'a1', partner.id, { ...base, callUrl: 'http://www.wh.example.com/point.php', feeRate: 33.33 });
  const saved = state.partners.find(item => item.id === partner.id);
  assert.equal(saved.callUrl, 'http://www.wh.example.com/point.php', '오래된 연동을 위해 http도 받는다');
  assert.equal(saved.feeRate, 33.3, '소수 첫째 자리까지');
  const seen = S.snapshot(state, null).partners.find(item => item.id === partner.id);
  assert.ok(!('callUrl' in seen) && !('autoApprove' in seen) && seen.flow === 'call' && seen.feeRate === 33.3);
  assert.ok(state.audit.some(item => item.action === '웹하드 호출 주소 변경'));
  // 운영진 화면에서 직접 전환 등록은 막는다 (웹하드 차감과 짝이 맞지 않게 됨)
  S.createStaff(state, 'a1', { role: 'partner', partnerId: partner.id, name: '담당', email: 'pd@example.com', password: 'Manager2026pw' });
  const manager = state.accounts.find(item => item.email === 'pd@example.com');
  assert.throws(() => dispatch(state, manager.id, 'partnerTransfer', { transferId: 'X1', member: 'seller01', source: 2000, points: 1000 }, { demo: true }), /직접 등록할 수 없습니다/);
});
test('호출 방식: 서버 없는 데모에서는 웹하드 호출을 흉내 내고, 운영 모드에서 호출 주소가 없으면 막는다', () => {
  const state = S.normalize(S.freshState(), true);
  const partner = S.createPartner(state, 'a1', { name: '데모호출', divisor: 2, min: 2000 });
  S.updatePartner(state, 'a1', partner.id, { divisor: 2, min: 2000, active: true, flow: 'call', feeRate: 40, autoApprove: true });
  const u = member(state);
  assert.throws(() => dispatch(state, u, 'callLink', { partnerId: partner.id, loginId: 'demo_user', password: '' }, { demo: true }), /비밀번호/);
  const linked = dispatch(state, u, 'callLink', { partnerId: partner.id, loginId: 'demo_user', password: 'pw' }, { demo: true });
  assert.equal(linked.verified, true);
  assert.ok(linked.balance >= 10000, '데모 웹하드 잔액');
  assert.equal(dispatch(state, u, 'callBalance', { partnerId: partner.id, password: 'pw' }, { demo: true }).balance, linked.balance);
  const row = dispatch(state, u, 'callExchange', { partnerId: partner.id, amount: 10000, password: 'pw' }, { demo: true });
  assert.equal(row.status, 'held');
  assert.equal(row.points, 6000);
  assert.equal(S.partnerAvailable(state, u, partner.id), linked.balance - 10000);
  assert.throws(() => dispatch(state, u, 'callExchange', { partnerId: partner.id, amount: linked.balance, password: 'pw' }, { demo: true }), /보유 포인트가 부족/);
  // 서버(운영 모드): 호출 주소가 있는 웹하드는 입력값만 확인하고 서버가 이어서 호출한다
  const live = dispatch(state, u, 'callExchange', { partnerId: partner.id, amount: 2000, password: 'pw' }, { demo: false, callLive: () => true });
  assert.equal(live.calling, true);
  assert.match(live.exCode, /^\d{20}$/);
  assert.equal(JSON.stringify(state).includes('"pw"'), false, '비밀번호는 데이터에 남지 않는다');
  const other = member(state, '운영회원');
  assert.throws(() => dispatch(state, other, 'callLink', { partnerId: partner.id, loginId: 'someone', password: 'pw' }, { demo: false, callLive: () => false }), /호출 주소가 아직 설정되지/);
});

// ───────── 수수료: 전체 일괄 · 회원별 개별 ─────────
test('수수료: 회원별 개별 출금 수수료가 전체 설정·등급 할인보다 먼저 적용된다', () => {
  const state = S.normalize(S.freshState(), true);
  assert.equal(S.feeRateFor(state, 'u1'), 5.5);
  S.setMemberFees(state, 'a1', 'u1', { withdraw: 2.2 });
  assert.equal(S.feeRateFor(state, 'u1'), 2.2);
  assert.equal(S.feeFor(state, 'u1', 10000), 220);
  assert.equal(S.feeRateFor(state, 'u2'), 5.5, '다른 회원은 그대로');
  state.settings.gradeFeeDiscount = true;
  assert.equal(S.feeRateFor(state, 'u1'), 2.2, '등급 할인보다 개별 수수료가 먼저');
  S.updateSettings(state, 'a1', { withdrawFeeRate: 7 });
  assert.equal(S.feeRateFor(state, 'u1'), 2.2, '전체 설정을 바꿔도 개별 수수료는 유지');
  S.setMemberFees(state, 'a1', 'u1', { withdraw: 0 });
  assert.equal(S.feeRateFor(state, 'u1'), 0, '0%도 개별 값으로 인정');
  assert.ok(state.audit.some(item => item.action === '회원 개별 수수료' && /출금 수수료/.test(item.detail)));
  assert.ok(state.notifications.some(item => item.to === 'u1' && /수수료 안내/.test(item.text)));
  S.setMemberFees(state, 'a1', 'u1', { withdraw: '' });
  assert.equal(S.account(state, 'u1').fees, undefined);
  state.settings.gradeFeeDiscount = false;
  assert.equal(S.feeRateFor(state, 'u1'), 7, '비우면 전체 설정으로');
  assert.throws(() => S.setMemberFees(state, 'a1', 'u1', { withdraw: 31 }), /0~30%/);
  assert.throws(() => S.setMemberFees(state, 'a1', 'u1', { withdraw: -1 }), /0~30%/);
  assert.throws(() => S.setMemberFees(state, 'u2', 'u1', { withdraw: 1 }), /최고 관리자/);
  assert.throws(() => S.setMemberFees(state, 'a1', 'a1', { withdraw: 1 }), /회원을 찾을 수 없습니다/);
  const audits = state.audit.length;
  S.setMemberFees(state, 'a1', 'u1', { withdraw: '' });
  assert.equal(state.audit.length, audits, '바뀐 것이 없으면 기록하지 않는다');
});
test('수수료: 출금 신청에 개별 수수료율이 기록된다', () => {
  const state = S.normalize(S.freshState(), true);
  const id = state.accounts.find(item => item.role === 'user' && item.bank?.verified && S.balances(state, item.id).withdrawable >= 20000)?.id;
  assert.ok(id, '출금 가능한 데모 회원');
  S.setMemberFees(state, 'a1', id, { withdraw: 1.5 });
  const row = S.withdraw(state, id, 20000);
  assert.equal(row.feeRate, 1.5);
  assert.equal(row.fee, 300);
});
test('수수료: 선물 수수료 — 전체 설정과 회원별 개별 설정, 받는 분에게는 수수료를 뺀 금액', () => {
  const state = S.normalize(S.freshState(), true);
  const sender = state.accounts.find(item => item.role === 'user' && S.balances(state, item.id).withdrawable >= 20000 && state.transactions.some(row => row.userId === item.id && row.type === 'exchange' && row.status === 'complete'));
  const receiver = state.accounts.find(item => item.role === 'user' && item.id !== sender.id && item.status === 'active');
  const before = { s: S.balances(state, sender.id).available, r: S.balances(state, receiver.id).available };
  const free = S.gift(state, sender.id, receiver.email, 2000);
  assert.equal(free.fee, undefined, '기본은 수수료 없음');
  assert.equal(S.balances(state, receiver.id).available, before.r + 2000);
  S.updateSettings(state, 'a1', { giftFeeRate: 10 });
  assert.equal(S.giftFeeRateFor(state, sender.id), 10);
  const paid = S.gift(state, sender.id, receiver.email, 3000);
  assert.equal(paid.fee, 300);
  assert.equal(paid.feeRate, 10);
  assert.equal(S.balances(state, sender.id).available, before.s - 5000, '보내는 쪽은 보낸 금액만큼');
  assert.equal(S.balances(state, receiver.id).available, before.r + 2000 + 2700, '받는 쪽은 수수료를 뺀 금액');
  S.setMemberFees(state, 'a1', sender.id, { gift: 0 });
  assert.equal(S.gift(state, sender.id, receiver.email, 1000).fee, undefined, '개별 0%면 무료');
  assert.throws(() => S.updateSettings(state, 'a1', { giftFeeRate: 40 }), /0~30%/);
  assert.equal(S.snapshot(state, null).settings.giftFeeRate, 10, '선물 수수료율은 화면에 공개');
  assert.equal(S.runLedgerCheck(state, 'a1').count, 0, '원장 점검 이상 없음');
});
test('수수료: 탈퇴하면 개별 수수료 설정도 지운다', () => {
  const state = S.normalize(S.freshState(), true);
  const created = S.signup(state, { name: '탈퇴예정', email: 'bye@example.com', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
  state.session = null;
  S.setMemberFees(state, 'a1', created.id, { withdraw: 1 });
  S.deleteAccount(state, created.id, { password: 'abcd1234' });
  assert.equal(S.account(state, created.id).fees, undefined);
  assert.throws(() => S.setMemberFees(state, 'a1', created.id, { withdraw: 1 }), /회원을 찾을 수 없습니다/);
});
