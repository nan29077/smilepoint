// 백업 복구 준비 — 백업 파일을 풀고(암호 해제·압축 해제) 원장 점검까지 한 뒤 복구용 db.json을 따로 만든다.
// 지금 쓰는 data/db.json은 건드리지 않는다. 확인이 끝나면 서버를 멈추고 직접 바꿔 넣는다 (README '백업과 복구').
//   실행: npm run restore -- <백업 파일> [만들 파일=restored-db.json]
//   암호화된 외부 백업(.enc)은 BACKUP_ENCRYPTION_KEY 환경 변수에 올릴 때 쓴 키를 넣고 실행한다.
//     PowerShell: $env:BACKUP_ENCRYPTION_KEY="키"; npm.cmd run restore -- db-2026-12-17.json.gz.enc
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { encryptionKey, unpack } from '../backup-remote.mjs';
import * as S from '../state.js';

const [input, output = 'restored-db.json'] = process.argv.slice(2);
const stop = (message, code = 2) => { console.error(`[복구] ${message}`); process.exit(code); };
if (!input) stop('백업 파일을 지정해 주세요. 예) npm run restore -- data/backups/db-2026-12-17.json');
if (!existsSync(input)) stop(`${input} 파일이 없습니다.`);
if (existsSync(output)) stop(`${output} 파일이 이미 있습니다. 다른 이름을 지정하거나 지운 뒤 다시 실행해 주세요.`);
let text, state;
try { text = unpack(readFileSync(input), encryptionKey(process.env.BACKUP_ENCRYPTION_KEY)); }
catch (error) { stop(error.message); }
try { state = JSON.parse(text); } catch { stop('백업 내용이 올바른 데이터(JSON)가 아닙니다. 파일이 손상되었을 수 있습니다.'); }
if (!Array.isArray(state?.accounts) || !Array.isArray(state?.transactions)) stop('스마일포인트 데이터 형식이 아닙니다.');
const problems = S.ledgerCheck(S.normalize(structuredClone(state), false));
writeFileSync(output, text);
const members = state.accounts.filter(item => item.role === 'user' && item.status !== 'deleted').length;
const last = state.transactions.map(row => row.updated ?? row.date).sort().at(-1);
console.log(`복구용 파일을 만들었습니다: ${output}`);
console.log(`  회원 ${members.toLocaleString('ko-KR')}명 · 거래 ${state.transactions.length.toLocaleString('ko-KR')}건 · 마지막 거래 ${last ?? '없음'}`);
console.log(problems.length ? `  원장 점검: 확인이 필요한 항목 ${problems.length}건 — 내용을 확인한 뒤 복구할지 정해 주세요.` : '  원장 점검: 이상 없음');
for (const item of problems.slice(0, 20)) console.log(`    - [${item.code}] ${item.title} · ${item.ref}`);
console.log('\n복구 순서: ① 서버 중지 ② 지금 data/db.json을 다른 이름으로 보관 ③ 이 파일을 data/db.json으로 복사 ④ 서버 시작 ⑤ 최고 관리자 > 외부 연동 > 원장 점검 확인');
console.log('  (백업 시점 이후의 거래는 들어 있지 않습니다. 그 사이 웹하드 전환·지급대행 결과는 각 업체의 조회 API·관리 화면으로 맞춰야 합니다.)');
process.exit(problems.length ? 1 : 0);
