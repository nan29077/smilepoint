// 2026-11-26 2차 점검 보고서 수정 검증: 정산 조정, 보너스 기준·추천 월 상한, 알림 메일 대기열, 이메일 인증,
// 운영 초기 메인 통계, 정적 파일 압축·캐시, 화면 파일 버전 일치
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { dispatch } from './actions.js';
import * as S from './state.js';
import { landing } from './views/site.js';

const fresh = () => S.freshState();
const member = (state, partnerId, loginId, extra = {}) => {
  const created = S.signup(state, { name: '테스트회원', email: `${loginId}@test.kr`, password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true, ...extra });
  const link = S.linkPartner(state, created.id, partnerId, loginId);
  S.confirmLink(state, created.id, partnerId, link.code);
  return created;
};
const exchange = (state, userId, partnerId, loginId, points, id) => {
  S.transferIn(state, partnerId, { transferId: id, member: loginId, source: points, points });
  const confirm = S.requestConfirm(state, userId, partnerId, points);
  S.approveConfirm(state, 'a1', confirm.id);
};

// 4주 전에 승인된 교환을 하나 만든다 (그 주는 아직 정산서가 없는 '발행할 기간'이 된다).
// 데모 데이터만으로는 요일에 따라(토·일요일 등) 발행 전인 지난 기간이 하나도 없어서, 아래 두 테스트가 날짜에 따라 실패했다 (14차 점검).
let pastSeq = 0;
const pastExchange = (state, partnerId, points = 3000) => {
  const loginId = 'past' + ++pastSeq;
  const created = member(state, partnerId, loginId);
  S.transferIn(state, partnerId, { transferId: 'PAST' + pastSeq, member: loginId, source: points, points });
  const confirm = S.requestConfirm(state, created.id, partnerId, points);
  S.approveConfirm(state, 'a1', confirm.id);
  const when = S.dayAdd(S.kstDay(), -28) + 'T03:00:00.000Z';
  for (const row of state.transactions.filter(item => item.confirmId === confirm.id)) row.updated = row.date = when;
};

test('3-1 입금 전 정산서: 포함된 교환을 회수하면 정산 금액을 다시 계산하고 웹하드에 알린다', () => {
  const state = fresh();
  const statement = state.statements[0];
  const [row] = S.statementRows(state, statement.partner, statement.from, statement.to);
  const before = statement.points;
  S.ackStatement(state, 'p2', statement.id);
  S.reverseExchange(state, 'a1', row.id, '판매 취소');
  assert.equal(statement.points, before - row.points);
  assert.equal(statement.gross, before - row.points);
  assert.equal(statement.adjustments[0].exchangeId, row.id);
  assert.ok(!statement.ack, '웹하드 재확인 필요');
  assert.equal(S.receivables(state, statement.partner).issued, before - row.points);
  assert.ok(state.webhooks.some(hook => hook.event === 'settlement.adjusted' && hook.data.statementId === statement.id));
  assert.ok(state.notifications.some(item => item.to === 'partner:' + statement.partner && /조정되었습니다/.test(item.text)));
  assert.equal(S.statementPeriods(state, statement.partner).find(p => p.from === statement.from).changed, false);
});

test('3-1 입금 후 정산서: 회수 금액을 다음 정산서에서 차감하고, 정산서를 취소하면 차감도 되돌린다', () => {
  const state = fresh();
  const statement = state.statements[0];
  pastExchange(state, statement.partner);
  const [row] = S.statementRows(state, statement.partner, statement.from, statement.to);
  S.markStatementPaid(state, 'a1', statement.id, {});
  const paidPoints = statement.points;
  S.reverseExchange(state, 'a1', row.id, '판매 취소');
  assert.equal(statement.points, paidPoints, '입금 끝난 정산서 금액은 그대로');
  assert.equal(S.pendingAdjust(state, statement.partner), row.points);
  assert.equal(S.receivables(state, statement.partner).carry, row.points);
  const next = S.statementPeriods(state, statement.partner, 12).find(p => !p.current && !p.record && p.live.count);
  assert.ok(next, '다음에 발행할 기간이 있어야 한다');
  const issued = S.issueStatement(state, 'a1', statement.partner, next.from);
  assert.equal(issued.gross, next.live.points);
  assert.equal(issued.deduct, Math.min(row.points, next.live.points));
  assert.equal(issued.points, issued.gross - issued.deduct);
  assert.equal(issued.deductions[0].exchangeId, row.id);
  assert.equal(S.pendingAdjust(state, statement.partner), row.points - issued.deduct);
  assert.equal(S.statementPeriods(state, statement.partner, 12).find(p => p.from === next.from).changed, false, '차감은 변동으로 보지 않는다');
  S.cancelStatement(state, 'a1', issued.id, '다시 발행');
  assert.equal(S.pendingAdjust(state, statement.partner), row.points, '취소하면 차감이 다음 정산서로 돌아간다');
});

test('3-1 차감할 금액이 정산 금액보다 크면 나머지는 다음으로 넘긴다', () => {
  const state = fresh();
  pastExchange(state, 'cloud');
  state.settleAdjust = [{ id: 'ADJ-x', partner: 'cloud', exchangeId: 'SP-x', statementId: 'old', points: 99999999, at: new Date().toISOString(), by: 'a1' }];
  const next = S.statementPeriods(state, 'cloud', 12).find(p => !p.current && !p.record && p.live.count);
  const issued = S.issueStatement(state, 'a1', 'cloud', next.from);
  assert.equal(issued.points, 0);
  assert.equal(issued.deduct, next.live.points);
  assert.equal(S.pendingAdjust(state, 'cloud'), 99999999 - next.live.points);
});

test('3-2 가입·추천 보너스는 교환 누적이 기준 금액 이상일 때 지급한다', () => {
  const state = fresh();
  assert.equal(state.settings.bonusMinExchange, 10000);
  const created = member(state, 'cloud', 'bonus01', { referral: 'SMILE3070' });
  const referralsBefore = S.referralsThisMonth(state, 'u1');
  exchange(state, created.id, 'cloud', 'bonus01', 3000, 'B1');
  assert.equal(S.balances(state, created.id).pending, 1500, '3,000 P로는 아직 지급 안 됨');
  assert.equal(S.referralsThisMonth(state, 'u1'), referralsBefore);
  exchange(state, created.id, 'cloud', 'bonus01', 7000, 'B2');
  assert.equal(S.balances(state, created.id).pending, 0, '누적 10,000 P가 되면 지급');
  assert.equal(S.balances(state, created.id).available, 10000 + 1500);
  assert.equal(S.referralsThisMonth(state, 'u1'), referralsBefore + 1);
});

test('3-2 추천 보너스는 한 달 상한까지만 지급하고, 넘으면 추천인에게 알린다', () => {
  const state = fresh();
  state.settings.referralMonthlyCap = 2;
  state.settings.bonusMinExchange = 1000;
  const already = S.referralsThisMonth(state, 'u1');
  state.settings.referralMonthlyCap = already + 2;
  for (let i = 0; i < 4; i++) {
    const created = member(state, 'cloud', `cap0${i}x`, { referral: 'SMILE3070' });
    exchange(state, created.id, 'cloud', `cap0${i}x`, 1000, 'C' + i);
    assert.equal(S.balances(state, created.id).pending, 0, '가입자 본인 보너스는 상한과 무관');
  }
  assert.equal(S.referralsThisMonth(state, 'u1'), already + 2);
  assert.equal(state.accounts.filter(item => item.referralPaid === 'capped').length, 2);
  assert.ok(state.notifications.some(item => item.to === 'u1' && /한도/.test(item.text)));
  assert.throws(() => S.updateSettings(state, 'a1', { bonusMinExchange: -1 }), /0 이상/);
  S.updateSettings(state, 'a1', { bonusMinExchange: 5000, referralMonthlyCap: 0 });
  assert.deepEqual([state.settings.bonusMinExchange, state.settings.referralMonthlyCap], [5000, 0]);
  assert.ok('bonusMinExchange' in S.snapshot(state, null).settings, '안내 문구에 쓰는 값은 공개');
});

test('3-3 알림 메일 대기열: 이메일 알림을 켠 회원만, 샘플 알림은 제외, 운영진 화면 데이터에 없음', () => {
  const state = fresh();
  assert.deepEqual(state.mailQueue, [], '샘플 알림은 메일로 보내지 않는다');
  S.notify(state, 'u1', '테스트 알림', 'app/user/activity');
  assert.equal(state.mailQueue.length, 1);
  assert.equal(state.mailQueue[0].to, 'user@smilepoint.kr');
  S.account(state, 'u1').notify.email = false;
  S.notify(state, 'u1', '두 번째');
  S.notify(state, 'admin', '운영 알림');
  S.notify(state, 'partner:green', '웹하드 알림');
  assert.equal(state.mailQueue.length, 1, '수신 거부·운영진 알림은 메일로 보내지 않는다');
  S.requestReset(state, 'user@smilepoint.kr');
  const admin = S.snapshot(state, S.account(state, 'a1'));
  assert.ok(!('mailQueue' in admin) && !('verifies' in admin) && !('resets' in admin));
});

test('3-4 이메일 인증: 가입 직후 미인증, 서버가 요구하면 출금·선물 차단, 링크로 인증', () => {
  const state = fresh();
  const created = member(state, 'cloud', 'verify01');
  assert.equal(created.emailVerified, false);
  assert.equal(S.emailVerified(S.account(state, 'u1')), true, '기존·샘플 회원은 인증된 것으로 본다');
  exchange(state, created.id, 'cloud', 'verify01', 20000, 'V1');
  S.account(state, created.id).bank = { bank: '국민은행', number: '5554443332', holder: '테스트회원', verified: true };
  assert.throws(() => dispatch(state, created.id, 'withdraw', { amount: 10000 }, { emailVerify: true }), error => error.status === 403 && error.code === 'email_unverified');
  assert.throws(() => dispatch(state, created.id, 'gift', { email: 'user@smilepoint.kr', amount: 1000 }, { emailVerify: true }), error => error.code === 'email_unverified');
  const issued = dispatch(state, created.id, 'requestEmailVerify', {}, { demo: true });
  assert.match(issued.token, /^[\w-]{16,}$/);
  assert.throws(() => S.verifyEmail(state, 'wrong-token-1234567890'), /만료/);
  dispatch(state, null, 'verifyEmail', { token: issued.token }, {});
  assert.equal(S.account(state, created.id).emailVerified, true);
  assert.throws(() => S.requestEmailVerify(state, created.id), /이미 인증/);
  assert.equal(dispatch(state, created.id, 'withdraw', { amount: 10000 }, { emailVerify: true }).status, 'pending');
  // 메일을 보낼 수 없는 환경(emailVerify 꺼짐)에서는 요구하지 않는다
  const other = member(state, 'cloud', 'verify02');
  assert.equal(S.account(state, other.id).emailVerified, false);
  assert.throws(() => dispatch(state, other.id, 'withdraw', { amount: 10000 }, {}), error => error.code !== 'email_unverified');
});

test('3-5 운영 모드 메인: 회원이 적으면 숫자 대신 서비스 특징, 데모는 숫자', () => {
  const state = fresh();
  const demoHtml = landing({ ...state, server: { mode: 'server', demo: true } }, 0);
  assert.match(demoHtml, /함께하는 회원/);
  const prodHtml = landing({ ...state, server: { mode: 'server', demo: false } }, 0);
  assert.doesNotMatch(prodHtml, /함께하는 회원/);
  assert.match(prodHtml, /본인 계좌로 출금/);
});

test('화면 파일 버전(?v=)이 모두 같다 — 1년 캐시되므로 하나라도 다르면 섞여서 로드된다', () => {
  const files = ['index.html', 'app.js', ...readdirSync('views').filter(name => name.endsWith('.js')).map(name => join('views', name))];
  const tags = new Set(files.flatMap(file => [...readFileSync(file, 'utf8').matchAll(/\?v=([\w.-]+)/g)].map(match => match[1])));
  assert.equal(tags.size, 1, [...tags].join(', '));
});

// ───────── 서버 ─────────
const port = 6000 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const dirs = [];
function start(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'smilepoint-fix2-'));
  dirs.push(dir);
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, WEBHOOK_DELIVERY: 'off', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.on('data', chunk => { if (String(chunk).includes('서버 http')) resolve(proc); });
    proc.on('exit', code => reject(new Error('server exited ' + code)));
    setTimeout(() => reject(new Error('timeout')), 8000);
  });
}
const stop = proc => new Promise(resolve => { if (proc.exitCode !== null) return resolve(); proc.removeAllListeners('exit'); proc.once('exit', resolve); proc.kill(); });
async function call(op, payload = {}, cookie = '') {
  const response = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', cookie }, body: JSON.stringify({ op, payload }) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie };
}
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

test('서버: 정적 파일 압축·캐시·ETag, 이메일 인증 흐름(데모)', async () => {
  const proc = await start();
  try {
    const versioned = await fetch(base + '/app.js?v=ux-1126', { headers: { 'Accept-Encoding': 'br, gzip' } });
    assert.equal(versioned.headers.get('content-encoding'), 'br');
    assert.match(versioned.headers.get('cache-control'), /immutable/);
    const raw = readFileSync('app.js', 'utf8');
    assert.equal(await versioned.text(), raw, '압축을 풀면 원본과 같다');
    const gz = await fetch(base + '/styles.css?v=ux-1126', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(gz.headers.get('content-encoding'), 'gzip');
    const html = await fetch(base + '/');
    assert.equal(html.headers.get('cache-control'), 'no-cache', 'index.html은 매번 확인');
    const again = await fetch(base + '/', { headers: { 'If-None-Match': html.headers.get('etag') } });
    assert.equal(again.status, 304);
    const image = await fetch(base + '/assets/coffee.jpg');
    assert.match(image.headers.get('cache-control'), /max-age=604800/);
    assert.equal(image.headers.get('content-encoding'), null, '이미지는 다시 압축하지 않는다');
    assert.equal((await (await fetch(base + '/api/health')).json()).emailVerify, true, '서버 데모는 이메일 인증 사용');

    const joined = await call('signup', { name: '인증회원', email: 'verify@test.kr', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.state.accounts[0].emailVerified, false);
    const blocked = await call('withdraw', { amount: 10000 }, joined.cookie);
    assert.equal(blocked.status, 403);
    assert.match(blocked.body.error, /이메일 인증/);
    const sent = await call('requestEmailVerify', {}, joined.cookie);
    assert.equal(sent.status, 200);
    const token = sent.body.result.link.split('#verify/')[1];
    assert.ok(token && !('token' in sent.body.result), '데모는 링크로, 원본 토큰 필드는 보내지 않는다');
    const done = await call('verifyEmail', { token });
    assert.equal(done.status, 200);
    const after = await call('readAll', {}, joined.cookie);
    assert.equal(after.body.state.accounts[0].emailVerified, true);
  } finally { await stop(proc); }
});

test('서버(운영, 메일 미설정): 이메일 인증을 요구하지 않고 인증 링크도 보내지 않는다', async () => {
  const proc = await start({ DEMO_MODE: 'off', ADMIN_PASSWORD: 'Owner2026pass' });
  try {
    const health = await (await fetch(base + '/api/health')).json();
    assert.equal(health.emailVerify, false);
    const joined = await call('signup', { name: '운영회원', email: 'prod@test.kr', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
    const sent = await call('requestEmailVerify', {}, joined.cookie);
    assert.equal(sent.status, 200);
    assert.deepEqual(Object.keys(sent.body.result), ['sent'], '운영에서는 링크·토큰을 화면에 보내지 않는다');
  } finally { await stop(proc); }
});

test('서버(운영, 메일 설정): 가입하면 인증 메일, 회원 알림은 알림 메일로 보낸다', async () => {
  const mails = [];
  const sink = createServer((req, res) => { let body = ''; req.on('data', c => { body += c; }); req.on('end', () => { mails.push({ auth: req.headers.authorization, ...JSON.parse(body) }); res.end('ok'); }); });
  await new Promise(resolve => sink.listen(0, '127.0.0.1', resolve));
  const proc = await start({ DEMO_MODE: 'off', ADMIN_PASSWORD: 'Owner2026pass', MAIL_WEBHOOK_URL: `http://127.0.0.1:${sink.address().port}/send`, MAIL_WEBHOOK_TOKEN: 'mailtoken', PUBLIC_URL: 'https://smile.test' });
  const wait = async (check, ms = 4000) => { const until = Date.now() + ms; while (Date.now() < until) { if (check()) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
  try {
    assert.equal((await (await fetch(base + '/api/health')).json()).emailVerify, true);
    const joined = await call('signup', { name: '메일회원', email: 'mail@test.kr', password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true });
    assert.equal(joined.status, 200);
    assert.ok(await wait(() => mails.some(m => m.kind === 'email_verify')), '인증 메일 발송');
    const verifyMail = mails.find(m => m.kind === 'email_verify');
    assert.equal(verifyMail.to, 'mail@test.kr');
    assert.equal(verifyMail.auth, 'Bearer mailtoken');
    assert.match(verifyMail.text, /https:\/\/smile\.test\/#verify\//);
    // 소유가 확인되지 않은 주소로는 인증 메일만 보낸다 (남의 이메일로 가입해도 그 사람에게 알림 메일이 가지 않는다)
    await new Promise(r => setTimeout(r, 400));
    assert.ok(!mails.some(m => m.kind === 'notification'), '인증 전에는 알림 메일을 보내지 않는다');
    const token = verifyMail.text.match(/#verify\/([\w-]+)/)[1];
    assert.equal((await call('verifyEmail', { token })).status, 200);
    assert.ok(await wait(() => mails.some(m => m.kind === 'notification' && /이메일 인증이 완료/.test(m.text))));
    // 수신 거부한 회원 제외는 3-3 단위 테스트에서 검증한다 (운영 모드에서 회원 대상 알림을 만들려면 2단계 인증이 필요한 운영진 작업이 필요)
  } finally { await stop(proc); sink.close(); }
});
