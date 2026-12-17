// 연동 모의 점검(tools/integration-sim.mjs)을 테스트로도 돌린다.
// 가짜 외부 서버(웹하드·PG·지급대행·1원 인증·메일·소셜 로그인·커넥터)를 띄우고 서버를 운영 모드로 실행해 연동 경로 전체를 확인한다 (약 1분).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

test('연동 모의 점검: 운영 모드에서 외부 연동 경로 전체가 통과한다', { timeout: 240000 }, async () => {
  const { code, output } = await new Promise(resolve => {
    let output = '';
    const proc = spawn(process.execPath, ['tools/integration-sim.mjs'], { stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.on('data', chunk => { output += chunk; });
    proc.stderr.on('data', chunk => { output += chunk; });
    proc.on('exit', code => resolve({ code, output }));
  });
  const failed = output.split('\n').filter(line => /✗|중단/.test(line)).join('\n');
  assert.equal(code, 0, `연동 모의 점검 실패:\n${failed || output.slice(-2000)}`);
  assert.match(output, /결과: (\d+)\/\1 통과/);
});
