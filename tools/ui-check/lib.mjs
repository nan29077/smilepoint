// 화면 점검 공통 도구: 브라우저(Playwright) 불러오기와 점검용 데모 서버 띄우기.
// Playwright는 이 저장소의 필수 패키지가 아니다. 화면 점검을 돌릴 PC에만 설치한다:  npm i -D playwright && npx playwright install chromium
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

async function loadPlaywright() {
  try { return (await import('playwright')).chromium; } catch {}
  // 전역 설치 위치 (PLAYWRIGHT_DIR로 지정하거나, 흔한 위치를 찾아본다)
  for (const dir of [process.env.PLAYWRIGHT_DIR, '/opt/npm-tools/node_modules', join(process.env.APPDATA ?? '', 'npm', 'node_modules')].filter(Boolean)) {
    try { return createRequire(join(dir, '/'))('playwright').chromium; } catch {}
  }
  console.error('화면 점검에는 Playwright가 필요합니다:  npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}
export async function launch() {
  const chromium = await loadPlaywright();
  const chrome = process.env.CHROME_PATH ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(path => existsSync(path));
  return chromium.launch({ ...(chrome ? { executablePath: chrome } : {}), args: ['--no-sandbox'] });
}
// 임시 데이터 폴더로 데모 서버를 띄운다 (실제 data/ 폴더는 건드리지 않는다). 반환: { base, stop }
export function startServer(extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'smilepoint-ui-'));
  const port = 4100 + Math.floor(Math.random() * 800);
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, DEMO_MODE: 'on', WEBHOOK_DELIVERY: 'off', PUBLIC_URL: '', ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    const stop = () => new Promise(done => { proc.removeAllListeners('exit'); proc.once('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} done(log); }); proc.kill(); });
    proc.stdout.on('data', chunk => { log += chunk; if (String(chunk).includes('서버 http')) resolve({ base: `http://127.0.0.1:${port}`, stop, log: () => log }); });
    proc.stderr.on('data', chunk => { log += chunk; });
    proc.on('exit', code => reject(new Error('서버가 시작되지 않았습니다 (종료 코드 ' + code + ')\n' + log)));
    setTimeout(() => reject(new Error('서버 시작 시간 초과')), 10000).unref();
  });
}
// 서버 로그에서 오류 줄만 고른다 (시작 안내·메일 미설정 안내 제외)
export const serverErrors = log => log.split('\n').filter(line => /Error|오류|\bat\s.+:\d+:\d+/.test(line) && !/\[mail\]/.test(line));
