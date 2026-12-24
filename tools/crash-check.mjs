// 강제 종료 복구 점검 (npm run check:crash)
// 임시 데이터 폴더로 서버를 띄워 요청을 쏟아붓는 중에 강제로 끄고(SIGKILL) 다시 켠다. 6번 되풀이하며 확인하는 것:
//   데이터 파일이 깨지지 않았는지 · 성공 응답을 준 거래가 모두 남아 있는지 · 재시작 후 원장 점검에 문제가 없는지
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'sp-crash-'));
const port = 4700 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${port}`;
const start = () => new Promise((resolve, reject) => { const proc = spawn(process.execPath, ['server.mjs'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, DEMO_MODE: 'on', WEBHOOK_DELIVERY: 'off', PUBLIC_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] }); proc.log = ''; proc.stdout.on('data', c => { proc.log += c; if (String(c).includes('서버 http')) resolve(proc); }); proc.stderr.on('data', c => { proc.log += c; }); proc.on('exit', code => reject(new Error('exit ' + code + proc.log))); setTimeout(() => reject(new Error('timeout')), 8000); });
const post = async (cookie, op, payload = {}) => { try { const r = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ op, payload }) }); return { status: r.status, body: await r.json().catch(() => ({})), cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] }; } catch { return { status: 0, body: {} }; } };
let problems = 0, acked = 0, lost = 0;
for (let round = 0; round < 6; round++) {
  let proc = await start();
  const u = (await post('', 'loginAs', { id: 'u1' })).cookie;
  const done = [];
  // 요청을 쏟아붓는 중에 강제 종료
  const flood = (async () => { for (let i = 0; i < 400; i++) { const r = await post(u, 'charge', { amount: 1000 + ((round * 400 + i) % 900) * 10 }); if (r.status === 200) done.push(r.body.result?.id); else if (r.status === 0) break; } })();
  await new Promise(r => setTimeout(r, 150 + Math.random() * 400));
  proc.removeAllListeners('exit'); proc.kill('SIGKILL');
  await flood;
  await new Promise(r => setTimeout(r, 200));
  // 파일 확인
  let db;
  try { db = JSON.parse(readFileSync(join(dir, 'db.json'), 'utf8')); } catch (error) { problems++; console.log(`✗ ${round}: db.json 손상 ${error.message}`); continue; }
  const have = new Set(db.transactions.map(t => t.id));
  const missing = done.filter(id => id && !have.has(id));
  acked += done.length; lost += missing.length;
  proc = await start();
  const a = (await post('', 'loginAs', { id: 'a1' })).cookie;
  const check = await post(a, 'ledgerCheck', {});
  const count = check.body.result?.count;
  console.log(`${count === 0 && !missing.length ? '✓' : '✗'} ${round + 1}회차: 강제 종료 전 성공 응답 ${done.length}건 · 재시작 후 없는 거래 ${missing.length}건 · 원장 점검 문제 ${count} · 남은 파일 ${readdirSync(dir).filter(f => /tmp/.test(f)).length}개(임시)`);
  if (count !== 0 || missing.length) problems++;
  if (/Error|오류/.test(proc.log.replace(/\[mail\].*/g, ''))) { console.log('  재시작 로그:', proc.log.split('\n').filter(l => /Error|오류/.test(l)).slice(0, 3)); }
  proc.removeAllListeners('exit'); proc.kill(); await new Promise(r => setTimeout(r, 200));
}
try { rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(`성공 응답 ${acked}건 중 유실 ${lost}건 · 문제 ${problems}회`);
process.exit(problems ? 1 : 0);
