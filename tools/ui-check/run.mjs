// 화면 점검 한 번에 돌리기 (npm run ui)
//   node tools/ui-check/run.mjs            전 메뉴 화면 → 화면 조작(PC·모바일) → 서버 없는 데모 → 낱말 줄바꿈
//   node tools/ui-check/run.mjs --click    전 메뉴 화면에서 버튼(상세·수정 창)도 눌러 본다 (오래 걸림)
//   node tools/ui-check/run.mjs --shots 폴더   화면 그림을 폴더에 남긴다
//   node tools/ui-check/run.mjs --verbose  화면 조작 항목을 하나씩 출력
// 단계마다 임시 데이터로 데모 서버를 새로 띄우므로 실제 data/ 폴더는 바뀌지 않는다. Playwright가 필요하다 (lib.mjs 참고).
import { launch, serverErrors, startServer } from './lib.mjs';
import { checkFlows } from './flows.mjs';
import { checkScreens } from './screens.mjs';
import { checkStatic } from './static.mjs';
import { checkWords } from './words.mjs';

const args = process.argv.slice(2);
const flag = name => args.includes('--' + name);
const value = name => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : ''; };
const browser = await launch();
let failed = 0;
async function step(run, needsServer = true) {
  const server = needsServer ? await startServer() : null;
  let result;
  try { result = await run(server?.base); }
  catch (error) { result = { summary: '점검 중단', failed: 1, lines: [String(error.stack ?? error).split('\n').slice(0, 3).join(' ')] }; }
  const errors = server ? serverErrors(await server.stop()) : [];
  failed += result.failed + errors.length;
  console.log(`${result.failed || errors.length ? '✗' : '✓'} ${result.summary}${errors.length ? ` · 서버 로그 오류 ${errors.length}줄` : ''}`);
  for (const line of [...result.lines, ...errors.slice(0, 10)]) console.log('    ' + line);
}
await step(base => checkScreens(browser, base, { click: flag('click'), shotsDir: value('shots') }));
await step(base => checkFlows(browser, base, 1366, { verbose: flag('verbose') }));
await step(base => checkFlows(browser, base, 390, { verbose: flag('verbose') }));
await step(() => checkStatic(browser), false);
await step(base => checkWords(browser, base));
await browser.close();
console.log(failed ? `\n══ 화면 점검: 확인이 필요한 항목 ${failed}건 ══` : '\n══ 화면 점검: 모두 통과 ══');
process.exit(failed ? 1 : 0);
