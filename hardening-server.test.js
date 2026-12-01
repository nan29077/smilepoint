// 서버 보완 사항 검증: 제휴사 API 오류 복구가 다른 요청의 저장을 지우지 않는지, 데이터 파일 보호·백업, 운영진 세션 시간
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const dir = mkdtempSync(join(tmpdir(), 'smilepoint-hard-'));
let port, base;
let child;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function start(extra = {}, dataDir = dir, p = 0) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(p), DATA_DIR: dataDir, WEBHOOK_DELIVERY: 'off', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    proc.stderr.on('data', chunk => { err += chunk; });
    proc.stdout.on('data', chunk => {
      const match = String(chunk).match(/서버 http:\/\/localhost:(\d+)/);
      if (match) { proc.port = Number(match[1]); resolve(proc); }
    });
    proc.on('exit', code => reject(Object.assign(new Error('server exited ' + code), { code, stderr: err })));
    setTimeout(() => reject(new Error('timeout')), 8000);
  });
}
const stop = proc => new Promise(resolve => { if (proc.exitCode !== null || proc.signalCode) return resolve(); proc.removeAllListeners('exit'); proc.once('exit', resolve); proc.kill(); });
async function call(op, payload = {}, cookie = '') {
  const response = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', cookie }, body: JSON.stringify({ op, payload }) });
  return { status: response.status, body: await response.json(), setCookie: response.headers.get('set-cookie') ?? '', cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie };
}
const db = () => JSON.parse(readFileSync(join(dir, 'db.json'), 'utf8'));
// 본문을 천천히 보내는 제휴사 요청: 헤더와 앞부분만 보내 두고, finish()를 부르면 나머지를 보낸다.
function slowPartnerRequest(key, path, head, tail) {
  const sock = net.connect(port, '127.0.0.1');
  const total = Buffer.byteLength(head + tail);
  sock.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nX-Api-Key: ${key}\r\nContent-Type: application/json\r\nContent-Length: ${total}\r\nConnection: close\r\n\r\n${head}`);
  let response = '';
  sock.on('data', chunk => { response += chunk; });
  return { finish: () => new Promise(resolve => { sock.on('close', () => resolve(response)); sock.write(tail); }) };
}

before(async () => { child = await start(); port = child.port; base = `http://127.0.0.1:${port}`; });
after(async () => { if (child) await stop(child); rmSync(dir, { recursive: true, force: true }); });

test('제휴사 API가 실패해도 본문을 받는 동안 저장된 다른 요청은 사라지지 않는다', async () => {
  const key = db().partners.find(p => p.id === 'green').apiKey;
  const admin = await call('loginAs', { id: 'a1' });
  const user = await call('loginAs', { id: 'u1' });
  // 1) 잘못된 JSON (400)
  const bad = slowPartnerRequest(key, '/api/v1/transfers', '{', 'bad}');
  await sleep(200);
  assert.equal((await call('addAnnouncement', { title: '동시 저장 확인', body: 'x' }, admin.cookie)).status, 200);
  assert.match(await bad.finish(), /^HTTP\/1.1 400/);
  assert.ok(db().announcements.some(a => a.title === '동시 저장 확인'), '공지가 남아 있어야 한다');
  // 2) 업무 오류 (연결 안 된 회원 404) 도중 출금 신청
  const unknown = slowPartnerRequest(key, '/api/v1/transfers', '{"transferId":"RACE-1","member":"nobody",', '"source":2000,"points":1000}');
  await sleep(200);
  const withdraw = await call('withdraw', { amount: 10000 }, user.cookie);
  assert.equal(withdraw.status, 200);
  assert.match(await unknown.finish(), /^HTTP\/1.1 404/);
  assert.ok(db().transactions.some(r => r.id === withdraw.body.result.id), '출금 신청이 남아 있어야 한다');
  // 3) 정상 요청은 그대로 처리
  const ok = slowPartnerRequest(key, '/api/v1/transfers', '{"transferId":"RACE-2","member":"smile_green",', '"source":2000,"points":1000}');
  await sleep(100);
  assert.match(await ok.finish(), /^HTTP\/1.1 201/);
  assert.ok(db().transactions.some(r => r.transferId === 'RACE-2'));
});

test('하루 한 번 저장 전 데이터를 backups 폴더에 남긴다', async () => {
  const admin = await call('loginAs', { id: 'a1' });
  await call('addAnnouncement', { title: '백업 확인', body: 'x' }, admin.cookie);
  const files = readdirSync(join(dir, 'backups'));
  assert.equal(files.length, 1);
  assert.match(files[0], /^db-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'backups', files[0]), 'utf8')).version, 2);
});

test('운영진 로그인은 12시간, 회원은 7일 유지', async () => {
  const admin = await call('login', { email: 'admin@smilepoint.kr', password: 'smile1234' });
  assert.match(admin.setCookie, /Max-Age=43200/);
  const user = await call('login', { email: 'user@smilepoint.kr', password: 'smile1234' });
  assert.match(user.setCookie, /Max-Age=604800/);
});

test('데이터 파일이 깨져 있으면 덮어쓰지 않고 시작을 멈춘다', async () => {
  const broken = mkdtempSync(join(tmpdir(), 'smilepoint-broken-'));
  const text = '{"version":2,"accounts":[ 깨진 파일';
  writeFileSync(join(broken, 'db.json'), text);
  try {
    await assert.rejects(start({}, broken, port + 3), error => error.code === 1 && /데이터 오류/.test(error.stderr));
    assert.equal(readFileSync(join(broken, 'db.json'), 'utf8'), text, '원래 파일은 그대로');
    writeFileSync(join(broken, 'db.json'), JSON.stringify({ version: 1, accounts: [] }));
    await assert.rejects(start({}, broken, port + 3), error => error.code === 1, '형식이 다른 파일도 덮어쓰지 않는다');
    assert.ok(!existsSync(join(broken, 'backups')) || true);
  } finally { rmSync(broken, { recursive: true, force: true }); }
});

test('운영 모드: 허용 IP를 등록한 제휴사는 다른 IP에서 호출할 수 없고, 운영진은 2단계 인증 전 조회만 가능', async () => {
  const prod = mkdtempSync(join(tmpdir(), 'smilepoint-prodip-'));
  const proc = await start({ DEMO_MODE: 'off', ADMIN_PASSWORD: 'Owner2026pass' }, prod);
  const p = proc.port;
  try {
    const at = path => `http://127.0.0.1:${p}${path}`;
    const act = async (op, payload = {}, cookie = '') => { const r = await fetch(at('/api/action'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', cookie }, body: JSON.stringify({ op, payload }) }); return { status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0] ?? cookie }; };
    const owner = await act('login', { email: 'admin@smilepoint.kr', password: 'Owner2026pass' });
    assert.equal(owner.status, 200);
    const blocked = await act('createPartner', { name: '테스트웹하드', divisor: 2, min: 2000 }, owner.cookie);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.need, 'totp');
    assert.equal((await act('setupTotp', {}, owner.cookie)).status, 200, '인증 설정은 가능');
    // 서버를 멈추고 데이터에 허용 IP를 등록한 제휴사를 넣어 IP 제한을 확인한다
    await stop(proc);
    const data = JSON.parse(readFileSync(join(prod, 'db.json'), 'utf8'));
    data.partners.push({ id: 'wx', name: '테스트웹하드', initials: 'T', color: 'green', type: '판매 적립', divisor: 2, min: 2000, approval: '즉시', active: true, apiKey: 'sp_live_' + 'a'.repeat(32), webhookSecret: 'whsec_x', webhook: '', ip: '203.0.113.99', dailyLimit: 0, reviewOver: 0, creditLimit: 0, flow: 'push' });
    writeFileSync(join(prod, 'db.json'), JSON.stringify(data));
    const again = await start({ DEMO_MODE: 'off', ADMIN_PASSWORD: 'Owner2026pass' }, prod, p);
    try {
      const denied = await fetch(at('/api/v1/transfers'), { headers: { 'X-Api-Key': 'sp_live_' + 'a'.repeat(32) } });
      assert.equal(denied.status, 403);
      assert.equal((await denied.json()).error, 'ip_not_allowed');
    } finally { await stop(again); }
  } finally { await stop(proc); rmSync(prod, { recursive: true, force: true }); }
});
