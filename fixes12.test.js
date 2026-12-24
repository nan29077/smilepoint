// 12차 점검: 잘못된 형식의 요청 값 처리 (toString 등을 가진 객체 → 서버 오류 대신 정상 거절), 감사 기록 숫자 표기, 화면 줄바꿈
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dispatch, ops, sanitizeInput } from './actions.js';
import * as S from './state.js';
import { runTypeFuzz } from './tools/type-fuzz.mjs';

test('요청 값 정리: toString·valueOf·__proto__·constructor 이름은 지우고 나머지는 그대로 둔다', () => {
  const input = JSON.parse('{"amount":1000,"name":"홍길동","nested":{"toString":1,"valueOf":2,"keep":"ok","__proto__":{"admin":true},"constructor":{"x":1}},"list":[{"toString":"x","a":1},null,"글자",3],"flag":false,"empty":null}');
  const out = sanitizeInput(input);
  assert.deepEqual(out, { amount: 1000, name: '홍길동', nested: { keep: 'ok' }, list: [{ a: 1 }, null, '글자', 3], flag: false, empty: null });
  assert.equal(Object.getPrototypeOf(out.nested), Object.prototype);
  assert.equal(String(out.nested), '[object Object]'); // 글자로 바꿔도 오류가 나지 않는다
  // 너무 깊은 값은 잘라 낸다
  let deep = 1;
  for (let i = 0; i < 50; i++) deep = { a: deep };
  assert.equal(JSON.stringify(sanitizeInput(deep)).length < 80, true);
  assert.equal(sanitizeInput('글자'), '글자');
  assert.equal(sanitizeInput(null), null);
});

test('글자·숫자 자리에 toString을 가진 객체를 보내도 서버 오류가 아니라 정해진 오류로 거절한다 (모든 기능)', () => {
  const evil = () => JSON.parse('{"toString":1,"valueOf":1}');
  const keys = ['email', 'password', 'otp', 'id', 'provider', 'token', 'partnerId', 'amount', 'method', 'loginId', 'code', 'transferId', 'productId', 'quantity', 'reason', 'message', 'name', 'phone', 'before', 'after', 'photo', 'status', 'ids', 'url', 'date',
    'member', 'source', 'points', 'memo', 'from', 'userId', 'text', 'outcome', 'note', 'withdraw', 'gift', 'reply', 'bank', 'number', 'holder', 'category', 'transaction', 'confirm', 'count', 'divisor', 'min', 'cost', 'stock', 'supplyPrice', 'sku', 'title', 'body', 'role', 'rate', 'until', 'partner', 'brand', 'type', 'approval', 'expires', 'referral', 'callUrl', 'feeRate', 'ip', 'webhook'];
  for (const op of Object.keys(ops).filter(name => name !== 'resetDemo')) {
    for (const actor of [null, 'u1', 'p1', 'a1']) {
      const state = S.normalize(S.freshState(), false);
      state.settings.requireStaffTotp = false;
      const payload = Object.fromEntries(keys.map(key => [key, evil()]));
      try { dispatch(state, actor, op, payload, { demo: true }); }
      catch (error) { assert.ok(error instanceof S.AppError, `${op} (${actor ?? '비로그인'}): ${error.stack}`); }
    }
  }
  // 대표 사례: 출금 금액에 객체
  const state = S.normalize(S.freshState(), false);
  assert.throws(() => dispatch(state, 'u1', 'withdraw', { amount: evil() }, { demo: true }), S.AppError);
});

test('잘못된 형식 입력 점검(무작위): 서버 오류·원장 이상이 생기지 않는다', { timeout: 120000 }, () => {
  for (const seed of [7, 19]) {
    const result = runTypeFuzz(seed, 3000);
    assert.deepEqual(result.found.map(item => `[${item.kind}] ${item.op}: ${item.detail.split('\n')[0]}`), [], `시드 ${seed}`);
    assert.ok(result.ok > 300, `성공한 요청이 너무 적음: ${result.ok}`);
  }
});

test('운영 설정 변경 감사 기록의 선물 한도에 천 단위 쉼표를 쓴다', () => {
  const state = S.normalize(S.freshState(), false);
  S.updateSettings(state, 'a1', { dailyGiftLimit: 100000 });
  assert.match(state.audit[0].detail, /선물 한도 100,000 P/);
});

test('화면: 한글 줄바꿈 기본값(낱말 단위)과 거래 이름 칸 줄바꿈', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  assert.match(css, /\nbody \{[^}]*word-break: keep-all;[^}]*overflow-wrap: anywhere;/);
  assert.match(css, /td\.tx \{ white-space: normal;/);
  assert.match(readFileSync(new URL('./views/ui.js', import.meta.url), 'utf8'), /<td class="tx"><strong>/);
});

test('선물 거래 이름: 회원 상세의 최근 거래처럼 이름을 미리 붙이지 않은 목록에서도 받는 분·보낸 분 이름이 나온다', async () => {
  const { transactionLabel } = await import('./views/ui.js');
  const state = S.normalize(S.freshState(), false);
  S.gift(state, 'u1', 'haneul@example.com', 1000, '');
  assert.equal(transactionLabel(state, state.transactions.find(row => row.type === 'gift_out')), '받는 분 김하늘');
  assert.equal(transactionLabel(state, state.transactions.find(row => row.type === 'gift_in')), '보낸 분 스마일 회원');
});

// ───────── 서버 ─────────
const dir = mkdtempSync(join(tmpdir(), 'smilepoint-f12-'));
const port = 4950 + Math.floor(Math.random() * 400);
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
const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('서버: toString을 가진 객체가 든 요청에 500이 아니라 4xx로 답하고, 서버 로그에 오류를 남기지 않는다', { timeout: 30000 }, async () => {
  const child = await start();
  try {
    const evil = '{"toString":1,"valueOf":1}';
    // 서비스 API: 서버의 사전 검사(로그인 시도 제한 키 계산)에서 쓰는 email
    const login = await post('/api/action', `{"op":"login","payload":{"email":${evil},"password":${evil}}}`);
    assert.equal(login.status, 401);
    const user = await post('/api/action', { op: 'loginAs', payload: { id: 'u1' } });
    const cookie = user.headers.get('set-cookie').split(';')[0];
    for (const [op, payload] of [['withdraw', `{"amount":${evil}}`], ['callLink', `{"partnerId":${evil},"loginId":${evil},"password":${evil}}`], ['gift', `{"email":${evil},"amount":${evil},"message":${evil}}`], ['callExchange', `{"partnerId":${evil},"amount":${evil},"password":${evil}}`]]) {
      const res = await post('/api/action', `{"op":"${op}","payload":${payload}}`, { cookie });
      assert.ok(res.status >= 400 && res.status < 500, `${op}: HTTP ${res.status}`);
    }
    // 자유 입력 칸(문의 내용 등)은 값이 글자로 바뀌어 접수될 수 있다 — 서버 오류(500)만 아니면 된다
    assert.ok((await post('/api/action', `{"op":"openTicket","payload":{"category":${evil},"message":${evil}}}`, { cookie })).status < 500);
    const admin = await post('/api/action', { op: 'loginAs', payload: { id: 'a1' } });
    const adminCookie = admin.headers.get('set-cookie').split(';')[0];
    for (const [op, payload] of [['updatePartner', `{"partnerId":${evil},"adapter":${evil},"flow":${evil}}`], ['retryPayout', `{"id":${evil}}`], ['createProduct', `{"name":${evil},"cost":${evil}}`], ['resolveCoupon', `{"id":${evil}}`]]) {
      const res = await post('/api/action', `{"op":"${op}","payload":${payload}}`, { cookie: adminCookie });
      assert.ok(res.status >= 400 && res.status < 500, `${op}: HTTP ${res.status}`);
    }
    // 제휴사 서버 API
    const key = JSON.parse(readFileSync(join(dir, 'db.json'), 'utf8')).partners.find(item => item.id === 'green').apiKey;
    const transfer = await post('/api/v1/transfers', `{"transferId":${evil},"member":${evil},"source":${evil},"points":${evil},"memo":${evil}}`, { 'X-Api-Key': key });
    assert.ok(transfer.status >= 400 && transfer.status < 500, `transfers: HTTP ${transfer.status}`);
    const cancel = await post('/api/v1/transfers/nope/cancel', `{"reason":${evil}}`, { 'X-Api-Key': key });
    assert.ok(cancel.status >= 400 && cancel.status < 500, `cancel: HTTP ${cancel.status}`);
    const settle = await post('/api/v1/settlements/2026-12-01', `{"count":${evil},"amount":${evil}}`, { 'X-Api-Key': key });
    assert.ok(settle.status >= 400 && settle.status < 500, `settlements: HTTP ${settle.status}`);
    assert.equal(child.errors.trim(), '', '서버 오류 기록이 없어야 한다');
  } finally { await stop(child); rmSync(dir, { recursive: true, force: true }); }
});
