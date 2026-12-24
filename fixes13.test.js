// 13차: 로그인 기록·다른 기기 로그아웃, 쿠폰 만료 임박 알림, 호출 방식 웹하드 연결 테스트
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dispatch } from './actions.js';
import * as S from './state.js';

const fresh = () => { const state = S.normalize(S.freshState(), false); state.settings.requireStaffTotp = false; return state; };
const chromeWin = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const safariPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

test('기기 이름: 운영체제 · 브라우저로 줄여 표시한다', () => {
  assert.equal(S.deviceLabel(chromeWin), 'Windows · Chrome');
  assert.equal(S.deviceLabel(safariPhone), 'iPhone · Safari');
  assert.equal(S.deviceLabel('Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36'), 'Android · 삼성 인터넷');
  assert.equal(S.deviceLabel('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36 KAKAOTALK 10.8.0'), 'Android · 카카오톡');
  assert.equal(S.deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0'), 'Mac · Edge');
  assert.equal(S.deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Whale/4.29 Safari/537.36'), 'Mac · 웨일');
  assert.equal(S.deviceLabel(''), '알 수 없는 기기');
  assert.equal(S.deviceLabel({}), 'Windows · 브라우저'.replace('Windows', '기타')); // 글자가 아닌 값도 오류 없이
  assert.equal(S.maskIp('211.234.56.78'), '211.234.•••.•••');
  assert.equal(S.maskIp('::ffff:10.1.2.3'), '10.1.•••.•••');
  assert.equal(S.maskIp('2001:db8:85a3::8a2e:370:7334'), '2001:db8:••••');
  assert.equal(S.maskIp(''), '');
});

test('로그인 기록: 로그인할 때마다 남기고, 처음 보는 기기에서 로그인하면 본인에게 알린다', () => {
  const state = fresh();
  const login = ua => { state.session = null; return dispatch(state, null, 'login', { email: 'user@smilepoint.kr', password: 'smile1234' }, { demo: true, client: { ip: '211.234.56.78', ua } }); };
  const alerts = () => state.notifications.filter(item => item.to === 'u1' && /새 기기에서 로그인/.test(item.text));
  login(chromeWin);
  const me = S.account(state, 'u1');
  assert.equal(me.logins.length, 1);
  assert.deepEqual({ method: me.logins[0].method, device: me.logins[0].device, ip: me.logins[0].ip }, { method: 'email', device: 'Windows · Chrome', ip: '211.234.56.78' });
  assert.equal(alerts().length, 0, '첫 로그인은 알리지 않는다');
  login(chromeWin);
  assert.equal(alerts().length, 0, '같은 기기는 알리지 않는다');
  login(safariPhone);
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0].text, /iPhone · Safari · 211\.234\.•••\.•••/);
  assert.equal(alerts()[0].link, 'app/user/profile');
  assert.deepEqual(me.logins.map(item => item.device), ['iPhone · Safari', 'Windows · Chrome', 'Windows · Chrome']);
  login(safariPhone);
  assert.equal(alerts().length, 1, '이미 본 기기는 다시 알리지 않는다');
  // 틀린 비밀번호는 기록하지 않는다
  state.session = null;
  assert.throws(() => dispatch(state, null, 'login', { email: 'user@smilepoint.kr', password: 'wrong' }, { demo: true, client: { ua: chromeWin } }), S.AppError);
  assert.equal(me.logins.length, 4);
  // 최근 20건만 보관
  for (let i = 0; i < 25; i++) login(chromeWin);
  assert.equal(me.logins.length, 20);
});

test('로그인 기록은 본인과 최고 관리자에게만 보이고, 탈퇴하면 지운다', () => {
  const state = fresh();
  S.noteLogin(state, 'u1', { ip: '1.2.3.4', ua: chromeWin });
  S.noteLogin(state, 'u2', { ip: '5.6.7.8', ua: safariPhone });
  const mine = S.snapshot(state, S.account(state, 'u1'), { demo: false });
  assert.equal(mine.accounts.find(item => item.id === 'u1').logins.length, 1);
  assert.ok(mine.accounts.filter(item => item.id !== 'u1').every(item => !('logins' in item)));
  const partner = S.snapshot(state, S.account(state, 'p1'), { demo: false });
  assert.ok(partner.accounts.filter(item => item.id !== 'p1').every(item => !('logins' in item) && !JSON.stringify(item).includes('1.2.3.4')));
  assert.equal(S.snapshot(state, S.account(state, 'a1'), { demo: false }).accounts.find(item => item.id === 'u2').logins[0].ip, '5.6.7.8');
  assert.equal(S.snapshot(state, null, { demo: false }).accounts.length, 0);
  // 탈퇴: 로그인 기록 삭제
  const user = state.accounts.find(item => item.role === 'user' && item.password && !state.transactions.some(row => row.userId === item.id && ['pending', 'processing', 'held', 'confirming'].includes(row.status)));
  S.noteLogin(state, user.id, { ip: '9.9.9.9', ua: chromeWin });
  dispatch(state, user.id, 'deleteAccount', { password: 'smile1234', confirm: '탈퇴' }, { demo: true });
  assert.equal(S.account(state, user.id).logins, undefined);
  assert.ok(!JSON.stringify(S.account(state, user.id)).includes('9.9.9.9'));
});

test('쿠폰 만료 임박 알림: 7일 이내·하루 이내에 한 번씩, 여러 장은 묶어서, 쓴 쿠폰은 알리지 않는다', () => {
  const state = fresh();
  const dayMs = 86400000, t0 = Date.now();
  for (const row of state.transactions) if (row.type === 'coupon' && row.coupon) row.coupon.used = true; // 데모 데이터의 기존 쿠폰은 빼고 본다
  const [first, second] = S.order(state, 'u1', 'coffee', 2);
  const texts = () => state.notifications.filter(item => item.to === 'u1' && /유효기간/.test(item.text)).map(item => item.text);
  assert.equal(S.couponExpiryReminders(state, t0), 0);
  assert.equal(S.couponExpiryReminders(state, t0 + 82 * dayMs), 0, '8일 남음: 아직 알리지 않는다');
  assert.equal(S.couponExpiryReminders(state, t0 + 84 * dayMs), 1);
  assert.match(texts()[0], /외 1장 쿠폰의 유효기간이 7일 이내로 남았어요/);
  assert.equal(S.couponExpiryReminders(state, t0 + 85 * dayMs), 0, '같은 단계는 다시 알리지 않는다');
  second.coupon.used = true;
  assert.equal(S.couponExpiryReminders(state, t0 + 89.5 * dayMs), 1);
  assert.match(texts()[0], /하루도 남지 않았어요/);
  assert.doesNotMatch(texts()[0], /외 \d+장/, '쓴 쿠폰은 세지 않는다');
  assert.equal(first.coupon.reminded, 1);
  assert.equal(S.couponExpiryReminders(state, t0 + 91 * dayMs), 0, '만료된 뒤에는 알리지 않는다');
  assert.equal(state.notifications.find(item => /유효기간/.test(item.text)).link, 'app/user/coupons');
  // 하루 이내로 처음 발견된 쿠폰은 하루 전 알림만 한 번
  const other = fresh();
  for (const row of other.transactions) if (row.type === 'coupon' && row.coupon) row.coupon.used = true;
  S.order(other, 'u1', 'coffee', 1);
  assert.equal(S.couponExpiryReminders(other, t0 + 89.9 * dayMs), 1);
  assert.equal(S.couponExpiryReminders(other, t0 + 89.95 * dayMs), 0);
  assert.equal(S.runLedgerCheck(state).count, 0);
});

test('웹하드 연결 테스트: 최고 관리자만, 호출 방식 제휴사만, 비밀번호는 남기지 않는다', () => {
  const state = fresh();
  const base = { divisor: 2, min: 2000, dailyLimit: 0, reviewOver: 0, creditLimit: 0, settleCycle: 'monthly', settleDue: 10 };
  // 제휴사 하나를 호출 방식으로 (진행 중인 전환이 없는 새 제휴사)
  dispatch(state, 'a1', 'createPartner', { name: '테스트디스크', type: '판매 적립', divisor: 2, min: 2000, approval: '즉시' }, { demo: true });
  const partner = state.partners.find(item => item.name === '테스트디스크');
  dispatch(state, 'a1', 'updatePartner', { ...base, partnerId: partner.id, active: false, flow: 'call', adapter: 'pointree', callUrl: 'https://wh.example.com/point.php', ip: '203.0.113.5', feeRate: 30 }, { demo: true });
  assert.throws(() => dispatch(state, 'u1', 'probePartner', { partnerId: partner.id, loginId: 'tester01', password: 'pw' }, { demo: true }), error => error.status === 403);
  assert.throws(() => dispatch(state, 'p1', 'probePartner', { partnerId: partner.id, loginId: 'tester01', password: 'pw' }, { demo: true }), error => error.status === 403);
  assert.throws(() => dispatch(state, 'a1', 'probePartner', { partnerId: 'green', loginId: 'tester01', password: 'pw' }, { demo: true }), /아이디·비밀번호 방식/);
  assert.throws(() => dispatch(state, 'a1', 'probePartner', { partnerId: partner.id, loginId: '한글 아이디', password: 'pw' }, { demo: true }), /아이디를 확인/);
  assert.throws(() => dispatch(state, 'a1', 'probePartner', { partnerId: partner.id, loginId: 'tester01', password: '' }, { demo: true }), /비밀번호를 입력/);
  // 서버가 실제로 부를 수 있으면 호출 단계로 넘긴다
  assert.deepEqual(dispatch(state, 'a1', 'probePartner', { partnerId: partner.id, loginId: ' tester01 ', password: 'secret-pw-123' }, { demo: false, callLive: () => true }), { calling: true, loginId: 'tester01' });
  // 부를 수 없으면(서버 없는 데모) 설정 상태만 알려 준다
  const offline = dispatch(state, 'a1', 'probePartner', { partnerId: partner.id, loginId: 'tester01', password: 'secret-pw-123' }, { demo: true });
  assert.equal(offline.live, false);
  assert.equal(offline.ok, false);
  assert.deepEqual(offline.steps.map(step => [step.name, step.ok]), [['호출 주소', true], ['웹하드 서버 IP', true], ['웹하드 호출', null]]);
  assert.ok(!JSON.stringify(state).includes('secret-pw-123'));
  const logs = state.audit.filter(item => item.action === '웹하드 연결 테스트');
  assert.equal(logs.length, 2);
  assert.ok(logs.every(item => item.target === '테스트디스크' && !item.detail.includes('tester01') && item.detail.startsWith('테스트 아이디 te')));
  // 호출 주소·IP가 없으면 그 단계가 실패로 표시된다
  assert.deepEqual(S.probeOffline({ id: 'x', callUrl: '', ip: '' }, false).steps.map(step => step.ok), [false, false, null]);
});

// ───────── 서버 ─────────
const dir = mkdtempSync(join(tmpdir(), 'smilepoint-f13-'));
const port = 5350 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${port}`;
function start() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, WEBHOOK_DELIVERY: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
    proc.errors = '';
    proc.stderr.on('data', chunk => { proc.errors += chunk; });
    proc.stdout.on('data', chunk => { if (String(chunk).includes('서버 http')) resolve(proc); });
    proc.on('exit', code => reject(new Error('server exited ' + code)));
    setTimeout(() => reject(new Error('timeout')), 8000);
  });
}
const stop = proc => new Promise(resolve => { proc.removeAllListeners('exit'); proc.once('exit', resolve); proc.kill(); });
const post = async (op, payload = {}, { cookie = '', ua = chromeWin } = {}) => {
  const res = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', 'User-Agent': ua, ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ op, payload }) });
  return { status: res.status, body: await res.json().catch(() => ({})), cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] };
};
const stateOf = async cookie => (await (await fetch(base + '/api/state', { headers: { cookie } })).json()).state;

test('서버: 로그인 기록에 기기·IP가 남고, [다른 기기 모두 로그아웃]은 지금 기기만 남긴다', { timeout: 30000 }, async () => {
  const child = await start();
  try {
    const pc = await post('login', { email: 'user@smilepoint.kr', password: 'smile1234' });
    assert.equal(pc.status, 200);
    const phone = await post('login', { email: 'user@smilepoint.kr', password: 'smile1234' }, { ua: safariPhone });
    const tablet = await post('login', { email: 'user@smilepoint.kr', password: 'smile1234' }, { ua: safariPhone.replace('iPhone; CPU iPhone OS', 'iPad; CPU OS') });
    let state = await stateOf(pc.cookie);
    const me = state.accounts.find(item => item.id === 'u1');
    assert.deepEqual(me.logins.map(item => item.device), ['iPad · Safari', 'iPhone · Safari', 'Windows · Chrome']);
    assert.ok(me.logins.every(item => item.ip && item.method === 'email'));
    assert.equal(state.sessionCount, 3);
    assert.equal(state.notifications.filter(item => /새 기기에서 로그인/.test(item.text)).length, 2);
    const out = await post('logoutOthers', {}, { cookie: pc.cookie });
    assert.equal(out.status, 200);
    assert.deepEqual(out.body.result, { count: 2 });
    assert.equal(out.body.state.sessionCount, 1);
    assert.equal((await stateOf(phone.cookie)).session, null, '다른 기기는 로그아웃된다');
    assert.equal((await stateOf(tablet.cookie)).session, null);
    assert.deepEqual((await stateOf(pc.cookie)).session, { accountId: 'u1' }, '지금 기기는 유지된다');
    assert.deepEqual((await post('logoutOthers', {}, { cookie: pc.cookie })).body.result, { count: 0 });
    assert.equal((await post('logoutOthers', {})).status, 401, '로그인하지 않으면 쓸 수 없다');
    // 데모 서버(실제 호출 불가)에서 연결 테스트: 설정 상태만
    const admin = await post('loginAs', { id: 'a1' });
    const probe = await post('probePartner', { partnerId: 'green', loginId: 'tester01', password: 'pw' }, { cookie: admin.cookie });
    assert.equal(probe.status, 400);
    assert.equal(child.errors.trim(), '');
  } finally { await stop(child); rmSync(dir, { recursive: true, force: true }); }
});
