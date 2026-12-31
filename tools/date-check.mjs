// 날짜 점검 (npm run check:dates)
// 자동 테스트를 '다른 날짜'에서 돌려, 오늘은 통과하지만 특정 요일·월초·월말·연초에만 실패하는 테스트나 기능을 찾는다.
// (14차 점검에서 매월 1~11일, 그리고 토·일요일에만 실패하는 정산 테스트 5개를 이 방법으로 찾았다.)
//   node tools/date-check.mjs            다음 달 1~7일(모든 요일 + 월초) · 16일 0시 · 말일 자정 직전 = 9개 시점 (15분 안팎)
//   node tools/date-check.mjs --quick    다음 달 1일 · 첫 일요일 · 말일 = 3개 시점
//   node tools/date-check.mjs --full     연동 모의 점검(sim.test.js)까지 포함 (시점마다 1분쯤 더 걸림)
//   node tools/date-check.mjs 2027-03-01T00:05:00+09:00 ...   시점을 직접 지정 (ISO 형식, 여러 개 가능)
// 시각은 tools/date-shift.mjs가 옮긴다 (테스트가 띄우는 서버도 같은 시각을 본다). 실제 data/ 폴더는 쓰지 않는다.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = name => args.includes('--' + name);
const given = args.filter(item => !item.startsWith('--'));
for (const item of given) if (Number.isNaN(Date.parse(item))) { console.error(`시점을 읽지 못했습니다: ${item}  (예: 2027-03-01T00:05:00+09:00)`); process.exit(2); }

// 한국 시간 기준 다음 달의 날짜들
const pad = n => String(n).padStart(2, '0');
const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date()).split('-').map(Number);
const next = new Date(Date.UTC(year, month, 1)); // 다음 달 1일
const ny = next.getUTCFullYear(), nm = next.getUTCMonth() + 1;
const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
const at = (day, time) => `${ny}-${pad(nm)}-${pad(day)}T${time}+09:00`;
const firstSunday = 1 + (7 - next.getUTCDay()) % 7;
const times = ['00:10:00', '13:00:00', '23:58:40']; // 자정 직후(UTC로는 전날) · 낮 · 자정 직전(테스트 도중 날짜가 바뀜)
const points = given.length ? given
  : flag('quick') ? [at(1, times[0]), at(firstSunday, times[1]), at(last, times[2])]
  : [...Array.from({ length: 7 }, (_, i) => at(i + 1, times[i % 3])), at(16, '00:05:00'), at(last, times[2])];

const files = readdirSync(root).filter(name => name.endsWith('.test.js') && (flag('full') || name !== 'sim.test.js')).sort();
const preload = pathToFileURL(join(root, 'tools', 'date-shift.mjs')).href;
const weekday = iso => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', weekday: 'short' }).format(new Date(iso));

console.log(`날짜 점검: ${points.length}개 시점 × 테스트 파일 ${files.length}개${flag('full') ? '' : ' (연동 모의 점검 제외 — 포함하려면 --full)'}`);
let bad = 0;
for (const point of points) {
  const started = Date.now();
  const shift = Date.parse(point) - Date.now();
  const run = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, SHIFT_MS: String(shift), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${preload}`.trim() },
  });
  const out = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  const failed = [...new Set([...out.matchAll(/^not ok \d+ - (.+)$/gm)].map(match => match[1]))];
  const passed = Number(/^# pass (\d+)$/m.exec(out)?.[1] ?? 0);
  const seconds = Math.round((Date.now() - started) / 1000);
  const broken = run.status !== 0 && !failed.length; // 테스트가 시작도 못 한 경우
  if (failed.length || broken) bad++;
  console.log(`${failed.length || broken ? '✗' : '✓'} ${point} (${weekday(point)}) · 통과 ${passed}개${failed.length ? ` · 실패 ${failed.length}개` : ''} · ${seconds}초`);
  for (const name of failed) console.log('    ✗ ' + name);
  if (broken) console.log('    테스트를 실행하지 못했습니다: ' + out.trim().split('\n').slice(-3).join(' / ').slice(0, 300));
}
console.log(bad ? `\n══ 날짜 점검: ${bad}개 시점에서 실패 ══` : '\n══ 날짜 점검: 모든 시점 통과 ══');
process.exit(bad ? 1 : 0);
