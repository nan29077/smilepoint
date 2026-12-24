// 연동 모의 점검 — 가짜 외부 서버(웹하드·PG·지급대행·1원 인증·메일·소셜 로그인·쿠폰/알림톡 커넥터)를 띄우고,
// 서버를 '운영 모드'로 실행해 실제 연동 경로를 처음부터 끝까지 돌려 본다. 실제 계약 전에 우리 쪽 준비 상태를 확인하는 용도다.
//   실행: npm run sim            (끝나면 통과/실패 건수를 출력하고, 실패가 있으면 종료 코드 1)
//         npm run sim -- --keep  (임시 데이터 폴더와 서버 로그를 지우지 않고 경로를 출력)
// 서버 코드는 고치지 않고, 바깥으로 나가는 요청만 tools/sim/preload.mjs가 이 파일의 가짜 서버로 돌린다.
import { spawn } from 'node:child_process';
import { createHmac, createPublicKey, generateKeyPairSync, verify as cryptoVerify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNet } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as S from '../state.js';
import { signPut, unpack } from '../backup-remote.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.argv.includes('--keep');
const verbose = process.argv.includes('--verbose');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hmac = (secret, text) => createHmac('sha256', secret).update(text).digest('hex');
const freePort = () => new Promise(resolve => { const s = createNet().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// ───────── 결과 기록 ─────────
const results = [];
let section = '';
const begin = name => { section = name; console.log(`\n■ ${name}`); };
function check(label, ok, detail = '') {
  results.push({ section, label, ok: !!ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && detail ? `\n      → ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)}` : ''}`);
  return !!ok;
}
async function until(test, ms = 6000, step = 60) {
  const end = Date.now() + ms;
  for (;;) { const value = await test(); if (value) return value; if (Date.now() > end) return null; await sleep(step); }
}

// ───────── 가짜 외부 서버 ─────────
const world = {
  mails: [], hooks: [], payoutCalls: [], payoutMode: 'accept', payouts: new Map(), bankCalls: [], bankMode: 'ok',
  s3: [], s3Mode: 'ok',
  toss: new Map(), tossCalls: [], oauthProfiles: new Map(), oauthCalls: [], unlinks: [], hookMode: new Map(), secrets: new Map(), down: new Set(),
  // 포인트리 호환 규격 웹하드의 장부: 판매자 계정·포인트, 교환 고유키별 상태
  pointree: { ip: '203.0.113.77', decodePath: '/api/v1/dec', mode: 'ok', cancelMode: 'ok', calls: [], decodes: [], exchanges: new Map(),
    accounts: { seller01: { pass: 'Wh!pass^^|1', point: 100000 }, buyer02: { pass: 'buyerpw', point: 5000, seller: false }, victim77: { pass: 'victim-pass', point: 30000 }, other88: { pass: 'other-pass', point: 30000 } } },
};
const secrets = { toss: 'test_sk_sim', payoutKey: 'payout-key-sim', payoutSecret: 'payout-sign-sim', payoutHook: 'payout-webhook-sim', mail: 'mail-token-sim', bank: 'bank-token-sim',
  voucher: 'voucher-connector-token-0123456789abcdef', alimtalk: 'alimtalk-connector-token-0123456789abcd' };
const apple = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const backupKey = 'a1'.repeat(32); // 모의 점검용 백업 암호화 키 (64자리 16진수)
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const readAll = request => new Promise(resolve => { const chunks = []; request.on('data', c => chunks.push(c)); request.on('end', () => resolve(Buffer.concat(chunks))); });

const worldServer = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://world');
  const rawBytes = await readAll(request);
  const raw = rawBytes.toString('utf8');
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = Object.fromEntries(new URLSearchParams(raw)); }
  const send = (status, data) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  const auth = String(request.headers.authorization ?? '');
  const path = url.pathname;
  if (verbose) console.log('    [world]', request.method, path);

  // S3 호환 백업 저장소: 서명(v4)을 같은 규칙으로 다시 계산해 맞는지 확인하고 보관한다
  if (path.startsWith('/s3/')) {
    const rawBody = rawBytes;
    const objectKey = decodeURIComponent(path.replace(/^\/s3\/sim-backups\//, ''));
    const amzDate = String(request.headers['x-amz-date'] ?? '');
    const when = new Date(`${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`);
    const expected = signPut({ endpoint: worldUrl + '/s3', bucket: 'sim-backups', region: 'kr-standard', accessKey: 'SIMACCESS', secretKey: 'sim-secret' }, objectKey, rawBody, when);
    const entry = { method: request.method, key: objectKey, body: rawBody, signed: expected.headers.Authorization === request.headers.authorization };
    world.s3.push(entry);
    if (world.s3Mode === 'deny') { response.writeHead(403, { 'Content-Type': 'application/xml' }); return response.end('<Error><Code>AccessDenied</Code></Error>'); }
    if (!entry.signed) { response.writeHead(403); return response.end('<Error><Code>SignatureDoesNotMatch</Code></Error>'); }
    response.writeHead(200); return response.end();
  }
  // 메일 발송 대행
  if (path === '/mail') {
    if (auth !== 'Bearer ' + secrets.mail) return send(401, { error: 'unauthorized' });
    world.mails.push(body);
    return send(world.down.has('mail') ? 500 : 200, { ok: true });
  }
  // 1원 인증 (펌뱅킹)
  if (path === '/bank') {
    world.bankCalls.push({ auth, body });
    if (auth !== 'Bearer ' + secrets.bank) return send(401, { error: 'unauthorized' });
    if (world.bankMode === 'refuse') return send(422, { message: '예금주가 일치하지 않습니다' });
    if (world.bankMode === 'down') return send(500, { message: 'bank gateway error' });
    return send(200, { ok: true });
  }
  // 지급대행
  if (path === '/payout/transfers' && request.method === 'POST') {
    const call = { auth, signature: request.headers['x-signature'], idempotency: request.headers['idempotency-key'], body, raw };
    world.payoutCalls.push(call);
    if (auth !== 'Bearer ' + secrets.payoutKey) return send(401, { error: 'unauthorized' });
    if (world.payouts.has(body.transferId)) return send(200, world.payouts.get(body.transferId)); // 멱등: 같은 거래번호는 한 번만 송금
    const mode = world.payoutMode;
    if (mode === 'refuse') return send(422, { status: 'FAILED', message: '수취 계좌 오류' });
    const record = { transferKey: 'TK-' + body.transferId, status: mode === 'paid' ? 'COMPLETED' : 'ACCEPTED', transferId: body.transferId, amount: body.amount };
    world.payouts.set(body.transferId, record);
    if (mode === 'silent') return send(500, { message: 'gateway timeout' }); // 실제로는 접수됐지만 응답을 못 준 경우
    return send(200, record);
  }
  const payoutGet = /^\/payout\/transfers\/(.+)$/.exec(path);
  if (payoutGet) {
    const record = world.payouts.get(decodeURIComponent(payoutGet[1]));
    return record ? send(200, record) : send(404, { status: 'UNKNOWN' });
  }
  // 토스페이먼츠
  if (path.startsWith('/toss/')) {
    world.tossCalls.push({ method: request.method, path, auth, idempotency: request.headers['idempotency-key'], body });
    if (auth !== 'Basic ' + Buffer.from(secrets.toss + ':').toString('base64')) return send(401, { code: 'UNAUTHORIZED_KEY', message: '인증 실패' });
    if (path === '/toss/v1/payments/confirm') {
      const { paymentKey, orderId, amount } = body;
      if (String(paymentKey).startsWith('pk_reject')) return send(400, { code: 'REJECT_CARD_COMPANY', message: '카드사에서 거절했습니다' });
      const payment = { paymentKey, orderId, totalAmount: amount, status: 'DONE', method: '카드' };
      world.toss.set(paymentKey, payment);
      if (String(paymentKey).startsWith('pk_silent')) return send(500, { code: 'UNKNOWN', message: 'timeout' }); // 승인은 됐지만 응답을 못 준 경우
      return send(200, payment);
    }
    const cancel = /^\/toss\/v1\/payments\/([^/]+)\/cancel$/.exec(path);
    if (cancel) {
      const payment = world.toss.get(decodeURIComponent(cancel[1]));
      if (!payment) return send(404, { code: 'NOT_FOUND_PAYMENT', message: '없는 결제' });
      if (String(payment.paymentKey).startsWith('pk_nocancel')) return send(403, { code: 'NOT_CANCELABLE_PAYMENT', message: '취소할 수 없는 결제입니다' });
      payment.status = 'CANCELED';
      return send(200, payment);
    }
    const get = /^\/toss\/v1\/payments\/([^/]+)$/.exec(path);
    if (get) { const payment = world.toss.get(decodeURIComponent(get[1])); return payment ? send(200, payment) : send(404, { code: 'NOT_FOUND_PAYMENT' }); }
    return send(404, { code: 'NOT_FOUND' });
  }
  // 소셜 로그인
  if (path.startsWith('/oauth/')) {
    const [, , host, ...rest] = path.split('/');
    const route = '/' + rest.join('/');
    world.oauthCalls.push({ host, route, body, auth });
    const profileOf = token => world.oauthProfiles.get(String(token).replace(/^Bearer /, '').replace(/^tok-/, ''));
    if (host === 'kauth.kakao.com' && route === '/oauth/token') return send(200, { access_token: 'tok-' + body.code });
    if (host === 'kapi.kakao.com' && route === '/v2/user/me') { const p = profileOf(auth); return p ? send(200, { id: p.id, kakao_account: { email: p.email, is_email_valid: true, is_email_verified: p.verified !== false, profile: { nickname: p.name } } }) : send(401, {}); }
    if (host === 'kapi.kakao.com' && route === '/v1/user/unlink') { world.unlinks.push({ auth, body }); return send(200, { id: body.target_id }); }
    if (host === 'nid.naver.com' && route === '/oauth2.0/token') return send(200, { access_token: 'tok-' + body.code });
    if (host === 'openapi.naver.com' && route === '/v1/nid/me') { const p = profileOf(auth); return p ? send(200, { resultcode: '00', response: { id: p.id, name: p.name, email: p.email } }) : send(401, {}); }
    if (host === 'oauth2.googleapis.com' && route === '/token') return send(200, { access_token: 'tok-' + body.code });
    if (host === 'openidconnect.googleapis.com' && route === '/v1/userinfo') { const p = profileOf(auth); return p ? send(200, { sub: p.id, name: p.name, email: p.email, email_verified: true }) : send(401, {}); }
    if (host === 'appleid.apple.com' && route === '/auth/token') {
      // Apple은 client_secret(JWT·ES256)을 검증한다 — 우리 서버가 만든 서명이 맞는지 실제로 확인한다.
      const [head, payload, signature] = String(body.client_secret ?? '').split('.');
      let valid = false;
      try { valid = cryptoVerify('sha256', Buffer.from(`${head}.${payload}`), { key: createPublicKey(apple.publicKey.export({ type: 'spki', format: 'pem' })), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')); } catch {}
      const claims = valid ? JSON.parse(Buffer.from(payload, 'base64url').toString()) : {};
      world.oauthCalls.at(-1).appleSecretValid = valid && claims.iss === 'SIMTEAM123' && claims.sub === 'kr.sim.web' && claims.aud === 'https://appleid.apple.com';
      if (!world.oauthCalls.at(-1).appleSecretValid) return send(400, { error: 'invalid_client' });
      const p = world.oauthProfiles.get(body.code);
      const idToken = `${b64({ alg: 'ES256', kid: 'sim' })}.${b64({ iss: 'https://appleid.apple.com', aud: 'kr.sim.web', exp: Math.floor(Date.now() / 1000) + 600, sub: p.id, email: p.email, email_verified: 'true' })}.sig`;
      return send(200, { id_token: idToken });
    }
    return send(404, {});
  }
  // 포인트리 호환 규격 웹하드 (pointdisk.sim.test/point.php): 우리 서버가 GET으로 부르고, 암호화된 값은 우리 디코딩 주소로 풀어 쓴다
  if (path === '/hook/pointdisk.sim.test/point.php') {
    const wh = world.pointree;
    const q = url.searchParams;
    const call = { query: Object.fromEntries(q), method: request.method, at: Date.now() };
    wh.calls.push(call);
    const xml = (result, point = 0) => { call.result = result; response.writeHead(200, { 'Content-Type': 'text/xml; charset=euc-kr' }); response.end(`<?xml version="1.0" encoding="euc-kr"?>\n<information>\n<result>${result}</result>\n<point>${point}</point>\n</information>`); };
    if (wh.mode === 'down') return send(503, { error: 'maintenance' });
    // 웹하드 서버가 하는 일: 받은 값을 스마일 포인트 디코딩 주소로 보내 풀어 쓴다 (자기 서버 IP에서 호출)
    // 매뉴얼의 권장대로 값마다 따로 푼다 (비밀번호에 구분자와 같은 특수문자가 있어도 깨지지 않게)
    const decode = async tokens => {
      const out = [];
      for (const token of tokens) {
        const res = await fetch(`${base}${wh.decodePath}?data=${token}`, { headers: { 'X-Forwarded-For': wh.ip } });
        wh.decodes.push({ status: res.status });
        if (!res.ok) return null;
        out.push(await res.text());
      }
      return out;
    };
    const op = q.get('user_op'), status = q.get('ex_status');
    if (op === 'C' || op === 'M') {
      const plain = await decode([q.get('user_id'), q.get('user_pass'), ...(q.get('ex_code') ? [q.get('ex_code')] : [])]);
      if (!plain) return xml('09');
      const [id, pass, code] = plain;
      Object.assign(call, { id, code });
      const account = wh.accounts[id];
      if (!account) return xml('01');
      if (account.pass !== pass) return xml('02');
      if (account.seller === false) return xml('91');
      if (op === 'C') return xml('00', account.point);
      const amount = Number(q.get('user_point'));
      if (wh.exchanges.has(code)) return xml('00', account.point); // 같은 교환 고유키는 한 번만 차감
      if (amount > account.point) return xml('04', account.point);
      account.point -= amount;
      wh.exchanges.set(code, { id, amount, status: 'N', log: ['N'] });
      if (wh.mode === 'silent') { call.result = 'silent'; return send(500, { error: 'timeout' }); } // 차감은 됐지만 응답을 못 준 경우
      return xml('00', account.point);
    }
    const plain = await decode([q.get('ex_code')]);
    const exchange = plain && wh.exchanges.get(plain[0]);
    call.code = plain?.[0];
    if (!exchange) return xml('09');
    if (status === 'C') {
      if (wh.cancelMode === 'refuse') return xml('09');
      if (exchange.status !== 'C') { wh.accounts[exchange.id].point += exchange.amount; exchange.status = 'C'; exchange.log.push('C'); }
      return xml('00', wh.accounts[exchange.id].point);
    }
    exchange.status = status; exchange.log.push(status);
    return xml('00', wh.accounts[exchange.id].point);
  }
  // 웹하드 웹훅 수신 서버
  if (path.startsWith('/hook/')) {
    const host = path.split('/')[2];
    const entry = { host, path: '/' + path.split('/').slice(3).join('/'), headers: request.headers, raw, body, at: Date.now() };
    const secret = world.secrets.get(host);
    const timestamp = String(request.headers['x-smilepoint-timestamp'] ?? '');
    entry.signed = !!secret && request.headers['x-smilepoint-signature'] === 'sha256=' + hmac(secret, `${timestamp}.${raw}`) && Math.abs(Date.now() / 1000 - Number(timestamp)) < 300;
    world.hooks.push(entry);
    if (world.down.has(host)) return send(503, { error: 'maintenance' });
    const mode = world.hookMode.get(host);
    const reply = typeof mode === 'function' ? mode(entry) : null;
    return send(reply?.status ?? 200, reply?.body ?? { received: true });
  }
  send(404, { error: 'not_found' });
});

// ───────── 서버 실행 ─────────
const dataDir = mkdtempSync(join(tmpdir(), 'smilepoint-sim-'));
let serverProc = null, serverLog = '', base = '', port = 0, worldUrl = '';
function serverEnv(extra = {}) {
  return {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, DEMO_MODE: 'off', TRUST_PROXY: 'on', PUBLIC_URL: `http://localhost:${port}`,
    ADMIN_EMAIL: 'owner@sim.test', ADMIN_PASSWORD: 'Owner2026pass', SIM_WORLD: worldUrl,
    KAKAO_CLIENT_ID: 'kakao-id', KAKAO_CLIENT_SECRET: 'kakao-secret', KAKAO_ADMIN_KEY: 'kakao-admin', NAVER_CLIENT_ID: 'naver-id', NAVER_CLIENT_SECRET: 'naver-secret',
    GOOGLE_CLIENT_ID: 'google-id', GOOGLE_CLIENT_SECRET: 'google-secret',
    APPLE_CLIENT_ID: 'kr.sim.web', APPLE_TEAM_ID: 'SIMTEAM123', APPLE_KEY_ID: 'SIMKEY1234', APPLE_PRIVATE_KEY: apple.privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\n/g, '\\n'),
    PG_PROVIDER: 'toss', TOSS_CLIENT_KEY: 'test_ck_sim', TOSS_SECRET_KEY: secrets.toss, TOSS_API_URL: worldUrl + '/toss',
    PAYOUT_API_URL: worldUrl + '/payout', PAYOUT_API_KEY: secrets.payoutKey, PAYOUT_API_SECRET: secrets.payoutSecret, PAYOUT_WEBHOOK_SECRET: secrets.payoutHook, PAYOUT_PROVIDER_NAME: '모의펌뱅킹',
    MAIL_WEBHOOK_URL: worldUrl + '/mail', MAIL_WEBHOOK_TOKEN: secrets.mail, BANK_VERIFY_URL: worldUrl + '/bank', BANK_VERIFY_TOKEN: secrets.bank,
    VOUCHER_ENABLED: 'on', VOUCHER_CONNECTOR_TOKEN: secrets.voucher, ALIMTALK_ENABLED: 'on', ALIMTALK_CONNECTOR_TOKEN: secrets.alimtalk,
    WEBHARD_ADAPTER_DIR: join(root, 'tools', 'sim', 'adapters'), WEBHARD_CALL_CANCEL_DELAY_MS: '800',
    BACKUP_S3_ENDPOINT: worldUrl + '/s3', BACKUP_S3_BUCKET: 'sim-backups', BACKUP_S3_REGION: 'kr-standard', BACKUP_S3_ACCESS_KEY: 'SIMACCESS', BACKUP_S3_SECRET_KEY: 'sim-secret', BACKUP_ENCRYPTION_KEY: backupKey, ...extra,
  };
}
function startServer(extra = {}, { expectFail = false } = {}) {
  return new Promise((resolve, reject) => {
    let log = '';
    const proc = spawn(process.execPath, ['--import', './tools/sim/preload.mjs', 'server.mjs'], { cwd: root, env: serverEnv(extra), stdio: ['ignore', 'pipe', 'pipe'] });
    const onData = chunk => { log += chunk; serverLog += chunk; if (!expectFail && /서버 http:\/\/localhost:\d+/.test(log) && /카드 충전:/.test(log)) setTimeout(() => resolve({ proc, log: () => log }), 150); };
    proc.stdout.on('data', onData); proc.stderr.on('data', onData);
    proc.on('exit', code => expectFail ? resolve({ code, log: () => log }) : reject(new Error('서버가 종료되었습니다 (code ' + code + ')\n' + log.slice(-1500))));
    setTimeout(() => reject(new Error('서버 시작 시간 초과\n' + log.slice(-1500))), 15000).unref();
  });
}
const stopServer = proc => new Promise(resolve => { if (!proc || proc.exitCode !== null) return resolve(); proc.removeAllListeners('exit'); proc.once('exit', resolve); proc.kill('SIGTERM'); });

// ───────── 클라이언트 ─────────
let ipSeq = 10;
function client(ip = `198.51.100.${ipSeq++}`) {
  const jar = {};
  const cookie = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const absorb = response => { for (const line of response.headers.getSetCookie?.() ?? []) { const [pair] = line.split(';'); const i = pair.indexOf('='); const name = pair.slice(0, i), value = pair.slice(i + 1); if (value) jar[name] = value; else delete jar[name]; } };
  return {
    ip, jar,
    async call(op, payload = {}) {
      const response = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', 'X-Forwarded-For': ip, Cookie: cookie() }, body: JSON.stringify({ op, payload }) });
      absorb(response);
      const data = await response.json().catch(() => ({}));
      return { status: response.status, ...data };
    },
    async state() { const response = await fetch(base + '/api/state', { headers: { 'X-Forwarded-For': ip, Cookie: cookie() } }); return response.json(); },
    async get(path, options = {}) { const response = await fetch(base + path, { redirect: 'manual', ...options, headers: { 'X-Forwarded-For': ip, Cookie: cookie(), ...(options.headers ?? {}) } }); absorb(response); return response; },
  };
}
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const unbase32 = text => { let bits = 0, value = 0; const out = []; for (const c of text) { value = (value << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
function totp(secret, offset = 0) {
  const message = Buffer.alloc(8); message.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const digest = createHmac('sha1', unbase32(secret)).update(message).digest();
  const at = digest[19] & 15;
  return String((digest.readUInt32BE(at) & 0x7fffffff) % 1000000).padStart(6, '0');
}
// 웹하드 서버 역할: API 키로 /api/v1 호출 (signed면 요청 서명 포함)
function webhard(partner, { ip = '203.0.113.50', signed = false } = {}) {
  return async (method, path, body, { key = partner.key, from = ip, headers = {} } = {}) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const sign = signed ? { 'X-SmilePoint-Timestamp': timestamp, 'X-SmilePoint-Signature': 'sha256=' + hmac(partner.secret, `${timestamp}.${method}./api/v1${path}.${raw}`) } : {};
    const response = await fetch(base + '/api/v1' + path, { method, headers: { 'X-Api-Key': key, 'Content-Type': 'application/json', 'X-Forwarded-For': from, ...sign, ...headers }, ...(raw ? { body: raw } : {}) });
    return { status: response.status, data: await response.json().catch(() => ({})) };
  };
}
const hooksFor = (host, event) => world.hooks.filter(item => item.host === host && (!event || item.body?.event === event || item.body?.type === event));
const lastHook = (host, event) => hooksFor(host, event).at(-1);
const balanceOf = async member => { const { state } = await member.state(); return state.me?.balance ?? state.balance ?? null; };

// ───────── 시나리오 ─────────
async function main() {
  await new Promise(resolve => worldServer.listen(0, '127.0.0.1', resolve));
  worldUrl = `http://127.0.0.1:${worldServer.address().port}`;
  port = await freePort();
  base = `http://127.0.0.1:${port}`;

  begin('1. 시작 설정 점검');
  {
    const bad = await startServer({ PAYOUT_API_URL: 'payout.example.com/api' }, { expectFail: true });
    check('주소 형식이 틀린 연동 설정(PAYOUT_API_URL)은 서버가 시작하지 않고 이유를 알려 준다', bad.code !== 0 && /PAYOUT_API_URL/.test(bad.log()), bad.log().slice(-300));
    check('시작 실패 안내는 오류 추적 없이 이유 한 줄로 나온다', /\[시작 실패\] PAYOUT_API_URL/.test(bad.log()) && !/at file:\/\//.test(bad.log()), bad.log().slice(-300));
    const badMap = await startServer({ VOUCHER_PRODUCT_MAP: '{bad json' }, { expectFail: true });
    check('쿠폰 상품 코드 설정(VOUCHER_PRODUCT_MAP) 형식 오류를 알려 준다', badMap.code !== 0 && /VOUCHER_PRODUCT_MAP/.test(badMap.log()), badMap.log().slice(-300));
    const shortToken = await startServer({ VOUCHER_CONNECTOR_TOKEN: 'short' }, { expectFail: true });
    check('짧은 커넥터 연결 키는 거절한다', shortToken.code !== 0 && /32자/.test(shortToken.log()), shortToken.log().slice(-300));
    const badBackup = await startServer({ BACKUP_S3_SECRET_KEY: '' }, { expectFail: true });
    check('외부 백업 설정이 일부만 있으면 빠진 항목을 알려 주고 시작하지 않는다', badBackup.code !== 0 && /BACKUP_S3_SECRET_KEY/.test(badBackup.log()), badBackup.log().slice(-300));
    const badKey = await startServer({ BACKUP_ENCRYPTION_KEY: 'short' }, { expectFail: true });
    check('백업 암호화 키 형식이 틀리면 시작하지 않는다', badKey.code !== 0 && /BACKUP_ENCRYPTION_KEY/.test(badKey.log()), badKey.log().slice(-300));
    const badPg = await startServer({ TOSS_SECRET_KEY: 'live_sk_x' }, { expectFail: true });
    check('PG 테스트/라이브 키가 섞이면 시작하지 않는다', badPg.code !== 0 && /테스트\/라이브/.test(badPg.log()), badPg.log().slice(-300));
  }
  const started = await startServer();
  serverProc = started.proc;
  {
    const log = started.log();
    check('운영 모드로 시작하고 연동 상태 요약을 출력한다', /운영 모드|DEMO_MODE=off|운영/.test(log) && /카드 충전: 토스페이먼츠 \(테스트\).*메일: 연동.*1원 인증: 연동.*쿠폰 공급사: 연동.*알림톡: 연동/.test(log), log.slice(-600));
    check('출금 지급대행 연동 상태를 출력한다', /출금 지급: 모의펌뱅킹 \(API 연동\)/.test(log), log.slice(-400));
    check('업체 규격 어댑터(acme)를 읽어 등록한다', /웹하드 연동 어댑터: 표준 \+ acme/.test(log), log.slice(-400));
    check('https가 아닌 PUBLIC_URL을 경고한다 (모의 점검은 http로 돌리므로 경고가 나와야 정상)', /\[연동 점검\] PUBLIC_URL이 https가 아닙니다/.test(log), log.slice(-400));
    check('상품 코드가 연결된 쿠폰 상품이 없음을 경고한다', /\[연동 점검\] 쿠폰 공급사: 공급사 상품 코드가 연결된 상품이 없습니다/.test(log), log.slice(-400));
    const health = await (await fetch(base + '/api/health')).json();
    check('공개 상태값: 소셜 4종·PG·메일·1원 인증·쿠폰·알림톡 모두 연동으로 표시', health.demo === false && Object.values(health.oauth).every(Boolean) && Object.keys(health.oauth).length === 4 && health.pg?.mode === 'test' && health.mail && health.bankVerify && health.coupon && health.alimtalk, health);
    check('공개 상태값에는 운영 내부 정보(지급대행·경고)가 없다', !('payout' in health) && !('warnings' in health));
  }

  begin('2. 최고 관리자: 2단계 인증 · 제휴사 · 상품 · 설정');
  const admin = client('198.51.100.1');
  let r = await admin.call('login', { email: 'owner@sim.test', password: 'Owner2026pass' });
  check('최고 관리자 로그인', r.status === 200, r);
  r = await admin.call('createPartner', { name: '알파디스크', type: '판매 적립', divisor: 2, min: 2000 });
  check('2단계 인증 전에는 운영 기능이 막힌다', r.status === 403 && r.need === 'totp', r);
  r = await admin.call('setupTotp');
  const adminSecret = r.result?.secret;
  r = await admin.call('enableTotp', { code: totp(adminSecret ?? 'A') });
  check('2단계 인증 설정', r.status === 200, r);
  const partners = {};
  for (const [id, name, host] of [['alpha', '알파디스크', 'alpha.sim.test'], ['beta', '베타하드', 'beta.sim.test'], ['acme', 'ACME디스크', 'acme.sim.test']]) {
    r = await admin.call('createPartner', { name, type: '판매 적립', divisor: 2, min: 2000, approval: '즉시' });
    const created = (r.state?.partners ?? []).find(item => item.name === name);
    partners[id] = { id: created?.id, name, host };
    if (!check(`제휴사 등록: ${name}`, r.status === 200 && created && created.active === false && !created.apiKey, r.error ?? created)) continue;
  }
  // 제휴사 설정: 웹훅 주소(운영팀 등록) · 허용 IP · 요청 서명 · 즉시 응답 · 업체 규격 · 운영 시작
  const policy = { divisor: 2, min: 2000, dailyLimit: 1000000, reviewOver: 100000, creditLimit: 0, active: true, flow: 'push', settleCycle: 'monthly', settleDue: 10 };
  r = await admin.call('updatePartner', { partnerId: partners.alpha.id, ...policy, webhook: 'http://alpha.sim.test/hook' });
  check('웹훅 주소는 https만 등록된다', r.status === 400 && /https/.test(r.error ?? ''), r);
  r = await admin.call('updatePartner', { partnerId: partners.alpha.id, ...policy, webhook: 'https://10.0.0.5/hook' });
  check('내부망 주소는 웹훅으로 등록할 수 없다', r.status === 400 && /내부망/.test(r.error ?? ''), r);
  r = await admin.call('updatePartner', { partnerId: partners.alpha.id, ...policy, ip: '203.0.113.50', signedRequests: true, webhook: 'https://alpha.sim.test/smilepoint/webhook' });
  check('알파디스크: 운영팀이 웹훅 주소·허용 IP·요청 서명 필수를 설정', r.status === 200 && r.state.partners.find(p => p.id === partners.alpha.id)?.webhook === 'https://alpha.sim.test/smilepoint/webhook', r.error);
  r = await admin.call('updatePartner', { partnerId: partners.beta.id, ...policy, webhook: 'https://beta.sim.test/hook', instantReply: true });
  check('베타하드: 웹훅 응답으로 바로 승인·거절 받기 설정', r.status === 200 && r.state.partners.find(p => p.id === partners.beta.id)?.instantReply === true, r.error);
  r = await admin.call('updatePartner', { partnerId: partners.acme.id, ...policy, webhook: 'https://acme.sim.test/gw', adapter: 'nope' });
  check('서버에 없는 연동 규격은 고를 수 없다', r.status === 400 && /연동 규격/.test(r.error ?? ''), r);
  r = await admin.call('updatePartner', { partnerId: partners.acme.id, ...policy, webhook: 'https://acme.sim.test/gw', adapter: 'acme' });
  check('ACME디스크: 업체 규격(acme) 선택', r.status === 200 && r.state.partners.find(p => p.id === partners.acme.id)?.adapter === 'acme', r.error);
  check('최고 관리자 화면 데이터에도 API 키 전체·서명 키는 들어가지 않는다', r.state.partners.every(p => !p.apiKey && !p.webhookSecret && p.apiKeyHint));
  for (const id of Object.keys(partners)) {
    r = await admin.call('issuePartnerKey', { partnerId: partners[id].id });
    Object.assign(partners[id], { key: r.result?.key, secret: r.result?.secret });
    world.secrets.set(partners[id].host, r.result?.secret);
    check(`${partners[id].name}: 최고 관리자가 API 키·서명 키 발급 (한 번만 표시)`, r.status === 200 && /^sp_live_/.test(r.result?.key ?? '') && /^whsec_/.test(r.result?.secret ?? ''), r.error ?? r.result);
  }
  // 알파디스크만 담당자 계정을 만든다 (베타·ACME는 담당자 없이 API만으로 운영)
  r = await admin.call('createStaff', { role: 'partner', partnerId: partners.alpha.id, name: '알파담당', email: 'manager@alpha.sim.test', password: 'Manager2026pw' });
  check('알파디스크 담당자 계정 생성', r.status === 200, r.error);
  // 상품: 공급사 코드가 있는 상품 / 없는 상품
  r = await admin.call('createProduct', { name: '아메리카노 T', brand: '모의카페', category: '카페', cost: 4500, stock: 50, supplyPrice: 4100, sku: 'SUP-AMERICANO-T' });
  const linkedProduct = r.state?.products.find(p => p.name === '아메리카노 T');
  check('상품 등록: 공급사 상품 코드 포함', r.status === 200 && linkedProduct?.sku === 'SUP-AMERICANO-T', r.error);
  r = await admin.call('createProduct', { name: '코드없는 상품', brand: '모의카페', category: '카페', cost: 3000, stock: 50 });
  const unlinkedProduct = r.state?.products.find(p => p.name === '코드없는 상품');
  check('상품 등록: 공급사 코드 없이도 등록은 된다', r.status === 200 && unlinkedProduct && !unlinkedProduct.sku, r.error);
  r = await admin.call('updateProduct', { productId: unlinkedProduct.id, cost: 3000, stock: 50, active: true, sku: 'bad code!' });
  check('공급사 상품 코드 형식 검사', r.status === 400, r);
  {
    const { state, server } = await admin.state();
    check('최고 관리자 상태값: 설정 경고·어댑터 목록·코드 연결 상품', Array.isArray(server.warnings) && server.warnings.some(text => /PUBLIC_URL/.test(text)) && server.adapters.some(a => a.id === 'acme' && a.inbound) && server.couponProducts.includes(linkedProduct.id) && !server.couponProducts.includes(unlinkedProduct.id), server);
    r = await admin.call('updateSettings', { ...state.settings, payoutMode: 'api', payoutAutoLimit: 0 });
    check('출금 방식을 지급대행 자동 이체로 설정', r.status === 200 && r.state.settings.payoutMode === 'api', r.error);
  }

  begin('3. 회원 가입 · 이메일 인증 · 웹하드 계정 연결');
  const m1 = client();
  r = await m1.call('signup', { name: '김모의', email: 'm1@members.sim.test', password: 'Member2026pw', confirm: 'Member2026pw', terms: true, privacy: true, age: true });
  const m1Id = r.result?.id;
  check('이메일 가입', r.status === 200 && m1Id, r.error);
  const verifyMail = await until(() => world.mails.find(mail => mail.to === 'm1@members.sim.test' && /인증/.test(mail.subject)));
  check('가입 직후 인증 메일이 메일 발송 주소로 전달된다 (Bearer 인증 · kind 포함)', verifyMail && verifyMail.kind && /#verify\//.test(verifyMail.text), world.mails);
  r = await m1.call('withdraw', { amount: 5000 });
  check('이메일 인증 전에는 출금할 수 없다', r.status >= 400 && /인증/.test(r.error ?? ''), r);
  r = await m1.call('verifyEmail', { token: /#verify\/([\w-]+)/.exec(verifyMail?.text ?? '')?.[1] });
  check('메일의 링크로 이메일 인증 완료', r.status === 200, r.error);
  // 웹하드 계정 연결: 인증번호는 웹훅으로 웹하드에 전달되고, 회원 화면에는 내려가지 않는다
  r = await m1.call('linkPartner', { partnerId: partners.alpha.id, loginId: 'alpha_kim' });
  check('연결 인증번호는 운영 모드에서 화면에 내려가지 않는다', r.status === 200 && !r.result?.code, r);
  const linkHook = await until(() => lastHook('alpha.sim.test', 'member.link_requested'));
  check('웹하드로 연결 인증번호 웹훅 전달 (서명·5분 이내 시각 확인 통과)', linkHook?.signed && linkHook.body.data.member === 'alpha_kim' && /^\d{6}$/.test(linkHook.body.data.code ?? ''), linkHook?.body);
  check('웹훅 헤더: 이벤트 이름·User-Agent', linkHook?.headers['x-smilepoint-event'] === 'member.link_requested' && /SmilePoint-Webhook/.test(linkHook?.headers['user-agent'] ?? ''));
  const alphaApi = webhard(partners.alpha, { signed: true });
  r = await alphaApi('GET', '/link-requests');
  check('웹하드가 조회 API로도 인증번호를 받을 수 있다', r.status === 200 && JSON.stringify(r.data).includes(linkHook?.body.data.code), r);
  r = await m1.call('confirmLink', { partnerId: partners.alpha.id, code: '000000' === linkHook?.body.data.code ? '111111' : '000000' });
  check('틀린 인증번호는 거절', r.status >= 400, r);
  r = await m1.call('confirmLink', { partnerId: partners.alpha.id, code: linkHook?.body.data.code });
  check('인증번호로 계정 연결 완료', r.status === 200, r.error);
  check('연결 완료 웹훅(member.linked)', !!(await until(() => lastHook('alpha.sim.test', 'member.linked'))));

  begin('4. 웹하드 전환 → 회원 확정 → 웹하드 승인 (표준 규격 · 승인 API)');
  r = await alphaApi('GET', '/transfers', undefined, { key: 'sp_live_wrong' });
  check('잘못된 API 키는 401', r.status === 401, r);
  r = await alphaApi('GET', '/transfers', undefined, { from: '203.0.113.99' });
  check('등록하지 않은 IP는 403', r.status === 403 && r.data.error === 'ip_not_allowed', r);
  r = await webhard(partners.alpha, { signed: false })('POST', '/transfers', { transferId: 'A-1001', member: 'alpha_kim', source: 60000, points: 30000 });
  check('서명 필수 제휴사는 서명 없는 요청을 거절', r.status === 401, r);
  r = await alphaApi('POST', '/transfers', { transferId: 'A-1001', member: 'alpha_kim', source: 60000, points: 30000 });
  check('전환 전송 → 미확정 포인트', r.status === 200 || r.status === 201, r);
  r = await alphaApi('POST', '/transfers', { transferId: 'A-1001', member: 'alpha_kim', source: 60000, points: 30000 });
  check('같은 서명을 그대로 다시 보내면(재전송 공격) 거절', r.status === 409 && r.data.error === 'replayed_request', r);
  await sleep(1100); // 정상 재시도: 타임스탬프를 새로 찍어 다시 서명
  r = await alphaApi('POST', '/transfers', { transferId: 'A-1001', member: 'alpha_kim', source: 60000, points: 30000 });
  check('같은 거래번호 재시도는 중복으로 처리 (이중 적립 없음)', r.status === 200 && r.data.duplicate === true, r);
  r = await alphaApi('POST', '/transfers', { transferId: 'A-1001', member: 'alpha_kim', source: 60000, points: 29000 });
  check('같은 거래번호를 다른 금액으로 보내면 409 transfer_conflict', r.status === 409 && r.data.error === 'transfer_conflict', r);
  r = await alphaApi('POST', '/transfers', { transferId: 'A-1002', member: 'nobody', source: 2000, points: 1000 });
  check('연결하지 않은 회원으로는 전환 불가', r.status === 404 && r.data.error === 'member_not_linked', r);
  const bal = async (member, id) => S.balances((await member.state()).state, id);
  check('회원 화면: 미확정 30,000 P', (await bal(m1, m1Id)).unconfirmed === 30000, await bal(m1, m1Id));
  r = await m1.call('requestConfirm', { partnerId: partners.alpha.id, amount: 30000 });
  const cf1 = r.result?.id;
  check('회원이 포인트 확정 요청', r.status === 200 && cf1, r.error);
  const useHook = await until(() => lastHook('alpha.sim.test', 'points.confirm_requested'));
  check('사용 요청 웹훅 전달 (확정번호·회원·금액·거래번호 목록)', useHook?.signed && useHook.body.data.confirmationId === cf1 && useHook.body.data.points === 30000 && useHook.body.data.transfers?.[0]?.transferId === 'A-1001', useHook?.body);
  r = await alphaApi('GET', '/confirmations?status=pending&limit=1');
  check('확정 요청 목록 조회 (페이지 나눔)', r.status === 200 && r.data.data?.length === 1 && r.data.total === 1 && 'next' in r.data, r);
  r = await alphaApi('POST', `/confirmations/${cf1}/approve`);
  check('웹하드 서버가 승인 API 호출 → 승인', r.status === 200 && r.data.data?.status === 'approved', r);
  await sleep(1100);
  r = await alphaApi('POST', `/confirmations/${cf1}/approve`);
  check('같은 승인을 다시 보내도 한 번만 처리', r.status === 200, r);
  check('회원 포인트: 사용 가능 30,000 P', (await bal(m1, m1Id)).available >= 30000 && (await bal(m1, m1Id)).unconfirmed === 0, await bal(m1, m1Id));
  // 고액 → 최고 관리자 2차 승인
  await alphaApi('POST', '/transfers', { transferId: 'A-1003', member: 'alpha_kim', source: 300000, points: 150000 });
  r = await m1.call('requestConfirm', { partnerId: partners.alpha.id, amount: 150000 });
  const cfBig = r.result?.id;
  r = await alphaApi('POST', `/confirmations/${cfBig}/approve`);
  check('2차 승인 기준을 넘는 확정은 웹하드 승인 뒤 최고 관리자 승인 대기', r.status === 200 && r.data.data?.status === 'pending' && r.data.data.review?.status === 'admin_review', r);
  r = await admin.call('approveConfirm', { id: cfBig });
  check('최고 관리자 2차 승인', r.status === 200, r.error);
  check('2차 승인 결과 웹훅(points.confirm_approved)', !!(await until(() => hooksFor('alpha.sim.test', 'points.confirm_approved').find(h => h.body.data.confirmationId === cfBig))));
  // 전환 취소
  await alphaApi('POST', '/transfers', { transferId: 'A-1004', member: 'alpha_kim', source: 4000, points: 2000 });
  r = await alphaApi('POST', '/transfers/A-1004/cancel', { reason: '웹하드 주문 취소' });
  check('미확정 전환 취소 (담당자 계정이 아닌 API 키만으로)', r.status === 200, r);

  begin('5. 담당자 계정 없는 웹하드 · 웹훅 즉시 응답');
  const m2 = client();
  // 카카오 로그인으로 가입
  world.oauthProfiles.set('code-kakao-1', { id: 880011, name: '카카오모의', email: 'm2@kakao.sim.test' });
  let res = await m2.get('/auth/kakao');
  const authUrl = new URL(res.headers.get('location'));
  check('카카오 로그인 시작: 인가 주소·client_id·redirect_uri·state', res.status === 302 && authUrl.origin === 'https://kauth.kakao.com' && authUrl.searchParams.get('client_id') === 'kakao-id' && authUrl.searchParams.get('redirect_uri') === `http://localhost:${port}/auth/kakao/callback` && authUrl.searchParams.get('state'), res.headers.get('location'));
  res = await m2.get(`/auth/kakao/callback?code=code-kakao-1&state=wrong`);
  check('state가 다르면 로그인 실패 처리', res.status === 302 && /social-failed/.test(res.headers.get('location')), res.headers.get('location'));
  res = await m2.get('/auth/kakao');
  res = await m2.get(`/auth/kakao/callback?code=code-kakao-1&state=${new URL(res.headers.get('location')).searchParams.get('state')}`);
  const socialKey = /#social\/([\w-]+)/.exec(res.headers.get('location') ?? '')?.[1];
  check('첫 소셜 로그인은 약관 동의 화면으로', res.status === 302 && socialKey, res.headers.get('location'));
  const tokenCall = world.oauthCalls.find(call => call.host === 'kauth.kakao.com');
  check('토큰 요청에 client_secret·redirect_uri·code 포함', tokenCall?.body.client_secret === 'kakao-secret' && tokenCall.body.code === 'code-kakao-1' && tokenCall.body.grant_type === 'authorization_code', tokenCall?.body);
  r = await m2.call('socialComplete', { token: socialKey, terms: true, privacy: true, age: true });
  const m2Id = r.result?.id;
  check('약관 동의 후 가입 완료 (카카오 인증 이메일은 인증된 것으로)', r.status === 200 && m2Id && r.result.emailVerified !== false, r.error ?? r.result);
  const betaApi = webhard(partners.beta);
  r = await m2.call('linkPartner', { partnerId: partners.beta.id, loginId: 'beta_user' });
  const betaLink = await until(() => lastHook('beta.sim.test', 'member.link_requested'));
  r = await m2.call('confirmLink', { partnerId: partners.beta.id, code: betaLink?.body.data.code });
  check('베타하드 계정 연결', r.status === 200, r.error);
  await betaApi('POST', '/transfers', { transferId: 'B-1', member: 'beta_user', source: 40000, points: 20000 });
  await betaApi('POST', '/transfers', { transferId: 'B-2', member: 'beta_user', source: 10000, points: 5000 });
  // 웹하드가 사용 요청 웹훅에 바로 승인으로 답한다
  world.hookMode.set('beta.sim.test', entry => entry.body.event === 'points.confirm_requested' ? { body: entry.body.data.points === 5000 ? { result: 'rejected', reason: '웹하드 잔액 부족' } : { result: 'approved' } } : null);
  r = await m2.call('requestConfirm', { partnerId: partners.beta.id, amount: 20000 });
  const cfB1 = r.result?.id;
  const approved = await until(async () => (await m2.state()).state.confirmations?.find(c => c.id === cfB1 && c.status === 'approved'));
  check('웹훅 응답 {"result":"approved"}만으로 승인 (승인 API 호출 없음 · 담당자 계정 없음)', !!approved && (await bal(m2, m2Id)).available >= 20000, (await m2.state()).state.confirmations);
  await sleep(3100);
  r = await m2.call('requestConfirm', { partnerId: partners.beta.id, amount: 5000 });
  const cfB2 = r.result?.id;
  const rejected = await until(async () => (await m2.state()).state.confirmations?.find(c => c.id === cfB2 && c.status === 'rejected'));
  check('웹훅 응답 {"result":"rejected"} → 거절, 포인트는 미확정으로 복귀', !!rejected && (await bal(m2, m2Id)).unconfirmed === 5000, { rejected, bal: await bal(m2, m2Id) });
  check('거절 사유가 회원에게 전달된다', /잔액 부족/.test(JSON.stringify(rejected ?? {})), rejected);
  // 즉시 응답을 켜지 않은 알파디스크가 같은 모양으로 답해도 승인되지 않는다
  world.hookMode.set('alpha.sim.test', entry => entry.body.event === 'points.confirm_requested' ? { body: { result: 'approved' } } : null);
  await alphaApi('POST', '/transfers', { transferId: 'A-1005', member: 'alpha_kim', source: 8000, points: 4000 });
  await sleep(3100);
  r = await m1.call('requestConfirm', { partnerId: partners.alpha.id, amount: 4000 });
  const cfA5 = r.result?.id;
  await until(() => hooksFor('alpha.sim.test', 'points.confirm_requested').find(h => h.body.data.confirmationId === cfA5));
  await sleep(300);
  check('즉시 응답을 켜지 않은 웹하드의 같은 응답은 무시 (승인 대기 유지)', (await m1.state()).state.confirmations.find(c => c.id === cfA5)?.status === 'pending');
  world.hookMode.delete('alpha.sim.test');
  r = await alphaApi('POST', `/confirmations/${cfA5}/reject`, { reason: '테스트 거절' });
  check('승인 API로 거절', r.status === 200 && r.data.data?.status === 'rejected', r);

  begin('6. 계좌 1원 인증 · 출금 → 지급대행 이체 → 결과 통지');
  world.bankMode = 'refuse';
  r = await m1.call('setBank', { bank: '국민은행', number: '123456-78-901234', holder: '김모의' });
  check('1원 인증: 업체가 거절하면 바로 안내하고 요청을 닫는다', r.status === 400 && /예금주가 일치하지/.test(r.error ?? '') && !r.state?.accounts?.find(a => a.id === m1Id)?.bankRequest, r);
  world.bankMode = 'ok';
  r = await m1.call('setBank', { bank: '국민은행', number: '123456-78-901234', holder: '김모의' });
  const bankCall = world.bankCalls.at(-1);
  check('1원 송금 요청 전달 (Bearer 인증 · 은행 코드 · 계좌 · 예금주 · 입금자명 숫자)', r.status === 200 && !r.result?.code && bankCall?.auth === 'Bearer ' + secrets.bank && bankCall.body.bankCode === '004' && bankCall.body.accountNumber === '12345678901234' && bankCall.body.amount === 1 && /^스마일\d{4}$/.test(bankCall.body.memo ?? ''), { r, bankCall });
  r = await m1.call('confirmBank', { code: bankCall?.body.memo.replace('스마일', '') });
  check('입금자명 숫자로 계좌 인증 완료', r.status === 200 && r.state.accounts.find(a => a.id === m1Id)?.bank?.verified === true, r.error);
  r = await m1.call('updateProfile', { phone: '010-1234-5678', notify: { alimtalk: true } });
  check('알림톡 수신 신청 (휴대폰 번호 저장)', r.status === 200, r.error);
  const payoutHook = (body, secret = secrets.payoutHook) => { const raw = JSON.stringify(body); return fetch(base + '/api/payout/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Payout-Signature': 'sha256=' + hmac(secret, raw) }, body: raw }); };
  const txOf = async id => (await admin.state()).state.transactions.find(row => row.id === id);
  // (가) 접수 → 결과 통지(입금 완료)
  world.payoutMode = 'accept';
  r = await m1.call('withdraw', { amount: 50000 });
  const w1 = r.result?.id;
  check('출금 신청 (수수료 5.5% 계산)', r.status === 200 && r.result.fee === 2750 && r.result.status === 'pending', r.error ?? r.result);
  r = await admin.call('review', { id: w1, status: 'complete' });
  check('최고 관리자 승인 → 이체 요청 대기', r.status === 200, r.error);
  const sent = await until(async () => (await txOf(w1))?.payout?.status === 'sent' && world.payoutCalls.find(call => call.body.transferId === w1));
  check('지급대행사로 이체 요청 전달', !!sent, await txOf(w1));
  check('이체 요청: Bearer 인증 · 본문 서명(X-Signature) · 멱등 키 = 거래번호', sent?.auth === 'Bearer ' + secrets.payoutKey && sent.signature === 'sha256=' + hmac(secrets.payoutSecret, sent.raw) && sent.idempotency === w1, sent);
  check('이체 금액 = 신청액 − 수수료, 은행 코드·계좌·예금주 포함', sent?.body.amount === 47250 && sent.body.bankCode === '004' && sent.body.accountNumber === '12345678901234' && sent.body.holderName === '김모의', sent?.body);
  res = await payoutHook({ transferId: w1, status: 'COMPLETED', transferKey: 'TK-' + w1 }, 'wrong-secret');
  check('서명이 틀린 결과 통지는 거절 (401)', res.status === 401);
  res = await payoutHook({ transferId: w1, status: 'COMPLETED', transferKey: 'TK-' + w1 });
  check('결과 통지(입금 완료) → 출금 완료', res.status === 200 && (await txOf(w1))?.status === 'complete', await txOf(w1));
  res = await payoutHook({ transferId: w1, status: 'COMPLETED', transferKey: 'TK-' + w1 });
  check('같은 통지가 다시 와도 한 번만 처리', res.status === 200 && (await txOf(w1))?.status === 'complete');
  // (나) 지급대행사가 거절
  world.payoutMode = 'refuse';
  r = await m1.call('withdraw', { amount: 20000 });
  const w2 = r.result?.id;
  await admin.call('review', { id: w2, status: 'complete' });
  const refusedRow = await until(async () => { const row = await txOf(w2); return row?.payout?.status === 'failed' ? row : null; });
  check('지급대행사 거절(422) → 이체 실패로 기록, 포인트는 아직 묶여 있음', !!refusedRow && /수취 계좌 오류/.test(refusedRow.payout.error ?? ''), await txOf(w2));
  r = await admin.call('retryPayout', { id: w2 });
  check('재시도: 지급대행사에 기록이 없는 이체(404)는 같은 거래번호로 다시 보낸다 (멱등 키 유지)', r.status === 200 && r.result?.retryOutcome === 'requeued' && !!(await until(async () => world.payoutCalls.filter(call => call.body.transferId === w2).length === 2 && (await txOf(w2))?.payout?.status === 'failed')), r);
  r = await admin.call('refundPayout', { id: w2, reason: '수취 계좌 오류로 반려' });
  check('이체 실패 건 반려 → 포인트 복원', r.status === 200 && (await txOf(w2))?.status === 'rejected', r.error);
  // (다) 응답 없음(실제로는 접수됨) → 확인 중 → 재시도 전 조회로 이중 송금 방지
  world.payoutMode = 'silent';
  r = await m1.call('withdraw', { amount: 30000 });
  const w3 = r.result?.id;
  await admin.call('review', { id: w3, status: 'complete' });
  const checking = await until(async () => { const row = await txOf(w3); return row?.payout?.status === 'checking' ? row : null; });
  check('응답을 못 받으면 자동 재전송하지 않고 "확인 중" + 운영팀 알림', !!checking && (await admin.state()).state.notifications.some(n => /지급 결과 확인 필요/.test(n.text)), await txOf(w3));
  const callsBefore = world.payoutCalls.filter(call => call.body.transferId === w3).length;
  r = await admin.call('retryPayout', { id: w3 });
  check('재시도 전에 지급대행사 조회 → 이미 접수된 건은 다시 보내지 않음', r.status === 200 && r.result?.retryOutcome === 'in_progress' && world.payoutCalls.filter(call => call.body.transferId === w3).length === callsBefore, r);
  res = await payoutHook({ transferId: w3, status: 'FAILED', message: '예금주 상이' });
  check('결과 통지(실패) → 이체 실패 기록', res.status === 200 && (await txOf(w3))?.payout?.status === 'failed', await txOf(w3));
  world.payoutMode = 'paid';
  world.payouts.get(w3).status = 'FAILED';
  r = await admin.call('retryPayout', { id: w3 });
  const resent = await until(() => world.payoutCalls.find(call => call.body.transferId === w3 + '-R2'));
  check('지급대행사가 실패로 확정한 이체의 재시도는 새 거래번호(-R2)로 보낸다', r.status === 200 && r.result?.retryOutcome === 'requeued' && resent?.idempotency === w3 + '-R2', { r, calls: world.payoutCalls.map(call => call.body.transferId) });
  check('재시도 이체를 지급대행사가 바로 완료로 답하면 출금 완료', !!(await until(async () => (await txOf(w3))?.status === 'complete')), await txOf(w3));
  res = await payoutHook({ transferId: w3, status: 'COMPLETED', transferKey: 'TK-' + w3 });
  check('이전 시도가 뒤늦게 완료로 통지되면 이중 송금 경고를 운영팀에 알린다', res.status === 200 && (await admin.state()).state.notifications.some(n => /이중 송금/.test(n.text)));
  check('회원 잔액 = 승인 180,000 + 가입 보너스 1,000 − 출금 50,000 − 30,000 (출금 가능 100,000)', (await bal(m1, m1Id)).available === 101000 && (await bal(m1, m1Id)).withdrawable === 100000, await bal(m1, m1Id));
  check('출금 완료 알림 메일 발송', !!(await until(() => world.mails.find(mail => mail.to === 'm1@members.sim.test' && mail.kind === 'notification' && /출금|입금/.test(mail.text + mail.subject)), 14000)), world.mails.map(mail => [mail.kind, mail.subject]));

  begin('7. 카드 충전 (토스페이먼츠 결제 승인 · 조회 · 취소)');
  const chargeOf = async amount => { const out = await m2.call('charge', { amount, method: 'card' }); return out.result?.pgCheckout ? { id: out.result.id, ...out.result.pgCheckout } : out; };
  let pay = await chargeOf(10000);
  check('충전 신청 → 결제창 정보 (클라이언트 키·주문번호·금액·복귀 주소)', pay.clientKey === 'test_ck_sim' && /^SPC/.test(pay.orderId ?? '') && pay.amount === 10000 && pay.successUrl === `http://localhost:${port}/pay/toss/success`, pay);
  res = await m2.get(`/pay/toss/success?paymentKey=pk_ok_1&orderId=${pay.orderId}&amount=10000`);
  const confirmCall = world.tossCalls.find(call => call.path === '/toss/v1/payments/confirm' && call.body.orderId === pay.orderId);
  check('결제 승인 API 호출 (시크릿 키 Basic 인증 · 멱등 키 · 금액)', res.status === 302 && /pg-ok/.test(res.headers.get('location')) && confirmCall?.body.amount === 10000 && confirmCall.idempotency === 'confirm-' + pay.orderId, { location: res.headers.get('location'), confirmCall });
  check('충전 완료 → 충전 포인트 10,000 P', (await bal(m2, m2Id)).charged === 10000, await bal(m2, m2Id));
  res = await m2.get(`/pay/toss/success?paymentKey=pk_ok_1&orderId=${pay.orderId}&amount=10000`);
  check('복귀 주소를 다시 열어도 한 번만 충전', /pg-ok/.test(res.headers.get('location')) && (await bal(m2, m2Id)).charged === 10000);
  pay = await chargeOf(11000);
  res = await m2.get(`/pay/toss/success?paymentKey=pk_ok_2&orderId=${pay.orderId}&amount=100`);
  check('복귀 주소의 금액을 바꾸면 승인하지 않는다 (금액 위변조)', /pg-failed/.test(res.headers.get('location')) && !world.tossCalls.some(call => call.body?.paymentKey === 'pk_ok_2') && (await bal(m2, m2Id)).charged === 10000, res.headers.get('location'));
  pay = await chargeOf(12000);
  res = await m2.get(`/pay/toss/success?paymentKey=pk_reject_1&orderId=${pay.orderId}&amount=12000`);
  check('카드사 거절 → 충전 실패, 포인트 변화 없음', /pg-failed/.test(res.headers.get('location')) && (await bal(m2, m2Id)).charged === 10000, res.headers.get('location'));
  pay = await chargeOf(13000);
  res = await m2.get(`/pay/toss/success?paymentKey=pk_silent_1&orderId=${pay.orderId}&amount=13000`);
  check('승인 응답을 못 받으면 "확인 중" (충전하지 않고 대기)', /pg-pending/.test(res.headers.get('location')) && (await bal(m2, m2Id)).charged === 10000, res.headers.get('location'));
  res = await fetch(base + '/pay/toss/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eventType: 'PAYMENT_STATUS_CHANGED', data: { paymentKey: 'pk_silent_1', orderId: pay.orderId, status: 'DONE' } }) });
  check('PG 웹훅 → 본문을 믿지 않고 결제 조회로 확인한 뒤 충전', res.status === 200 && world.tossCalls.some(call => call.method === 'GET' && call.path === '/toss/v1/payments/pk_silent_1') && (await bal(m2, m2Id)).charged === 23000, await bal(m2, m2Id));
  res = await fetch(base + '/pay/toss/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eventType: 'PAYMENT_STATUS_CHANGED', data: { paymentKey: 'pk_forged', orderId: pay.orderId, status: 'DONE' } }) });
  check('꾸며 낸 PG 웹훅(없는 결제 키)은 무시하고 충전에 영향 없음', res.status === 200 && (await bal(m2, m2Id)).charged === 23000, res.status);
  r = await m2.call('withdraw', { amount: 23000 });
  check('충전 포인트는 현금으로 출금할 수 없다', r.status >= 400, r);
  r = await admin.call('cancelCharge', { id: pay.id, reason: '회원 요청 취소' });
  check('충전 취소 → PG 결제 취소 API 호출 후 포인트 회수', r.status === 200 && world.tossCalls.some(call => call.path === '/toss/v1/payments/pk_silent_1/cancel' && call.idempotency) && (await bal(m2, m2Id)).charged === 10000, r.error ?? await bal(m2, m2Id));

  begin('8. 쿠폰 공급사 커넥터 · 알림톡 커넥터');
  const connector = (channel, token) => ({
    jobs: async () => { const response = await fetch(`${base}/api/connectors/${channel}/jobs`, { headers: { Authorization: 'Bearer ' + token } }); return { status: response.status, ...(await response.json().catch(() => ({}))) }; },
    result: async body => { const response = await fetch(`${base}/api/connectors/${channel}/result`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: response.status, ...(await response.json().catch(() => ({}))) }; },
  });
  const voucher = connector('voucher', secrets.voucher);
  check('커넥터 연결 키가 틀리면 401', (await connector('voucher', 'x'.repeat(40)).jobs()).status === 401);
  check('채널이 다른 키로는 접근 불가', (await connector('voucher', secrets.alimtalk).jobs()).status === 401);
  r = await m2.call('order', { productId: unlinkedProduct.id, quantity: 1 });
  check('공급사 코드가 없는 상품은 구매할 수 없다', r.status === 503 && /공급사에 연결된 상품/.test(r.error ?? ''), r);
  r = await m2.call('order', { productId: linkedProduct.id, quantity: 1 });
  const o1 = r.result?.[0]?.id;
  check('쿠폰 구매 → 발행 대기 (번호는 아직 없음)', r.status === 200 && o1 && r.result[0].status === 'pending' && !r.result[0].coupon?.code, r.error ?? r.result);
  let jobs = await voucher.jobs();
  check('커넥터가 발행 작업을 가져간다 (거래번호 · issue · 공급사 상품 코드)', jobs.status === 200 && jobs.jobs?.some(job => job.id === o1 && job.operation === 'issue' && job.sku === 'SUP-AMERICANO-T'), jobs);
  r = await voucher.result({ id: o1, operation: 'issue', result: 'issued', code: 'SIM-1234-ABCD', expires: new Date(Date.now() + 30 * 86400000).toISOString() });
  check('발행 결과 전달 → 주문 완료', r.status === 200, r);
  r = await voucher.result({ id: o1, operation: 'issue', result: 'issued', code: 'SIM-1234-ABCD', expires: new Date(Date.now() + 30 * 86400000).toISOString() });
  check('같은 결과를 다시 보내도 문제없음 (재시도 안전)', r.status === 200, r);
  r = await m2.call('revealCoupon', { id: o1 });
  check('회원이 번호 보기 → 공급사가 발행한 번호', r.status === 200 && JSON.stringify(r.result).includes('SIM-1234-ABCD'), r.error ?? r.result);
  const before = (await bal(m2, m2Id)).available;
  await sleep(3100);
  r = await m2.call('order', { productId: linkedProduct.id, quantity: 1 });
  const o2 = r.result?.[0]?.id;
  r = await voucher.result({ id: o2, operation: 'issue', result: 'not_issued' });
  check('공급사 발행 거절 → 주문 취소·포인트 환불', r.status === 200 && (await bal(m2, m2Id)).available === before, { r, bal: await bal(m2, m2Id), before });
  await sleep(3100);
  r = await m2.call('order', { productId: linkedProduct.id, quantity: 1 });
  const o3 = r.result?.[0]?.id;
  r = await admin.call('cancelCoupon', { id: o3, reason: '회원 요청' });
  jobs = await voucher.jobs();
  check('발행 대기 중 관리자 취소 → 커넥터에 취소 작업 전달', r.status === 200 && jobs.jobs?.some(job => job.id === o3 && job.operation === 'cancel'), jobs);
  r = await voucher.result({ id: o3, operation: 'cancel', result: 'canceled' });
  check('공급사 취소 완료 → 환불', r.status === 200 && (await bal(m2, m2Id)).available === before, r);
  r = await voucher.result({ id: 'SP-0', operation: 'issue', result: 'issued', code: 'XXXX', expires: new Date(Date.now() + 86400000).toISOString() });
  check('없는 거래의 결과는 404', r.status === 404, r);
  const talk = connector('alimtalk', secrets.alimtalk);
  jobs = await talk.jobs();
  const paidJob = jobs.jobs?.find(job => job.id === w1);
  check('알림톡 작업: 출금 입금 완료 (수신 번호 · 템플릿 변수)', jobs.status === 200 && paidJob?.phone === '01012345678' && paidJob.params?.amount === 47250 && paidJob.operation, jobs);
  r = await talk.result({ id: w1, operation: paidJob?.operation, result: 'sent' });
  jobs = await talk.jobs();
  check('발송 결과 전달 → 작업 목록에서 빠짐', r.status === 200 && !jobs.jobs?.some(job => job.id === w1), { r, jobs });
  check('알림톡을 신청하지 않은 회원의 거래는 작업에 없다', !jobs.jobs?.some(job => job.recipientId === m2Id), jobs);

  begin('9. 소셜 로그인 (네이버 · Google · Apple) · 탈퇴 시 카카오 연결 끊기');
  for (const [provider, tokenHost, profile] of [['naver', 'nid.naver.com', { id: 'nv-1', name: '네이버모의', email: 'm3@naver.com' }], ['google', 'oauth2.googleapis.com', { id: 'gg-1', name: '구글모의', email: 'm4@gmail.sim.test' }]]) {
    const visitor = client();
    world.oauthProfiles.set('code-' + provider, profile);
    res = await visitor.get('/auth/' + provider);
    const state = new URL(res.headers.get('location')).searchParams.get('state');
    res = await visitor.get(`/auth/${provider}/callback?code=code-${provider}&state=${state}`);
    const key = /#social\/([\w-]+)/.exec(res.headers.get('location') ?? '')?.[1];
    r = await visitor.call('socialComplete', { token: key, terms: true, privacy: true, age: true });
    check(`${provider} 로그인 → 가입 (토큰·프로필 조회)`, r.status === 200 && r.result?.email === profile.email && world.oauthCalls.some(call => call.host === tokenHost), r.error ?? res.headers.get('location'));
    res = await visitor.get('/auth/' + provider);
    res = await visitor.get(`/auth/${provider}/callback?code=code-${provider}&state=${new URL(res.headers.get('location')).searchParams.get('state')}`);
    check(`${provider} 재로그인은 약관 화면 없이 바로 로그인`, /#app\/user\/overview/.test(res.headers.get('location') ?? ''), res.headers.get('location'));
  }
  {
    const visitor = client();
    world.oauthProfiles.set('code-apple', { id: 'apple-sub-1', email: 'm5@privaterelay.sim.test' });
    res = await visitor.get('/auth/apple');
    const location = new URL(res.headers.get('location'));
    check('Apple 로그인 시작: form_post 방식 요청', location.origin === 'https://appleid.apple.com' && location.searchParams.get('response_mode') === 'form_post' && location.searchParams.get('client_id') === 'kr.sim.web', res.headers.get('location'));
    res = await visitor.get('/auth/apple/callback', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: 'code-apple', state: location.searchParams.get('state'), user: JSON.stringify({ name: { firstName: '모의', lastName: '애' } }) }) });
    const key = /#social\/([\w-]+)/.exec(res.headers.get('location') ?? '')?.[1];
    check('Apple: .p8 키로 서명한 client_secret(JWT)이 검증을 통과', world.oauthCalls.find(call => call.host === 'appleid.apple.com')?.appleSecretValid === true, res.headers.get('location'));
    r = await visitor.call('socialComplete', { token: key, terms: true, privacy: true, age: true });
    check('Apple: id_token에서 회원 정보 확인 → 가입 (이름은 첫 로그인 때 받은 값)', r.status === 200 && r.result?.email === 'm5@privaterelay.sim.test' && r.result.name === '애모의', r.error ?? r.result);
    res = await client().get('/auth/apple/callback?error=user_cancelled_authorize');
    check('사용자가 취소하면 안내 화면으로', /social-canceled/.test(res.headers.get('location') ?? ''), res.headers.get('location'));
  }
  {
    const leaver = client();
    world.oauthProfiles.set('code-kakao-2', { id: 990022, name: '탈퇴모의', email: 'leave@kakao.sim.test' });
    res = await leaver.get('/auth/kakao');
    res = await leaver.get(`/auth/kakao/callback?code=code-kakao-2&state=${new URL(res.headers.get('location')).searchParams.get('state')}`);
    r = await leaver.call('socialComplete', { token: /#social\/([\w-]+)/.exec(res.headers.get('location'))[1], terms: true, privacy: true, age: true });
    r = await leaver.call('deleteAccount', { confirm: '탈퇴', agree: true });
    const unlink = await until(() => world.unlinks.at(-1));
    check('카카오 회원 탈퇴 → 카카오 연결 끊기 API 호출 (어드민 키)', r.status === 200 && unlink?.auth === 'KakaoAK kakao-admin' && String(unlink.body.target_id) === '990022', { r: r.error, unlink });
  }

  begin('10. 업체 규격 어댑터 (웹하드가 자기 규격으로만 연동하는 경우)');
  const acme = partners.acme;
  const acmeSend = (body, secret = acme.secret) => { const raw = JSON.stringify(body); return fetch(`${base}/api/v1/inbound/${acme.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Acme-Auth': hmac(secret, raw), 'X-Forwarded-For': '203.0.113.77' }, body: raw }).then(async response => ({ status: response.status, data: await response.json().catch(() => ({})) })); };
  await sleep(3100);
  r = await m1.call('linkPartner', { partnerId: acme.id, loginId: 'acme_kim' });
  const acmeLink = await until(() => lastHook('acme.sim.test', 'LINK_CODE'));
  check('우리 → 웹하드: 업체 규격 본문·서명 헤더로 전송 (표준 헤더 없음)', acmeLink && acmeLink.headers['x-acme-auth'] === hmac(acme.secret, acmeLink.raw) && !acmeLink.headers['x-smilepoint-signature'] && acmeLink.path === '/gw', acmeLink?.headers);
  r = await m1.call('confirmLink', { partnerId: acme.id, code: acmeLink?.body.payload.code });
  check('업체 규격으로 받은 인증번호로 계정 연결', r.status === 200, r.error);
  check('업체가 받지 않는 이벤트(member.linked)는 보내지 않는다', !(await until(() => world.hooks.find(h => h.host === 'acme.sim.test' && h.body.payload?.member === 'acme_kim' && h.body.type !== 'LINK_CODE'), 600)));
  r = await acmeSend({ cmd: 'POINT_SEND', tid: 'AC-1', userId: 'acme_kim', point: 10000, cash: 20000 }, 'wrong');
  check('웹하드 → 우리: 서명이 틀린 통지는 401', r.status === 401, r);
  r = await acmeSend({ cmd: 'POINT_SEND', tid: 'AC-1', userId: 'acme_kim', point: 10000, cash: 20000 });
  check('웹하드 → 우리: 업체 규격 통지를 전환으로 처리하고 업체 규격으로 응답', r.status === 200 && r.data.code === '0000' && (await bal(m1, m1Id)).unconfirmed === 14000, { r, bal: await bal(m1, m1Id) });
  r = await acmeSend({ cmd: 'POINT_SEND', tid: 'AC-1', userId: 'acme_kim', point: 10000, cash: 20000 });
  check('같은 통지가 다시 와도 이중 적립 없음', r.status === 200 && (await bal(m1, m1Id)).unconfirmed === 14000, r);
  r = await acmeSend({ cmd: 'WHAT' });
  check('알 수 없는 통지는 400', r.status === 400, r);
  r = await acmeSend({ cmd: 'POINT_SEND', tid: 'AC-2', userId: 'nobody', point: 100, cash: 200 });
  check('처리할 수 없는 통지(연결 안 된 회원)는 오류로 답하고 원장은 그대로', r.status === 404 && (await bal(m1, m1Id)).unconfirmed === 14000, r);
  world.hookMode.set('acme.sim.test', entry => entry.body.type === 'USE_REQUEST' ? { body: entry.body.payload.points === 10000 ? { code: '0000' } : { code: '4001', msg: 'ACME 잔액 부족' } } : null);
  await sleep(3100);
  r = await m1.call('requestConfirm', { partnerId: acme.id, amount: 10000 });
  const cfAcme = r.result?.id;
  check('사용 요청에 업체 규격 응답(code 0000) → 승인', !!(await until(async () => (await m1.state()).state.confirmations.find(c => c.id === cfAcme && c.status === 'approved'))), (await m1.state()).state.confirmations.find(c => c.id === cfAcme));
  await acmeSend({ cmd: 'POINT_SEND', tid: 'AC-3', userId: 'acme_kim', point: 3000, cash: 6000 });
  r = await acmeSend({ cmd: 'POINT_CANCEL', tid: 'AC-3', reason: '주문 취소' });
  check('업체 규격 취소 통지 → 미확정 전환 취소', r.status === 200 && (await bal(m1, m1Id)).unconfirmed === 4000, { r, bal: await bal(m1, m1Id) });
  r = await webhard(acme, { ip: '203.0.113.77' })('GET', '/transfers/AC-1');
  check('업체 규격 웹하드도 표준 조회 API(X-Api-Key)는 그대로 쓸 수 있다', r.status === 200 && r.data.data?.transferId === 'AC-1', r);
  res = await fetch(`${base}/api/v1/inbound/${partners.alpha.id}`, { method: 'POST', headers: { 'X-Api-Key': partners.alpha.key, 'Content-Type': 'application/json' }, body: '{}' });
  check('표준 규격 웹하드에는 업체 규격 통지 주소가 열리지 않는다 (404)', res.status === 404);
  {
    const { state } = await admin.state();
    check('연동 기록: 업체 규격 통지·즉시 응답 반영이 남는다', state.apiLogs.some(item => /inbound/.test(item.path) && item.status === 200) && state.apiLogs.some(item => item.method === 'REPLY'), state.apiLogs.slice(0, 6));
    check('감사 기록: API로 처리한 승인은 "api:제휴사" 처리자로 남는다 (화면에는 "웹하드 이름 API")', state.audit.some(item => item.actor === 'api:' + acme.id && item.action === '포인트 확정 승인') && S.actorName(state, 'api:' + acme.id) === 'ACME디스크 API', state.audit.slice(0, 5));
  }

  begin('11. 웹하드 담당자 화면 · 웹훅 실패와 재시도 · 회수');
  const manager = client('198.51.100.2');
  r = await manager.call('login', { email: 'manager@alpha.sim.test', password: 'Manager2026pw' });
  check('웹하드 담당자 로그인', r.status === 200, r.error);
  check('2단계 인증 전에는 담당자에게 API 키를 내려주지 않는다', !(await manager.state()).state.partners.find(p => p.id === partners.alpha.id)?.apiKey);
  r = await manager.call('setupTotp');
  r = await manager.call('enableTotp', { code: totp(r.result?.secret ?? 'A') });
  const own = (await manager.state()).state.partners.find(p => p.id === partners.alpha.id);
  check('2단계 인증 후 자기 웹하드의 API 키·서명 키 확인', own?.apiKey === partners.alpha.key && own.webhookSecret === partners.alpha.secret, own);
  check('다른 웹하드의 키·웹훅·정책은 보이지 않는다', (await manager.state()).state.partners.filter(p => p.id !== partners.alpha.id).every(p => !p.apiKey && !p.webhook && !p.apiKeyHint && !('adapter' in p)));
  world.down.add('alpha.sim.test');
  const pingsBefore = hooksFor('alpha.sim.test', 'ping').length;
  r = await manager.call('testWebhook');
  await until(() => hooksFor('alpha.sim.test', 'ping').length > pingsBefore);
  const failedHook = await until(async () => (await admin.state()).state.webhooks.find(h => h.event === 'ping' && h.status === 'retry'));
  check('웹하드 서버가 503이면 재시도 대기로 기록 (다음 시도 시각 포함)', failedHook?.attempts === 1 && failedHook.next > Date.now(), failedHook);
  world.down.delete('alpha.sim.test');
  const retryStarted = Date.now();
  // 회수: 완료된 교환을 웹하드가 API로 회수
  await alphaApi('POST', '/transfers', { transferId: 'A-1006', member: 'alpha_kim', source: 4000, points: 2000 });
  await sleep(3100);
  r = await m1.call('requestConfirm', { partnerId: partners.alpha.id, amount: 6000 });
  r = await alphaApi('POST', `/confirmations/${r.result?.id}/approve`);
  const reversible = (await alphaApi('GET', '/exchanges?status=complete&limit=50')).data.data?.find(row => row.points === 2000 || row.points === 4000);
  const beforeReverse = (await bal(m1, m1Id)).available;
  r = await alphaApi('POST', `/exchanges/${reversible?.id}/reverse`, { reason: '웹하드 판매 취소' });
  check('웹하드가 API로 완료 교환 회수 → 회원 포인트 차감', r.status === 200 && (await bal(m1, m1Id)).available === beforeReverse - reversible.points, { r, reversible });

  // 이전 방식(스마일 포인트에서 교환 신청 → 웹하드 승인)도 API 키만으로 처리된다
  r = await admin.call('updatePartner', { partnerId: partners.beta.id, ...policy, flow: 'pull', webhook: 'https://beta.sim.test/hook', instantReply: true });
  world.hookMode.set('beta.sim.test', entry => entry.body.event === 'exchange.requested' && entry.body.data.amount === 8000 ? { body: { result: 'approved' } } : null);
  const m2Before = (await bal(m2, m2Id)).available;
  r = await m2.call('exchange', { partnerId: partners.beta.id, amount: 8000 });
  const ex1 = r.result?.id;
  check('교환 신청(이전 방식) → 웹훅 exchange.requested', r.status === 200 && !!(await until(() => hooksFor('beta.sim.test', 'exchange.requested').find(h => h.body.data.exchangeId === ex1))), r.error);
  check('웹훅 응답으로 바로 승인 → 적립', !!(await until(async () => (await bal(m2, m2Id)).available === m2Before + 4000)), await bal(m2, m2Id));
  await sleep(3100);
  r = await m2.call('exchange', { partnerId: partners.beta.id, amount: 6000 });
  const ex2 = r.result?.id;
  r = await betaApi('GET', '/exchanges?status=pending');
  check('교환 신청 목록 조회', r.status === 200 && r.data.data?.some(row => row.id === ex2), r);
  r = await betaApi('POST', `/exchanges/${ex2}/reject`, { reason: '웹하드 포인트 부족' });
  check('승인 API로 교환 거절 (담당자 계정 없이) → 적립 없음', r.status === 200 && r.data.data?.status === 'rejected' && (await bal(m2, m2Id)).available === m2Before + 4000, r);

  // 한 요청에서 웹훅 여러 건이 생기는 경우(일괄 승인): 만든 순서대로 도착해야 한다
  world.hookMode.delete('beta.sim.test');
  const burst = [];
  for (const amount of [2000, 4000, 10000]) { r = await m2.call('exchange', { partnerId: partners.beta.id, amount }); burst.push(r.result?.id ?? r.error); }
  await until(() => burst.every(id => hooksFor('beta.sim.test', 'exchange.requested').some(h => h.body.data.exchangeId === id)));
  r = await admin.call('bulkReview', { ids: burst, status: 'complete' });
  const arrived = await until(() => { const list = hooksFor('beta.sim.test', 'exchange.completed').filter(h => burst.includes(h.body.data.exchangeId)); return list.length === 3 ? list : null; });
  check('일괄 승인으로 한꺼번에 생긴 웹훅이 만든 순서대로 도착한다', r.status === 200 && arrived && arrived.map(h => h.body.data.exchangeId).join() === burst.join(), { status: r.status, error: r.error, order: arrived?.map(h => h.body.data.exchangeId), burst });

  begin('12. 재시작 · 정산서 발행과 입금 통지');
  const balanceBefore = { m1: await bal(m1, m1Id), m2: await bal(m2, m2Id) };
  await stopServer(serverProc);
  // Windows에는 종료 신호가 없어 프로세스가 바로 끝난다 (요청마다 저장하므로 데이터는 같다). 그 밖의 환경에서는 저장 후 정상 종료를 확인한다.
  if (process.platform !== 'win32') check('종료 신호(SIGTERM)를 받으면 저장하고 정상 종료', serverProc.exitCode === 0 && /SIGTERM 수신/.test(serverLog), serverProc.exitCode);
  {
    // 지난달 거래로 보이도록 알파디스크의 완료 교환 날짜만 지난달 15일로 옮긴다 (정산 기간이 끝나야 정산서를 발행할 수 있으므로 시간 경과를 흉내 낸다)
    const file = join(dataDir, 'db.json');
    const db = JSON.parse(readFileSync(file, 'utf8'));
    const today = S.kstDay();
    const [y, m] = today.split('-').map(Number);
    const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    world.prev = prev;
    for (const row of db.transactions) if (row.type === 'exchange' && row.partner === partners.alpha.id && row.status === 'complete') { row.date = `${prev}-15T03:00:00.000Z`; row.updated = `${prev}-15T03:10:00.000Z`; }
    writeFileSync(file, JSON.stringify(db));
  }
  serverProc = (await startServer()).proc;
  check('재시작 뒤 로그인 유지 · 잔액 그대로', JSON.stringify({ m1: await bal(m1, m1Id), m2: await bal(m2, m2Id) }) === JSON.stringify(balanceBefore) && (await admin.state()).state.session?.accountId === 'a1', { before: balanceBefore, after: await bal(m1, m1Id) });
  check('재시작 뒤 제휴사 키로 API 호출 가능', (await alphaApi('GET', '/transfers?limit=1')).status === 200);
  const from = `${world.prev}-01`;
  r = await admin.call('issueStatement', { partnerId: partners.alpha.id, from });
  const statement = r.result;
  const expected = (await admin.state()).state.transactions.filter(row => row.type === 'exchange' && row.partner === partners.alpha.id && row.status === 'complete' && !row.reversed).reduce((sum, row) => sum + row.points, 0);
  check('정산서 발행: 금액 = 지난달 승인 합계(회수 제외), 입금 기한 = 발행일 + 10일', r.status === 200 && statement?.points === expected && statement.count === 3 && statement.due === S.dayAdd(S.kstDay(), 10), r.error ?? statement);
  const issuedHook = await until(() => lastHook('alpha.sim.test', 'settlement.issued'));
  check('정산서 발행 웹훅 (정산서 번호·기간·금액·기한)', issuedHook?.signed && issuedHook.body.data.statementId === statement?.id && issuedHook.body.data.amount === expected && issuedHook.body.data.due === statement?.due, issuedHook?.body);
  r = await alphaApi('GET', '/statements');
  check('웹하드가 조회 API로 정산서 확인', r.status === 200 && JSON.stringify(r.data).includes(statement?.id), r);
  r = await alphaApi('POST', `/statements/${statement?.id}/dispute`, { message: '11월 15일 1건 금액 확인 요청' });
  check('웹하드 서버가 API로 정산서 이의 제기 → 운영팀 알림', r.status === 200 && r.data.data?.dispute?.message && (await admin.state()).state.notifications.some(n => /이의 제기/.test(n.text)), r);
  r = await alphaApi('POST', `/statements/${statement?.id}/confirm`);
  check('웹하드 서버가 API로 정산서 확인', r.status === 200 && r.data.data?.confirmedAt && !r.data.data.dispute, r);
  r = await webhard(partners.acme, { ip: '203.0.113.77' })('POST', `/statements/${statement?.id}/confirm`);
  check('다른 웹하드의 정산서는 확인할 수 없다 (404)', r.status === 404, r);
  r = await manager.call('ackStatement', { id: statement?.id });
  check('웹하드 담당자가 화면에서 정산서 확인', r.status === 200, r.error);
  r = await admin.call('markStatementPaid', { id: statement?.id, amount: expected, memo: '모의 입금 확인' });
  const paidHook = await until(() => lastHook('alpha.sim.test', 'settlement.paid'));
  check('입금 확인 → 웹훅 settlement.paid (정산서 번호·입금액·입금 시각)', r.status === 200 && paidHook?.signed && paidHook.body.data.statementId === statement?.id && paidHook.body.data.paidAmount === expected && paidHook.body.data.paidAt, paidHook?.body ?? r.error);
  const retried = await until(async () => (await admin.state()).state.webhooks.find(h => h.id === failedHook?.id && h.status === 'delivered'), Math.max(1000, 50000 - (Date.now() - retryStarted)), 500);
  check('실패했던 웹훅은 30초 뒤 재시도해 전달 (재시작을 거쳐도 이어짐)', retried?.attempts === 2, (await admin.state()).state.webhooks.find(h => h.id === failedHook?.id));

  begin('13. 비밀번호 재설정 메일 · 키 재발급');
  r = await client().call('requestReset', { email: 'm1@members.sim.test' });
  const resetMail = await until(() => world.mails.find(mail => mail.kind === 'password_reset' && mail.to === 'm1@members.sim.test'));
  check('재설정 메일 발송 (링크는 응답에 없고 메일로만)', r.status === 200 && !r.result?.link && /#reset\/[\w-]+/.test(resetMail?.text ?? ''), { r, resetMail });
  r = await client().call('resetWithToken', { token: /#reset\/([\w-]+)/.exec(resetMail?.text ?? '')?.[1], password: 'NewMember2026pw' });
  check('메일의 링크로 비밀번호 재설정', r.status === 200, r.error);
  r = await m1.call('attend');
  check('비밀번호를 바꾸면 기존 로그인은 끊긴다', r.status === 401, r);
  r = await client().call('login', { email: 'm1@members.sim.test', password: 'NewMember2026pw' });
  check('새 비밀번호로 로그인', r.status === 200, r.error);
  r = await admin.call('issuePartnerKey', { partnerId: partners.beta.id });
  check('키 재발급 → 이전 키는 즉시 401, 새 키는 200', r.status === 200 && (await betaApi('GET', '/transfers')).status === 401 && (await webhard({ ...partners.beta, key: r.result.key })('GET', '/transfers')).status === 200, r.error);
  {
    const { state } = await admin.state();
    const audit = JSON.stringify(state.audit);
    check('감사 기록: 키 발급·웹훅 변경·연동 규격 변경·즉시 응답 설정', ['API 키 발급', '웹훅 변경', '연동 규격 변경', '웹훅 즉시 응답'].every(text => audit.includes(text)), state.audit.map(item => item.action));
    // 웹훅 순서: 한 번에 도착한(재시도가 아닌) 웹훅은 먼저 생긴 이벤트부터 와야 한다
    const disorder = [];
    for (const host of ['alpha.sim.test', 'beta.sim.test']) {
      const seen = new Map();
      for (const hook of world.hooks.filter(h => h.host === host)) seen.set(hook.body.id, (seen.get(hook.body.id) ?? 0) + 1);
      const firstTry = world.hooks.filter(h => h.host === host && seen.get(h.body.id) === 1 && h.body.createdAt);
      for (let i = 1; i < firstTry.length; i++) if (firstTry[i].body.createdAt < firstTry[i - 1].body.createdAt) disorder.push(`${host} ${firstTry[i - 1].body.event} → ${firstTry[i].body.event}`);
    }
    check('웹훅은 먼저 생긴 이벤트부터 도착한다 (본문에 createdAt 포함)', !disorder.length && world.hooks.every(h => !h.body.event || h.body.createdAt), disorder.slice(0, 5));
    check('서버가 시작할 때 원장 점검을 실행해 결과를 남긴다', !!state.ledgerCheck?.at, state.ledgerCheck);
    const ledger = await admin.call('ledgerCheck');
    check('모든 연동 흐름을 거친 데이터의 원장 점검: 이상 없음', ledger.status === 200 && ledger.result?.count === 0, ledger.result?.problems ?? ledger.error);
    check('서버 로그에 처리되지 않은 오류가 없다', !/\[처리되지 않은 오류\]|\[치명적 오류\]|TypeError|ReferenceError|at file:\/\//.test(serverLog), serverLog.split('\n').filter(line => /Error|오류/.test(line)).slice(0, 10));
  }
  begin('14. 외부 백업 (S3 호환 저장소 · 암호화 · 실패 알림 · 복구)');
  {
    check('시작 로그에 외부 백업 저장소와 암호화 표시', /백업: 서버 안 14일 보관 · 외부 .*sim-backups \(암호화\)/.test(serverLog), serverLog.split('\n').filter(line => /백업/.test(line)));
    const first = await until(() => world.s3.find(item => item.method === 'PUT'));
    const today = S.kstDay();
    check('서버가 시작하면 그날 백업을 외부 저장소에 올린다 (서명 v4 일치 · 파일 이름에 날짜)', first?.signed && first.key === `smilepoint/db-${today}.json.gz.enc`, first && { key: first.key, signed: first.signed });
    let restored;
    try { restored = JSON.parse(unpack(first.body, Buffer.from(backupKey, 'hex'))); } catch (error) { restored = { error: error.message }; }
    check('올라간 백업은 암호화돼 있고(평문 이메일 없음), 키로 풀면 원래 데이터', !first.body.includes('@members.sim.test') && Array.isArray(restored.accounts) && restored.accounts.some(a => a.email === 'owner@sim.test'), restored.error);
    let put = world.s3.length;
    r = await admin.call('backupNow');
    check('[지금 백업 올리기] → 현재 데이터를 올리고 감사 기록에 남김', r.status === 200 && r.result?.bytes > 0 && world.s3.length === put + 1 && (await admin.state()).state.audit.some(item => item.action === '외부 백업 실행'), r.error ?? r.result);
    const latest = JSON.parse(unpack(world.s3.at(-1).body, Buffer.from(backupKey, 'hex')));
    check('지금 올린 백업에는 방금까지의 거래가 들어 있다', latest.transactions.length === (await admin.state()).state.transactions.length || latest.transactions.length >= restored.transactions.length, { now: latest.transactions.length, first: restored.transactions.length });
    world.s3Mode = 'deny';
    r = await admin.call('backupNow');
    const health = await admin.state();
    check('저장소가 거절하면 실패 이유를 알려 주고 상태·알림에 남긴다', r.status === 502 && /AccessDenied|403/.test(r.error ?? '') && health.server.backup?.status?.ok === false && health.state.notifications.some(n => /외부 백업을 올리지 못했습니다/.test(n.text)), { status: r.status, error: r.error, backup: health.server.backup });
    world.s3Mode = 'ok';
    r = await admin.call('backupNow');
    check('다시 성공하면 정상으로 돌아온다', r.status === 200 && (await admin.state()).server.backup?.status?.ok === true, r.error);
    r = await m1.call('backupNow');
    check('회원은 백업을 실행할 수 없다', r.status === 401 || r.status === 403, r.status);
    // 복구 도구: 외부 백업 파일 → 복구용 db.json (원장 점검 포함)
    const file = join(dataDir, 'download.json.gz.enc');
    writeFileSync(file, world.s3.at(-1).body);
    const out = join(dataDir, 'restored-db.json');
    const result = await new Promise(resolve => {
      let text = '';
      const proc = spawn(process.execPath, ['tools/backup-restore.mjs', file, out], { cwd: root, env: { ...process.env, BACKUP_ENCRYPTION_KEY: backupKey }, stdio: ['ignore', 'pipe', 'pipe'] });
      proc.stdout.on('data', c => { text += c; }); proc.stderr.on('data', c => { text += c; });
      proc.on('exit', code => resolve({ code, text }));
    });
    check('복구 도구: 외부 백업을 풀어 복구용 파일을 만들고 원장 점검 이상 없음', result.code === 0 && /원장 점검: 이상 없음/.test(result.text) && JSON.parse(readFileSync(out, 'utf8')).accounts.length > 0, result.text.slice(-400));
  }

  begin('15. 포인트리 호환 규격 (우리가 웹하드 호출 주소를 부르는 방식)');
  {
    const wh = world.pointree;
    const callsOf = (op, status) => wh.calls.filter(call => call.query.user_op === op && (status === undefined || call.query.ex_status === status));
    const dbText = () => readFileSync(join(dataDir, 'db.json'), 'utf8');
    // 이 구간에서 쓸 회원 두 명을 새로 가입시킨다 (앞 구간의 회원은 비밀번호 재설정·재시작으로 로그인이 끊겨 있다)
    const c1 = client(), c2 = client();
    r = await c1.call('signup', { name: '최호출', email: 'c1@members.sim.test', password: 'Member2026pw', confirm: 'Member2026pw', terms: true, privacy: true, age: true });
    const c1Id = r.result?.id;
    await c2.call('signup', { name: '정호출', email: 'c2@members.sim.test', password: 'Member2026pw', confirm: 'Member2026pw', terms: true, privacy: true, age: true });
    check('회원 가입 (호출 방식 점검용)', r.status === 200 && c1Id, r.error);
    r = await admin.call('createPartner', { name: '포인트디스크', type: '판매 적립', divisor: 2, min: 2000, approval: '즉시' });
    const pd = (r.state?.partners ?? []).find(item => item.name === '포인트디스크');
    check('제휴사 등록: 포인트디스크', r.status === 200 && pd, r.error);
    const base15 = { partnerId: pd.id, divisor: 2, min: 2000, dailyLimit: 1000000, reviewOver: 100000, creditLimit: 0, settleCycle: 'monthly', settleDue: 10 };
    r = await admin.call('updatePartner', { ...base15, active: false, flow: 'call', adapter: 'standard' });
    check("연동 방식 '웹하드 호출'은 표준 규격과 함께 저장할 수 없다", r.status === 400 && /호출 방식 연동 규격/.test(r.error ?? ''), r);
    r = await admin.call('updatePartner', { ...base15, active: false, flow: 'push', adapter: 'pointree' });
    check('포인트리 호환 규격은 다른 연동 방식과 함께 저장할 수 없다', r.status === 400 && /웹하드 호출/.test(r.error ?? ''), r);
    r = await admin.call('updatePartner', { ...base15, active: true, flow: 'call', adapter: 'pointree' });
    check('호출 주소 없이 운영을 켤 수 없다', r.status === 400 && /호출 주소/.test(r.error ?? ''), r);
    r = await admin.call('updatePartner', { ...base15, active: true, flow: 'call', adapter: 'pointree', callUrl: 'https://192.168.0.10/point.php' });
    check('내부망 주소는 호출 주소로 등록할 수 없다', r.status === 400 && /내부망/.test(r.error ?? ''), r);
    r = await admin.call('updatePartner', { ...base15, active: true, flow: 'call', adapter: 'pointree', callUrl: 'https://pointdisk.sim.test/point.php', ip: wh.ip, feeRate: 50, autoApprove: true });
    const saved = r.state?.partners.find(item => item.id === pd.id);
    check('포인트디스크: 웹하드 호출 방식 · 포인트리 호환 규격 · 호출 주소 · 전환 수수료 50% · 확정 자동 승인', r.status === 200 && saved?.flow === 'call' && saved.adapter === 'pointree' && saved.callUrl === 'https://pointdisk.sim.test/point.php' && saved.feeRate === 50 && saved.autoApprove === true, r.error ?? saved);
    check('최고 관리자 상태값: 포인트리 호환 규격이 호출 방식으로 표시된다', (await admin.state()).server.adapters.some(a => a.id === 'pointree' && a.call));
    {
      const { state } = await c1.state();
      const mine = state.partners.find(item => item.id === pd.id);
      check('회원 화면 데이터에는 호출 주소·자동 승인 여부가 내려가지 않는다', mine && mine.flow === 'call' && mine.feeRate === 50 && !('callUrl' in mine) && !('autoApprove' in mine) && !('ip' in mine), mine);
    }

    // 계정 연결: 아이디·비밀번호 → 포인트 조회 호출
    r = await c1.call('linkPartner', { partnerId: pd.id, loginId: 'seller01' });
    check('호출 방식 웹하드는 인증번호 방식으로 연결할 수 없다', r.status >= 400 && /아이디와 비밀번호/.test(r.error ?? ''), r);
    r = await c1.call('callLink', { partnerId: pd.id, loginId: 'nobody99', password: 'x' });
    check('없는 아이디: 결과 코드 01의 안내 문구', r.status === 400 && /아이디가 존재하지 않습니다/.test(r.error ?? ''), r);
    r = await c1.call('callLink', { partnerId: pd.id, loginId: 'seller01', password: 'wrong-pass' });
    check('틀린 비밀번호: 결과 코드 02의 안내 문구', r.status === 400 && /비밀번호가 일치하지 않습니다/.test(r.error ?? ''), r);
    r = await c1.call('callLink', { partnerId: pd.id, loginId: 'buyer02', password: 'buyerpw' });
    check('판매자가 아닌 계정: 결과 코드 91의 안내 문구', r.status === 400 && /판매자 회원만/.test(r.error ?? ''), r);
    r = await c1.call('callLink', { partnerId: pd.id, loginId: 'seller01', password: wh.accounts.seller01.pass });
    check('맞는 아이디·비밀번호 → 연결 완료, 웹하드 보유 포인트 확인', r.status === 200 && r.result?.verified === true && r.result.balance === 100000, r.error ?? r.result);
    const first = callsOf('C').at(-1);
    check('포인트 조회 호출: GET · user_op=C · user_mode=U · 매뉴얼의 변수 이름', first?.method === 'GET' && first.query.user_mode === 'U' && 'user_id' in first.query && 'user_pass' in first.query && !('ex_code' in first.query), first?.query);
    check('아이디·비밀번호는 암호화해 보낸다 (주소에 평문이 없고 URL에 안전한 글자만)', wh.calls.every(call => !JSON.stringify(call.query).includes('seller01') && !JSON.stringify(call.query).includes(wh.accounts.seller01.pass)) && /^[\w-]{40,}$/.test(first?.query.user_id ?? '') && /^[\w-]{40,}$/.test(first?.query.user_pass ?? ''), first?.query);
    check('웹하드는 디코딩 주소로 값을 풀어 쓴다 (구분자가 든 비밀번호도 그대로)', first?.id === 'seller01' && first.result === '00' && wh.decodes.at(-1)?.status === 200, { first, decodes: wh.decodes.slice(-3) });
    {
      const token = first.query.user_pass;
      let res = await fetch(`${base}/api/v1/dec?data=${token}`, { headers: { 'X-Forwarded-For': '198.51.100.200' } });
      check('디코딩 주소는 등록된 웹하드 서버 IP가 아니면 답하지 않는다 (403 · 빈 본문)', res.status === 403 && (await res.text()) === '', res.status);
      check('등록되지 않은 IP의 디코딩 호출은 운영팀에 알린다', (await admin.state()).state.notifications.some(n => /등록되지 않은 IP\(198\.51\.100\.200\)/.test(n.text)));
      res = await fetch(`${base}/bender/dec_data.php?data=${token}`, { headers: { 'X-Forwarded-For': wh.ip } });
      check('포인트리와 같은 경로(/bender/dec_data.php)로도 풀린다', res.status === 200 && (await res.text()) === wh.accounts.seller01.pass, res.status);
      res = await fetch(`${base}/api/v1/dec?dlm=${encodeURIComponent('^')}&data=${first.query.user_id}^${token}`, { headers: { 'X-Forwarded-For': wh.ip } });
      check('구분자(dlm)로 여러 값을 한 번에 풀 수 있다 (매뉴얼과 같은 방식)', res.status === 200 && (await res.text()) === 'seller01^' + wh.accounts.seller01.pass, res.status);
      res = await fetch(`${base}/api/v1/dec?data=${token.slice(0, -4)}AAAA`, { headers: { 'X-Forwarded-For': wh.ip } });
      check('변조된 값은 풀리지 않는다 (400)', res.status === 400, res.status);
      res = await fetch(`${base}/api/v1/dec?data=${token}`, { method: 'POST', headers: { 'X-Forwarded-For': wh.ip } });
      check('디코딩 주소는 GET만 받는다', res.status === 405, res.status);
    }
    check('비밀번호는 데이터 파일·서버 기록 어디에도 남지 않는다', !dbText().includes(wh.accounts.seller01.pass) && !dbText().includes('wrong-pass') && !serverLog.includes(wh.accounts.seller01.pass));
    // 연결 테스트 (최고 관리자 > 제휴사 관리): 테스트 계정으로 포인트 조회를 불러 단계별로 진단한다
    {
      const stepNames = '호출 주소|주소 조회 (DNS)|접속 · 응답|디코딩 주소 호출|결과 코드';
      const pointBefore = wh.accounts.seller01.point, exchangesBefore = wh.exchanges.size;
      r = await admin.call('probePartner', { partnerId: pd.id, loginId: 'seller01', password: wh.accounts.seller01.pass });
      check('연결 테스트: 정상이면 모든 단계 통과 · 테스트 계정 보유 포인트 표시', r.status === 200 && r.result?.ok === true && r.result.balance === 100000 && r.result.steps.map(step => step.name).join('|') === stepNames && r.result.steps.every(step => step.ok !== false) && r.result.steps.slice(2).every(step => step.ok === true), r.result ?? r.error);
      check('연결 테스트는 포인트를 움직이지 않는다 (조회만)', wh.accounts.seller01.point === pointBefore && wh.exchanges.size === exchangesBefore && callsOf('C').at(-1)?.result === '00');
      r = await admin.call('probePartner', { partnerId: pd.id, loginId: 'seller01', password: 'probe-wrong-pw' });
      const last = r.result?.steps.at(-1);
      check('연결 테스트: 틀린 비밀번호 → 결과 코드 02와 확인 안내 (접속·디코딩 단계는 통과)', r.status === 200 && r.result.ok === false && r.result.code === '02' && last?.ok === false && /02 · /.test(last.detail) && /테스트 아이디·비밀번호/.test(last.hint) && r.result.steps.slice(0, 4).every(step => step.ok !== false) && r.result.steps.slice(2, 4).every(step => step.ok === true), r.result ?? r.error);
      const realIp = wh.ip;
      wh.ip = '203.0.113.99'; // 웹하드가 등록한 것과 다른 서버에서 디코딩을 부르는 경우
      r = await admin.call('probePartner', { partnerId: pd.id, loginId: 'seller01', password: wh.accounts.seller01.pass });
      wh.ip = realIp;
      const dec = r.result?.steps.find(step => step.name === '디코딩 주소 호출');
      check('연결 테스트: 등록되지 않은 IP의 디코딩 호출 → 그 IP와 등록 안내를 보여 준다', r.status === 200 && r.result.ok === false && dec?.ok === false && /203\.0\.113\.99/.test(dec.detail) && /웹하드 서버 IP에 203\.0\.113\.99/.test(dec.hint), r.result ?? r.error);
      wh.mode = 'down';
      r = await admin.call('probePartner', { partnerId: pd.id, loginId: 'seller01', password: wh.accounts.seller01.pass });
      wh.mode = 'ok';
      const reach = r.result?.steps.find(step => step.name === '접속 · 응답');
      check('연결 테스트: 규격에 맞지 않는 응답(점검 페이지 등) → 접속·응답 단계에서 안내', r.status === 200 && r.result.ok === false && reach?.ok === false && /HTTP 503/.test(reach.detail) && /호출 주소의 경로|규격/.test(reach.hint), r.result ?? r.error);
      r = await c1.call('probePartner', { partnerId: pd.id, loginId: 'seller01', password: 'x' });
      check('연결 테스트는 최고 관리자만 할 수 있다', r.status === 403, r);
      const greenProbe = await admin.call('probePartner', { partnerId: partners.alpha.id, loginId: 'seller01', password: 'x' });
      check('호출 방식이 아닌 제휴사는 연결 테스트 대상이 아니다', greenProbe.status === 400 && /아이디·비밀번호 방식/.test(greenProbe.error ?? ''), greenProbe);
      const audit = (await admin.state()).state.audit.filter(item => item.action === '웹하드 연결 테스트');
      check('연결 테스트는 감사 기록에 남고, 비밀번호는 어디에도 남지 않는다', audit.length === 4 && audit.every(item => !item.detail.includes('seller01')) && !dbText().includes('probe-wrong-pw') && !serverLog.includes('probe-wrong-pw') && !dbText().includes(wh.accounts.seller01.pass));
    }
    r = await c2.call('callLink', { partnerId: pd.id, loginId: 'seller01', password: wh.accounts.seller01.pass });
    check('다른 회원이 연결한 아이디는 연결할 수 없다 (웹하드를 부르기 전에 거절)', r.status >= 400 && /다른 회원/.test(r.error ?? ''), r);

    // 전환 신청: 교환신청 호출 → 웹하드 차감 → 수수료를 뺀 포인트가 미확정으로
    r = await c1.call('callBalance', { partnerId: pd.id, password: wh.accounts.seller01.pass });
    check('보유 포인트 조회', r.status === 200 && r.result?.balance === 100000, r.error ?? r.result);
    r = await c1.call('callExchange', { partnerId: pd.id, amount: 1000, password: wh.accounts.seller01.pass });
    check('최소 금액보다 적으면 웹하드를 부르지 않고 거절', r.status >= 400 && callsOf('M').length === 0, r);
    r = await c1.call('callExchange', { partnerId: pd.id, amount: 500000, password: wh.accounts.seller01.pass });
    check('웹하드 포인트 부족: 결과 코드 04의 안내 문구, 적립 없음', r.status === 400 && /보유 포인트가 부족/.test(r.error ?? '') && wh.accounts.seller01.point === 100000, r);
    r = await c1.call('callExchange', { partnerId: pd.id, amount: 20000, password: wh.accounts.seller01.pass });
    const row1 = r.result;
    const ask = callsOf('M', 'N').at(-1);
    check('전환 신청 20,000 P → 웹하드 20,000 P 차감, 수수료 50%를 뺀 10,000 P가 미확정으로 적립', r.status === 200 && row1?.status === 'held' && row1.points === 10000 && row1.source === 20000 && wh.accounts.seller01.point === 80000, r.error ?? row1);
    check('교환신청 호출: user_point=20000 · ex_status=N · user_op=M · user_mode=U', ask?.query.user_point === '20000' && ask.query.user_mode === 'U' && ask.id === 'seller01', ask?.query);
    check('교환 고유키는 숫자 20자리이고 암호화해 보낸다', /^\d{20}$/.test(ask?.code ?? '') && ask.code === row1?.transferId && ask.query.ex_code !== ask.code, { code: ask?.code, transferId: row1?.transferId });
    check('연결 정보의 웹하드 보유 포인트가 응답의 잔여 포인트로 바뀐다', (await c1.state()).state.available?.[pd.id] === 80000, (await c1.state()).state.available);

    // 포인트 확정: 자동 승인 → 매체승인(S) → 교환완료(Y)
    r = await c1.call('requestConfirm', { partnerId: pd.id, amount: 10000 });
    check('포인트 확정 → 자동 승인으로 바로 사용 가능', r.status === 200 && r.result?.status === 'approved' && r.state.transactions.find(t => t.id === row1.id)?.status === 'complete', r.error ?? r.result);
    const ex1 = await until(() => { const e = wh.exchanges.get(row1.transferId); return e?.status === 'Y' ? e : null; }, 8000);
    check('웹하드에 매체승인(S) → 교환완료(Y) 순서로 통지 (user_op=D · user_mode=A)', ex1?.log.join('') === 'NSY' && callsOf('D', 'S').at(-1)?.query.user_mode === 'A' && callsOf('D', 'Y').length === 1, ex1?.log);
    check('상태 통지에는 아이디·비밀번호를 보내지 않는다', callsOf('D').every(call => !('user_id' in call.query) && !('user_pass' in call.query)));

    // 회원이 확정 전 전환을 웹하드로 되돌리기 → 신청취소(C)
    r = await c1.call('callExchange', { partnerId: pd.id, amount: 6000, password: wh.accounts.seller01.pass });
    const row2 = r.result;
    check('두 번째 전환 6,000 P → 미확정 3,000 P', r.status === 200 && row2?.points === 3000 && wh.accounts.seller01.point === 74000, r.error ?? row2);
    r = await c1.call('cancelMyTransfer', { partnerId: pd.id, transferId: row2.transferId });
    check('회원이 미확정 전환을 웹하드로 되돌린다', r.status === 200 && r.state.transactions.find(t => t.id === row2.id)?.status === 'canceled', r.error);
    check('웹하드에 신청취소(user_op=P · ex_status=C) → 웹하드 포인트 복원', !!(await until(() => wh.exchanges.get(row2.transferId)?.status === 'C' && wh.accounts.seller01.point === 80000, 8000)) && callsOf('P', 'C').at(-1)?.query.user_mode === 'A', { point: wh.accounts.seller01.point, ex: wh.exchanges.get(row2.transferId) });

    // 일부만 확정한 전환: 되돌릴 수 없고, 전부 확정된 뒤에야 교환완료를 보낸다
    r = await c1.call('callExchange', { partnerId: pd.id, amount: 8000, password: wh.accounts.seller01.pass });
    const row3 = r.result;
    r = await c1.call('requestConfirm', { partnerId: pd.id, amount: 1000 });
    check('전환 8,000 P(미확정 4,000 P) 중 1,000 P만 확정', r.status === 200 && r.result?.status === 'approved', r.error);
    r = await c1.call('cancelMyTransfer', { partnerId: pd.id, transferId: row3.transferId });
    check('일부라도 확정한 전환은 되돌릴 수 없다', r.status === 409, r);
    await until(() => wh.exchanges.get(row3.transferId)?.status === 'S', 8000);
    await sleep(600);
    check('일부 확정: 매체승인만 보내고 교환완료는 아직 보내지 않는다', wh.exchanges.get(row3.transferId)?.log.join('') === 'NS', wh.exchanges.get(row3.transferId)?.log);
    r = await c1.call('requestConfirm', { partnerId: pd.id, amount: 3000 });
    check('나머지 3,000 P 확정', r.status === 200, r.error);
    check('전부 확정되면 교환완료를 한 번 보낸다 (매체승인은 다시 보내지 않음)', !!(await until(() => wh.exchanges.get(row3.transferId)?.status === 'Y', 8000)) && wh.exchanges.get(row3.transferId).log.join('') === 'NSY', wh.exchanges.get(row3.transferId)?.log);

    // 응답 없음: 웹하드는 차감했는데 응답을 못 준 경우 → 적립하지 않고 자동 취소
    wh.mode = 'silent';
    r = await c1.call('callExchange', { partnerId: pd.id, amount: 10000, password: wh.accounts.seller01.pass });
    wh.mode = 'ok';
    const lost = r.result?.exCode;
    check('응답 없음: 적립하지 않고 "확인 중"으로 안내한다 (웹하드는 이미 10,000 P 차감)', r.status === 200 && r.result?.pending === true && wh.accounts.seller01.point === 62000 && !r.state.transactions.some(t => t.transferId === lost), r.error ?? r.result);
    check('회원 화면에 확인 중인 전환 신청이 보인다', r.state.callAttempts?.some(item => item.id === lost && item.status === 'unknown'), r.state.callAttempts);
    r = await c1.call('callExchange', { partnerId: pd.id, amount: 4000, password: wh.accounts.seller01.pass });
    check('확인이 끝나기 전에는 같은 웹하드로 다시 신청할 수 없다', r.status === 409, r);
    check('잠시 뒤 웹하드에 신청취소를 자동으로 보내 포인트를 되돌린다', !!(await until(() => wh.exchanges.get(lost)?.status === 'C' && wh.accounts.seller01.point === 72000, 12000)), { point: wh.accounts.seller01.point, ex: wh.exchanges.get(lost) });
    {
      const seen = await until(async () => { const { state } = await admin.state(); const a = state.callAttempts?.find(item => item.id === lost); return a?.status === 'voided' ? { a, state } : null; }, 6000);
      check('취소가 받아들여지면 전환 신청을 닫고 회원에게 알린다', seen && (await c1.state()).state.notifications.some(n => /처리되지 않았어요/.test(n.text)), seen?.a);
    }

    // 응답 없음 + 웹하드가 취소도 거절 → 최고 관리자가 확인한 결과로 마감
    wh.mode = 'silent'; wh.cancelMode = 'refuse';
    r = await c1.call('callExchange', { partnerId: pd.id, amount: 12000, password: wh.accounts.seller01.pass });
    wh.mode = 'ok';
    const stuck = r.result?.exCode;
    const alerted = await until(async () => { const { state } = await admin.state(); return state.notifications.some(n => n.text.includes(stuck) && /통지 실패/.test(n.text)) ? state : null; }, 12000);
    check('웹하드가 취소를 거절하면(결과 코드 09) 다시 보내지 않고 운영팀에 알린다', alerted && alerted.callAttempts.find(item => item.id === stuck)?.status === 'unknown' && alerted.webhooks.find(h => h.data?.transferId === stuck)?.status === 'failed', alerted?.callAttempts?.find(item => item.id === stuck));
    wh.cancelMode = 'ok';
    r = await admin.call('resolveCallAttempt', { id: stuck, outcome: 'credit', note: '' });
    check('결과를 정할 때는 확인 근거가 필요하다', r.status === 400, r);
    r = await admin.call('resolveCallAttempt', { id: stuck, outcome: 'credit', note: '웹하드 담당자 확인: 12,000 P 차감됨' });
    check('최고 관리자가 차감 확인 → 미확정 6,000 P 적립', r.status === 200 && r.state.transactions.some(t => t.transferId === stuck && t.status === 'held' && t.points === 6000), r.error);
    r = await c2.call('resolveCallAttempt', { id: stuck, outcome: 'void', note: 'x' });
    check('회원은 전환 신청 결과를 정할 수 없다', r.status === 401 || r.status === 403, r.status);

    // 웹하드 담당자·운영팀의 미확정 취소도 웹하드에 통지된다
    r = await admin.call('cancelTransfer', { transferId: stuck, partnerId: pd.id, reason: '모의 점검 취소' });
    check('최고 관리자가 미확정 전환 취소 → 웹하드 포인트 복원', r.status === 200 && !!(await until(() => wh.exchanges.get(stuck)?.status === 'C', 8000)), r.error ?? wh.exchanges.get(stuck));

    // 호출 방식 웹하드에 표준 웹훅 이벤트를 보내지 않는다 / 호출 기록에 쿼리 문자열이 남지 않는다
    {
      const { state } = await admin.state();
      check('호출 기록에는 주소의 경로와 결과 코드만 남는다 (값은 남지 않음)', state.apiLogs.some(log => log.partner === pd.id && log.source === 'call' && /point\.php \(교환신청 → 00\)/.test(log.path)) && state.apiLogs.filter(log => log.partner === pd.id).every(log => !/user_id|user_pass|=/.test(log.path)), state.apiLogs.filter(log => log.partner === pd.id).slice(0, 4));
      check('웹하드로 보낸 통지는 매체승인·교환완료·신청취소뿐이다', state.webhooks.filter(h => h.partner === pd.id).every(h => h.event.startsWith('transfer.')) && state.webhooks.some(h => h.partner === pd.id && h.status === 'delivered'), state.webhooks.filter(h => h.partner === pd.id).map(h => h.event + ':' + h.status));
      check('원장 점검에 이상이 없다', (await admin.call('ledgerCheck')).result?.count === 0);
    }

    // 웹하드가 내려가 있을 때 · 비밀번호 대입 제한
    wh.mode = 'down';
    r = await c1.call('callBalance', { partnerId: pd.id, password: wh.accounts.seller01.pass });
    check('웹하드 서버 장애: 조회는 안내 문구로 실패 (502)', r.status === 502 && /응답을 받지 못했습니다/.test(r.error ?? ''), r);
    wh.mode = 'ok';
    const m3 = client();
    r = await m3.call('signup', { name: '박대입', email: 'm3@members.sim.test', password: 'Member2026pw', confirm: 'Member2026pw', terms: true, privacy: true, age: true });
    let blocked = null;
    for (let i = 0; i < 7 && !blocked; i++) { const t = await m3.call('callLink', { partnerId: pd.id, loginId: 'seller0' + (i + 2), password: 'guess' + i }); if (t.status === 429) blocked = { at: i, calls: callsOf('C').length }; }
    check('아이디·비밀번호 확인에 5번 실패하면 웹하드를 더 부르지 않고 잠시 막는다', blocked?.at === 5, blocked);

    // 접속조차 되지 않는 주소(주소 조회 실패): 웹하드가 요청을 받지 못했으므로 '확인 중'으로 묶어 두지 않고 바로 닫는다
    {
      const live = { ...base15, active: true, flow: 'call', adapter: 'pointree', ip: wh.ip, feeRate: 50, autoApprove: true };
      r = await admin.call('updatePartner', { ...live, callUrl: 'https://no-such-webhard-host.invalid/point.php' });
      const before = wh.calls.length;
      r = await c1.call('callExchange', { partnerId: pd.id, amount: 4000, password: wh.accounts.seller01.pass });
      const { state } = await admin.state();
      const closed = state.callAttempts.find(item => item.partner === pd.id && item.source === 4000 && item.code === 'NET');
      check('접속되지 않는 주소: 안내 문구로 실패하고(502) 전환 신청은 바로 닫힌다 (자동 취소·확인 필요 없음)', r.status === 502 && closed?.status === 'refused' && wh.calls.length === before && !state.webhooks.some(h => h.data?.transferId === closed.id), { status: r.status, error: r.error, closed });
      check('호출 기록에 접속 실패 사유가 남는다', state.apiLogs.some(log => log.partner === pd.id && log.source === 'call' && /교환신청 → (ENOTFOUND|EAI_AGAIN)/.test(log.path)), state.apiLogs.filter(log => log.source === 'call').slice(0, 2));
      r = await admin.call('updatePartner', { ...live, callUrl: 'https://pointdisk.sim.test/point.php' });
      r = await c1.call('callExchange', { partnerId: pd.id, amount: 4000, password: wh.accounts.seller01.pass });
      check('주소를 되돌리면 바로 다시 신청할 수 있다', r.status === 200 && r.result?.status === 'held', r.error);
      await c1.call('cancelMyTransfer', { partnerId: pd.id, transferId: r.result?.transferId });
    }
    // 같은 웹하드 아이디를 계정을 바꿔 가며 대입하는 것을 막는다 (아이디 기준 1시간 10회)
    {
      const guessers = [client(), client(), client()];
      for (const [i, who] of guessers.entries()) await who.call('signup', { name: '대입회원' + i, email: `guess${i}@members.sim.test`, password: 'Member2026pw', confirm: 'Member2026pw', terms: true, privacy: true, age: true });
      for (const who of guessers.slice(0, 2)) for (let i = 0; i < 5; i++) await who.call('callLink', { partnerId: pd.id, loginId: 'victim77', password: 'bad' + i });
      const before = callsOf('C').length;
      r = await guessers[2].call('callLink', { partnerId: pd.id, loginId: 'Victim77', password: wh.accounts.victim77.pass });
      check('한 아이디에 10번 실패가 쌓이면 다른 계정에서도 그 아이디를 잠시 연결할 수 없다 (웹하드를 부르지 않음)', r.status === 429 && /이 웹하드 아이디/.test(r.error ?? '') && callsOf('C').length === before, r);
      // 맞게 입력하면 그 회원의 실패 횟수는 지워진다
      const fair = client();
      await fair.call('signup', { name: '정상회원', email: 'fair@members.sim.test', password: 'Member2026pw', confirm: 'Member2026pw', terms: true, privacy: true, age: true });
      for (let i = 0; i < 4; i++) await fair.call('callLink', { partnerId: pd.id, loginId: 'other88', password: 'typo' + i });
      r = await fair.call('callLink', { partnerId: pd.id, loginId: 'other88', password: wh.accounts.other88.pass });
      const linked = r.status === 200;
      await fair.call('callBalance', { partnerId: pd.id, password: 'typo-a' });
      r = await fair.call('callBalance', { partnerId: pd.id, password: 'typo-b' });
      check('4번 틀린 뒤 맞게 입력하면 연결되고, 실패 횟수가 지워져 이후 오타에 바로 막히지 않는다', linked && r.status === 400, { linked, status: r.status, error: r.error });
    }
    // 개별 수수료: 최고 관리자가 회원별로 정한 출금 수수료율이 전체 설정보다 먼저 적용된다
    r = await admin.call('setMemberFees', { userId: c1Id, withdraw: 2.2, gift: '' });
    check('회원 개별 출금 수수료 2.2% 설정', r.status === 200 && r.state.accounts.find(a => a.id === c1Id)?.fees?.withdraw === 2.2, r.error);
    r = await admin.call('setMemberFees', { userId: c1Id, withdraw: 55 });
    check('개별 수수료율 범위(0~30%) 검사', r.status === 400, r);
    r = await admin.call('setMemberFees', { userId: c1Id, withdraw: '' });
    check('개별 수수료를 비우면 전체 설정으로 돌아간다', r.status === 200 && !r.state.accounts.find(a => a.id === c1Id)?.fees, r.error);
  }
  return { admin, m1, m1Id, m2, m2Id, partners, alphaApi, betaApi, linkedProduct, unlinkedProduct, adminSecret, bal };
}

let failed = false;
try { await main(); }
catch (error) { failed = true; console.error('\n[모의 점검 중단]', error); }
finally {
  await stopServer(serverProc);
  worldServer.close();
  const bad = results.filter(item => !item.ok);
  console.log(`\n══ 결과: ${results.length - bad.length}/${results.length} 통과${bad.length ? ` · 실패 ${bad.length}건` : ''} ══`);
  for (const item of bad) console.log(`  ✗ [${item.section}] ${item.label}`);
  if (keep || bad.length || failed) { writeFileSync(join(dataDir, 'server.log'), serverLog); console.log(`데이터·서버 로그: ${dataDir}`); }
  else rmSync(dataDir, { recursive: true, force: true });
  process.exit(bad.length || failed ? 1 : 0);
}
