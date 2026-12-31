// 스마일 포인트 서버
// - 정적 파일 제공 (미리보기 포트 2001)
// - /api/*      : 로그인 세션(HttpOnly 쿠키) 기반 서비스 API. 데이터는 data/db.json에 저장한다.
// - /api/v1/*   : 웹하드 제휴사 서버용 API (X-Api-Key 인증)
// - /auth/*     : 카카오·네이버·구글 OAuth (.env에 키가 있을 때만 동작)
// - /api/payout/webhook : 지급대행사의 이체 결과 통지 (payout.mjs)
import { createHash, createHmac, createPrivateKey, randomBytes, scryptSync, sign as cryptoSign, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clean, dispatch, ops, sanitizeInput } from './actions.js';
import { bankCodes, escape, testPassword } from './catalog.js';
import { findTheme } from './views/themes.js';
import { providerConfig, pendingJobs, finishJob, staleVoucherJobs } from './provider-jobs.mjs';
import { createPayoutProvider } from './payout.mjs';
import { createPg } from './pg.mjs';
import { adapterFor, adapterList, adapters, callable, checkCommands, DECIDABLE, loadAdapters, openValue, sealValue } from './webhard.mjs';
import { createRemoteBackup } from './backup-remote.mjs';
import * as S from './state.js';

const root = fileURLToPath(new URL('.', import.meta.url));
loadEnv(join(root, '.env'));
const env = process.env;
const port = Number(env.PORT || 2001);
const host = env.HOST || '127.0.0.1';
// 설정이 잘못돼 시작하지 못할 때는 긴 오류 추적 대신 이유 한 줄만 보여 준다 (시작한 뒤의 오류는 그대로 기록하고 종료).
let booted = false;
process.on('uncaughtException', error => {
  if (booted) console.error('[치명적 오류]', error);
  else console.error(`\n[시작 실패] ${error?.message ?? error}\n설정(.env)과 데이터 폴더를 확인한 뒤 다시 실행해 주세요.`);
  process.exit(1);
});
const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, '');
const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
// 데모 모드(테스트 계정 로그인·데모 초기화·인증번호 화면 표시)는 내 PC(127.0.0.1)에서 실행할 때만 기본으로 켜진다.
// 외부에 여는 서버(HOST=0.0.0.0, https 주소, NODE_ENV=production)는 DEMO_MODE=on을 직접 적지 않으면 운영 모드로 시작한다.
const demo = env.DEMO_MODE ? env.DEMO_MODE !== 'off' : loopback && !publicUrl.startsWith('https://') && env.NODE_ENV !== 'production';
const dataDir = env.DATA_DIR || join(root, 'data');
const secureCookie = env.COOKIE_SECURE === 'on' || publicUrl.startsWith('https://');
const webhookDelivery = (env.WEBHOOK_DELIVERY ?? 'on') !== 'off';
const proxyHops = env.TRUST_PROXY === 'on' ? Math.max(1, Number(env.TRUST_PROXY_HOPS) || 1) : 0;
const sessionDays = 7;
const staffSessionHours = Math.max(1, Number(env.STAFF_SESSION_HOURS) || 12); // 운영진(최고·웹하드 관리자) 로그인 유지 시간
if (demo && !loopback) console.warn('\n[보안 경고] 외부에서 접속할 수 있는 주소에서 데모 모드가 켜져 있습니다. 누구나 테스트 계정(최고 관리자 포함)으로 로그인할 수 있습니다. 운영 전 DEMO_MODE=off로 바꾸세요.\n');
// ───────── 연동 설정 점검 (시작할 때 한 번) ─────────
// 주소 형식이 틀리면 시작하지 않는다 (요청할 때마다 조용히 실패하는 것보다 시작 단계에서 알리는 편이 안전하다).
// 그 밖의 누락·위험 설정은 [연동 점검] 경고로 남긴다.
const configWarnings = [];
{
  const local = name => /^(localhost|127\.|\[?::1\]?$)/.test(name);
  const warn = text => configWarnings.push(text);
  for (const key of ['PUBLIC_URL', 'MAIL_WEBHOOK_URL', 'BANK_VERIFY_URL', 'PAYOUT_API_URL', 'TOSS_API_URL']) {
    if (!env[key]) continue;
    let parsed;
    try { parsed = new URL(env[key]); } catch { throw new Error(`${key} 값이 올바른 주소가 아닙니다: ${env[key]}`); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(`${key}는 http:// 또는 https:// 로 시작해야 합니다: ${env[key]}`);
    if (!demo && parsed.protocol === 'http:' && !local(parsed.hostname)) warn(`${key}가 http 주소입니다. 운영에서는 https를 써야 내용과 인증 키가 평문으로 노출되지 않습니다.`);
  }
  if (!demo && !publicUrl.startsWith('https://')) warn('PUBLIC_URL이 https가 아닙니다. 로그인 쿠키에 Secure가 붙지 않고, 소셜 로그인·Apple·PG 결제 복귀 주소로 등록할 수 없습니다.');
  if (!demo && loopback && !proxyHops) warn('HOST가 127.0.0.1인데 TRUST_PROXY가 꺼져 있습니다. 리버스 프록시 뒤라면 모든 접속이 같은 IP로 보여 로그인 시도 제한과 제휴사 허용 IP 확인이 잘못 동작합니다. TRUST_PROXY=on을 넣어 주세요.');
  if (!!env.PAYOUT_API_URL !== !!env.PAYOUT_API_KEY) warn(`지급대행: ${env.PAYOUT_API_URL ? 'PAYOUT_API_KEY' : 'PAYOUT_API_URL'}가 비어 있어 지급대행 연동을 끈 채 시작합니다.`);
  if (env.PAYOUT_API_URL && env.PAYOUT_API_KEY && !env.PAYOUT_WEBHOOK_SECRET) warn('지급대행: PAYOUT_WEBHOOK_SECRET이 없어 이체 결과 통지를 받지 못합니다 (1분 간격 상태 조회로만 확인).');
  if (env.MAIL_WEBHOOK_URL && !env.MAIL_WEBHOOK_TOKEN) warn('메일: MAIL_WEBHOOK_TOKEN이 없어 인증 없이 메일 발송 주소를 호출합니다.');
  if (env.BANK_VERIFY_URL && !env.BANK_VERIFY_TOKEN) warn('1원 인증: BANK_VERIFY_TOKEN이 없어 인증 없이 송금 요청 주소를 호출합니다.');
  if (demo && env.PAYOUT_API_URL && env.PAYOUT_API_KEY && !local(new URL(env.PAYOUT_API_URL).hostname)) warn('데모 모드인데 실제 지급대행 주소가 설정돼 있습니다. 테스트 계정으로 로그인한 누구나 출금을 승인해 실제 송금을 일으킬 수 있습니다.');
  if (demo && /^live_/.test(String(env.TOSS_SECRET_KEY ?? ''))) warn('데모 모드인데 토스페이먼츠 라이브 키가 설정돼 있습니다. 실제 카드 결제가 일어납니다.');
}
const payout = createPayoutProvider(env, { demo }); // 실제 지급대행 | 모의(데모) | null(운영 모드에서 미설정)
// 쿠폰 공급사(기프티콘 등) API 연동 여부. 연동 전 운영 모드에서는 쿠폰 구매를 막는다 (자체 생성 번호는 실제 매장에서 쓸 수 없음).
const connectors = providerConfig(env, demo);
const couponLive = !!connectors.voucher;
if (env.VOUCHER_ENABLED === 'on' && demo) configWarnings.push('쿠폰 공급사: 데모 모드에서는 공급사 연결(VOUCHER_ENABLED)이 꺼집니다. 운영 모드(DEMO_MODE=off)에서만 동작합니다.');
if (env.ALIMTALK_ENABLED === 'on' && demo) configWarnings.push('알림톡: 데모 모드에서는 알림톡 연결(ALIMTALK_ENABLED)이 꺼집니다. 운영 모드(DEMO_MODE=off)에서만 동작합니다.');
// 카드 충전 PG (토스페이먼츠). 키 설정이 잘못되면 시작하지 않는다 (잘못된 키로 결제를 받는 사고 방지).
const pg = createPg(env);
// 웹하드 업체별 연동 어댑터 (webhard.mjs). adapters/ 폴더에 업체별 파일이 있으면 읽어 등록한다.
const customAdapters = await loadAdapters(env.WEBHARD_ADAPTER_DIR || join(root, 'adapters'));

// ───────── 비밀번호: scrypt ─────────
S.security.hash = text => {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(String(text), salt, 32).toString('hex')}`;
};
S.security.verify = (text, stored) => {
  if (!stored) return false;
  if (stored.startsWith('fnv1a:')) return stored === S.hashPassword(text);
  const [kind, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const actual = scryptSync(String(text), Buffer.from(salt, 'hex'), 32);
  const expected = Buffer.from(hash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};
S.security.tokenHash = text => createHash('sha256').update(String(text)).digest('hex');
S.security.token = () => randomBytes(24).toString('base64url');
const sameText = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());

// ───────── 2단계 인증: TOTP (RFC 6238, 30초 · 6자리 · SHA-1 — Google Authenticator 등과 호환) ─────────
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buffer) {
  let bits = 0, value = 0, out = '';
  for (const byte of buffer) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  return bits > 0 ? out + B32[(value << (5 - bits)) & 31] : out;
}
function unbase32(text) {
  let bits = 0, value = 0;
  const out = [];
  for (const char of String(text).toUpperCase().replace(/[^A-Z2-7]/g, '')) { value = (value << 5) | B32.indexOf(char); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function hotp(secret, counter) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', unbase32(secret)).update(message).digest();
  const offset = digest[19] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}
S.security.totpSecret = () => base32(randomBytes(20));
// 앞뒤 30초 오차를 허용하고, 이미 쓴 코드(같은 시간 칸)는 다시 받지 않는다. 성공하면 시간 칸 번호, 실패하면 null
S.security.totpCheck = (secret, code, lastStep) => {
  if (!/^\d{6}$/.test(String(code))) return null;
  const now = Math.floor(Date.now() / 30000);
  for (const step of [now - 1, now, now + 1]) if (step > (lastStep ?? -1) && sameText(hotp(secret, step), code)) return step;
  return null;
};

// ───────── 저장소 ─────────
mkdirSync(dataDir, { recursive: true });
const dbFile = join(dataDir, 'db.json');
const sessionFile = join(dataDir, 'sessions.json');
const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; } };
const backupDir = join(dataDir, 'backups');
const backupKeep = Math.max(1, Number(env.BACKUP_KEEP_DAYS) || 14);
// 데이터 파일이 있는데 읽을 수 없거나 형식이 다르면 새로 만들지 않고 멈춘다 (덮어써서 회원·원장을 잃지 않도록).
let db = null;
if (existsSync(dbFile)) {
  try { db = JSON.parse(readFileSync(dbFile, 'utf8')); }
  catch (error) { db = { broken: error.message }; }
  if (db?.version !== 2) {
    console.error(`\n[데이터 오류] ${dbFile} 파일을 읽을 수 없거나 형식이 다릅니다${db?.broken ? ` (${db.broken})` : ''}.`);
    console.error(`  기존 데이터를 지키기 위해 서버를 시작하지 않았습니다. ${backupDir} 폴더의 최근 백업으로 db.json을 바꾸거나,`);
    console.error('  정말로 새로 시작하려면 db.json을 다른 이름으로 옮긴 뒤 다시 실행하세요.\n');
    process.exit(1);
  }
} else {
  db = demo ? S.freshState() : S.productionState({ adminEmail: env.ADMIN_EMAIL || 'admin@smilepoint.kr', passwordHash: S.security.hash(initialAdminPassword()) });
  console.log(`새 데이터베이스를 만들었습니다 (${demo ? '데모 데이터' : '운영 초기 데이터'}):`, dbFile);
}
db.session = null;
S.normalize(db, demo);
const revokeAtBoot = new Set();
if (demo) db.demoTainted = true; // 데모 모드로 한 번이라도 연 데이터 (테스트 계정으로 누구나 API 키를 볼 수 있었음)
else {
  // 운영 모드: 기본 비밀번호(테스트 계정)가 남아 있으면 잠그고, 활성 최고 관리자가 없으면 새로 만든다.
  db.settings.mockWebhardBalance = false;
  for (const account of db.accounts) {
    if (account.status === 'active' && account.password && S.security.verify(testPassword, account.password)) {
      account.status = 'suspended';
      account.locked = 'default-password';
      revokeAtBoot.add(account.id);
      console.warn(`[보안] 기본 비밀번호를 쓰는 계정을 잠갔습니다: ${account.email}`);
    }
  }
  // 데모 때 노출됐을 수 있는 제휴사 API 키(웹훅 서명 키)는 모두 새로 발급한다.
  if (db.demoTainted) {
    for (const partner of db.partners) { partner.apiKey = S.newApiKey(); partner.webhookSecret = S.newWebhookSecret(); partner.ip = ''; }
    if (db.partners.length) console.warn(`[보안] 데모 모드로 사용한 데이터라 제휴사 API 키 ${db.partners.length}개를 모두 재발급했습니다. 각 제휴사에 새 키를 전달하세요.`);
    S.log(db, 'system', 'API 키 일괄 재발급', '전체 제휴사', '데모 데이터를 운영 모드로 전환');
    delete db.demoTainted;
  }
  if (!db.accounts.some(account => account.role === 'admin' && account.status === 'active')) {
    const email = env.ADMIN_EMAIL || 'admin@smilepoint.kr';
    const existing = db.accounts.find(account => account.email === email);
    const hash = S.security.hash(initialAdminPassword());
    if (existing) { Object.assign(existing, { role: 'admin', status: 'active', password: hash }); delete existing.locked; delete existing.totp; revokeAtBoot.add(existing.id); }
    else db.accounts.push({ id: 'a' + Date.now().toString(36), role: 'admin', name: '서비스 운영자', email, phone: '', provider: 'email', status: 'active', createdAt: new Date().toISOString(), password: hash, avatar: 0, photo: '' });
  }
}
if (db.settings.payoutMode === 'api' && !payout) {
  db.settings.payoutMode = 'manual';
  console.warn('[지급대행] PAYOUT_API_URL / PAYOUT_API_KEY가 없어 출금 지급 방식을 수동으로 되돌렸습니다.');
}
if (!payout) {
  // 지급대행 연결이 없으면 이체를 보내고 결과를 받을 곳이 없다. 진행 중이던 출금이 '이체 요청 대기'에 영영 남지 않게 관리자가 처리할 수 있는 상태로 바꾼다.
  //  - 아직 보내지 않은 건(queued) → 이체 실패(미송금 확인): 수동 지급 완료 또는 반려
  //  - 보냈지만 결과를 모르는 건(sent) → 지급 결과 확인 중: 지급대행사 관리 화면·통장으로 확인한 결과를 기록
  let moved = 0;
  for (const row of db.transactions) {
    if (row.type !== 'withdrawal' || row.status !== 'processing' || !row.payout) continue;
    if (row.payout.status === 'queued') { Object.assign(row.payout, { status: 'failed', confirmedUnpaid: true, failedAt: new Date().toISOString(), error: '지급대행 연결 해제로 보내지 않음 · 수동 지급 또는 반려' }); moved++; }
    else if (row.payout.status === 'sent' || row.payout.status === 'sending') { row.payout.status = 'checking'; moved++; }
  }
  if (moved) {
    S.notify(db, 'admin', `지급대행 연결이 없어 진행 중이던 출금 ${moved}건을 운영팀 처리로 넘겼습니다. 출금 심사·지급에서 수동 지급·반려 또는 결과 확인을 해 주세요.`, 'app/admin/payouts');
    console.warn(`[지급대행] 연결이 없어 진행 중이던 출금 ${moved}건을 수동 처리로 넘겼습니다.`);
  }
}
function initialAdminPassword() {
  if (env.ADMIN_PASSWORD && env.ADMIN_PASSWORD !== testPassword) return env.ADMIN_PASSWORD;
  const generated = 'Sp' + randomBytes(9).toString('base64url') + '7';
  console.warn(`[보안] 최고 관리자 임시 비밀번호: ${generated}  (로그인 후 바로 변경하세요. .env의 ADMIN_PASSWORD로 지정할 수도 있습니다)`);
  return generated;
}
let sessions = readJson(sessionFile, {});
for (const [key, entry] of Object.entries(sessions)) if (revokeAtBoot.has(entry.accountId)) delete sessions[key];
function writeAtomic(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value));
  // Windows에서 백업이나 다른 읽기 핸들이 잠시 열려 있어도 원자적 교체를 유지한다.
  for (let attempt = 0; ; attempt++) {
    try { renameSync(temp, file); return; }
    catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 5) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (attempt + 1));
    }
  }
}
// 하루 한 번(한국 시간 기준) 저장 직전의 db.json을 backups/db-YYYY-MM-DD.json으로 남기고, 오래된 백업은 정리한다.
let backupDay = '';
function dailyBackup() {
  const today = S.kstDay();
  if (backupDay === today || !existsSync(dbFile)) return;
  try {
    mkdirSync(backupDir, { recursive: true });
    const target = join(backupDir, `db-${today}.json`);
    if (!existsSync(target)) copyFileSync(dbFile, target);
    const files = readdirSync(backupDir).filter(name => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort();
    for (const name of files.slice(0, Math.max(0, files.length - backupKeep))) unlinkSync(join(backupDir, name));
    backupDay = today;
  } catch (error) { console.error('[백업] 실패:', error.message); }
}
const persist = () => { db.session = null; dailyBackup(); writeAtomic(dbFile, db); };
// 외부 백업 (backup-remote.mjs): 하루 한 번 백업을 서버 밖 저장소(S3 호환)에 암호화해 한 부 더 올린다.
// 설정이 일부만 있거나 형식이 틀리면 시작하지 않는다. 실패하면 한 시간 뒤 다시 시도하고, 그날 처음 실패할 때 운영팀에 알린다.
const remoteBackup = createRemoteBackup(env);
let uploading = null;
function uploadBackup({ force = false } = {}) {
  if (!remoteBackup) return Promise.resolve(null);
  if (uploading) return uploading;
  const day = S.kstDay();
  const last = db.backupRemote;
  if (!force && last?.day === day && (last.ok || Date.now() - Date.parse(last.at) < 3600000)) return Promise.resolve(last);
  uploading = (async () => {
    // 정해진 시각 업로드는 그날 백업 파일(그날 첫 저장 직전 상태)을, [지금 백업 올리기]는 현재 데이터를 올린다.
    const daily = join(backupDir, `db-${day}.json`);
    const text = readFileSync(!force && existsSync(daily) ? daily : dbFile, 'utf8');
    const at = new Date().toISOString();
    try {
      const sent = await remoteBackup.upload(day, text);
      db.backupRemote = { day, at, ok: true, key: sent.key, bytes: sent.bytes, lastOk: at };
      console.log(`[외부 백업] ${remoteBackup.name}/${sent.key} (${(sent.bytes / 1024).toFixed(0)}KB${remoteBackup.encrypted ? ', 암호화' : ''})`);
    } catch (error) {
      const first = !(last?.day === day && last.ok === false);
      db.backupRemote = { day, at, ok: false, error: String(error.message).slice(0, 200), lastOk: last?.lastOk ?? null };
      console.error('[외부 백업] 실패:', error.message);
      if (first) S.notify(db, 'admin', `외부 백업을 올리지 못했습니다 (${String(error.message).slice(0, 80)}). 한 시간 뒤 다시 시도합니다. 외부 연동 화면에서 확인해 주세요.`, 'app/admin/integrations');
    }
    persist();
    return db.backupRemote;
  })().finally(() => { uploading = null; });
  return uploading;
}
const persistSessions = () => writeAtomic(sessionFile, sessions);
// 원장 점검: 시작할 때와 하루 한 번(한국 시간 날짜가 바뀌면) 실행해, 문제가 새로 생기면 운영팀에 알린다.
function dailyLedgerCheck() {
  if (db.ledgerCheck?.at && S.kstDay(db.ledgerCheck.at) === S.kstDay()) return;
  try {
    const result = S.runLedgerCheck(db);
    if (result.count) console.warn(`[원장 점검] 확인이 필요한 항목 ${result.count}건 — 최고 관리자 > 외부 연동 > 원장 점검`);
  } catch (error) { console.error('[원장 점검] 실행 오류:', error.message); }
}
dailyLedgerCheck();
// 쿠폰 만료 임박 알림 (7일 전·하루 전): 시작할 때와 1시간마다 확인한다.
const couponReminders = () => { try { return S.couponExpiryReminders(db); } catch (error) { console.error('[쿠폰] 만료 알림 오류:', error.message); return 0; } };
couponReminders();
setInterval(() => { const before = db.ledgerCheck?.at; dailyLedgerCheck(); const reminded = couponReminders(); if (db.ledgerCheck?.at !== before || reminded) persist(); uploadBackup().catch(() => {}); }, 3600000).unref();
persist();
if (revokeAtBoot.size) persistSessions();

// ───────── 세션 ─────────
const tokenKey = token => createHash('sha256').update(token).digest('hex');
function cookies(request) {
  const out = {};
  for (const part of String(request.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    try { out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim()); } catch { /* 깨진 쿠키는 무시 */ }
  }
  return out;
}
function viewerOf(request) {
  const token = cookies(request).sp_sid;
  const entry = token && sessions[tokenKey(token)];
  if (!entry || entry.expires < Date.now()) return null;
  const account = S.account(db, entry.accountId);
  return account?.status === 'active' ? account : null;
}
function cookie(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${secureCookie ? '; Secure' : ''}${maxAge !== undefined ? `; Max-Age=${maxAge}` : ''}`;
}
function startSession(accountId, remember = true) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  for (const [key, entry] of Object.entries(sessions)) if (entry.expires < now) delete sessions[key];
  const staff = ['admin', 'partner'].includes(S.account(db, accountId)?.role);
  const ttl = staff ? staffSessionHours * 3600000 : sessionDays * 86400000;
  sessions[tokenKey(token)] = { accountId, created: now, expires: now + ttl };
  persistSessions();
  return cookie('sp_sid', token, remember ? Math.floor(ttl / 1000) : undefined);
}
function revokeSessions(accountId, exceptToken = '') {
  const keep = exceptToken ? tokenKey(exceptToken) : '';
  let count = 0;
  for (const [key, entry] of Object.entries(sessions)) if (entry.accountId === accountId && key !== keep) { delete sessions[key]; count++; }
  if (count) persistSessions();
  return count;
}
// 이 계정으로 로그인해 있는 기기 수 (만료된 세션 제외)
const sessionCount = accountId => { const now = Date.now(); return Object.values(sessions).filter(entry => entry.accountId === accountId && entry.expires > now).length; };
function endSession(request) {
  const token = cookies(request).sp_sid;
  if (token) { delete sessions[tokenKey(token)]; persistSessions(); }
  return cookie('sp_sid', '', 0);
}

// ───────── 시도 제한 ─────────
const attempts = new Map();
function limited(key, max = 5, windowMs = 10 * 60000) {
  const entry = attempts.get(key);
  return !!entry && entry.count >= max && Date.now() - entry.first < windowMs;
}
function failed(key, windowMs = 10 * 60000) {
  const entry = attempts.get(key);
  if (!entry || Date.now() - entry.first > windowMs) attempts.set(key, { count: 1, first: Date.now() });
  else entry.count++;
}
setInterval(() => { const now = Date.now(); for (const [key, entry] of attempts) if (now - entry.first > 3600000) attempts.delete(key); }, 600000).unref();
// 같은 요청이 연달아 들어오면(더블클릭·중복 제출) 한 번만 처리한다.
const recent = new Map();
const duplicateGuarded = new Set(['callLink', 'callExchange', 'cancelMyTransfer', 'resolveCallAttempt', 'exchange', 'withdraw', 'order', 'gift', 'attend', 'setBank', 'linkPartner', 'openTicket', 'adjust', 'review', 'bulkReview', 'reverseExchange', 'createPartner', 'createProduct', 'createStaff', 'createEvent', 'addAnnouncement', 'replyTicket', 'regenerateKey', 'resetPassword', 'cancelCoupon', 'requestConfirm', 'requestConfirmAll', 'simulateTransfer', 'charge', 'partnerTransfer', 'cancelTransfer', 'approveConfirm', 'rejectConfirm', 'cancelCharge', 'approveConfirms', 'resendConfirm', 'issueStatement', 'markStatementPaid', 'cancelStatement', 'ackStatement', 'disputeStatement', 'addMemo', 'deleteMemo', 'resolvePayout', 'closeCharge']);
setInterval(() => { const now = Date.now(); for (const [key, at] of recent) if (now - at > 10000) recent.delete(key); }, 30000).unref();

// ───────── 응답 도우미 ─────────
const securityHeaders = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  // PG 결제창(토스페이먼츠)을 쓸 때만 결제창 스크립트·화면 주소를 허용한다.
  'Content-Security-Policy': `default-src 'self'; img-src 'self' data: blob:${pg ? ' ' + pg.csp.img : ''}; style-src 'self' 'unsafe-inline'; script-src 'self'${pg ? ' ' + pg.csp.script : ''}; connect-src 'self'${pg ? ' ' + pg.csp.connect : ''};${pg ? ` frame-src ${pg.csp.frame};` : ''} frame-ancestors 'none'; base-uri 'self'; form-action 'self'${pg ? ' ' + pg.csp.form : ''}; object-src 'none'`,
  ...(secureCookie ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
};
function json(response, status, body, headers = {}) {
  const text = JSON.stringify(body);
  // 본문이 너무 커서 읽기를 멈춘 요청은 답을 보낸 뒤 연결을 끊는다 (남은 본문을 계속 받지 않는다).
  const cut = !!response.req?.overflow;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders, ...(cut ? { Connection: 'close' } : {}), ...headers });
  response.end(text);
}
// 본문 크기 제한을 넘으면 더 읽지 않는다. 연결을 바로 끊으면 보낸 쪽이 413 응답을 받지 못하므로, 읽기만 멈추고 응답 뒤에 끊는다.
function overflow(request, reject) {
  request.overflow = true;
  request.removeAllListeners('data');
  request.pause();
  reject(new S.AppError('요청이 너무 큽니다.', 413));
}
function readBody(request, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    request.on('data', chunk => { size += chunk.length; if (size > limit) overflow(request, reject); else chunks.push(chunk); });
    request.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        resolve(sanitizeInput(value));
      } catch { reject(new S.AppError('잘못된 요청 형식입니다.', 400)); }
    });
    request.on('error', reject);
  });
}
// 리버스 프록시 뒤에서는 X-Forwarded-For의 오른쪽(우리 프록시가 붙인 값)부터 센다. 왼쪽 값은 접속자가 마음대로 넣을 수 있다.
const ip = request => {
  if (proxyHops) {
    const chain = String(request.headers['x-forwarded-for'] ?? '').split(',').map(item => item.trim()).filter(Boolean);
    if (chain.length >= proxyHops) return chain[chain.length - proxyHops];
  }
  return request.socket.remoteAddress;
};

// ───────── OAuth ─────────
const oauth = {
  kakao: env.KAKAO_CLIENT_ID && {
    authorize: 'https://kauth.kakao.com/oauth/authorize', token: 'https://kauth.kakao.com/oauth/token', id: env.KAKAO_CLIENT_ID, secret: env.KAKAO_CLIENT_SECRET, scope: 'profile_nickname account_email',
    profile: async token => { const r = await (await fetch('https://kapi.kakao.com/v2/user/me', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) })).json(); const a = r.kakao_account ?? {}; return { id: r.id, name: a.profile?.nickname, email: a.email, emailVerified: !!(a.is_email_valid && a.is_email_verified) }; },
  },
  naver: env.NAVER_CLIENT_ID && env.NAVER_CLIENT_SECRET && {
    authorize: 'https://nid.naver.com/oauth2.0/authorize', token: 'https://nid.naver.com/oauth2.0/token', id: env.NAVER_CLIENT_ID, secret: env.NAVER_CLIENT_SECRET, scope: '',
    profile: async token => { const r = (await (await fetch('https://openapi.naver.com/v1/nid/me', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) })).json()).response ?? {}; return { id: r.id, name: r.name ?? r.nickname, email: r.email, emailVerified: /@naver\.com$/i.test(r.email ?? '') }; },
  },
  google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET, scope: 'openid email profile',
    profile: async token => { const r = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) })).json(); return { id: r.sub, name: r.name, email: r.email, emailVerified: r.email_verified === true }; },
  },
};
// 키를 일부만 넣으면 해당 소셜 로그인은 꺼진 채 시작한다 → 서버 로그로 알린다.
for (const [name, id, secret] of [['네이버', 'NAVER_CLIENT_ID', 'NAVER_CLIENT_SECRET'], ['Google', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']])
  if (!!env[id] !== !!env[secret]) console.warn(`[소셜 로그인] ${name}: ${env[id] ? secret : id}가 비어 있어 ${name} 로그인을 끈 채 시작합니다. .env의 ${id}와 ${secret}를 모두 넣어 주세요.`);
// Apple 로그인: 결과를 POST(form_post)로 돌려주고, client_secret은 .p8 키로 서명한 JWT(ES256)를 쓴다.
// .env: APPLE_CLIENT_ID(서비스 ID) · APPLE_TEAM_ID · APPLE_KEY_ID · APPLE_PRIVATE_KEY(.p8 내용, 줄바꿈은 \n)
const appleKey = (() => {
  if (!env.APPLE_CLIENT_ID) return null;
  if (!env.APPLE_TEAM_ID || !env.APPLE_KEY_ID || !env.APPLE_PRIVATE_KEY) throw new Error('APPLE_CLIENT_ID를 쓰려면 APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY가 모두 필요합니다.');
  return createPrivateKey(String(env.APPLE_PRIVATE_KEY).replace(/\\n/g, '\n'));
})();
function appleSecret() {
  const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'ES256', kid: env.APPLE_KEY_ID })}.${b64({ iss: env.APPLE_TEAM_ID, iat: now, exp: now + 300, aud: 'https://appleid.apple.com', sub: env.APPLE_CLIENT_ID })}`;
  return `${unsigned}.${cryptoSign('sha256', Buffer.from(unsigned), { key: appleKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
// id_token은 Apple 토큰 주소에서 TLS로 직접 받은 것이라 서명 대신 발급자·대상·만료를 확인한다 (OpenID Connect 3.1.3.7).
function appleProfile(idToken, userField) {
  const payload = JSON.parse(Buffer.from(String(idToken ?? '').split('.')[1] ?? '', 'base64url').toString('utf8') || '{}');
  if (payload.iss !== 'https://appleid.apple.com' || payload.aud !== env.APPLE_CLIENT_ID || !(payload.exp * 1000 > Date.now()) || !payload.sub) throw new Error('Apple id_token 확인 실패');
  let name = '';
  try { const n = JSON.parse(userField || '{}').name ?? {}; name = `${n.lastName ?? ''}${n.firstName ?? ''}`.trim(); } catch {}
  return { id: payload.sub, name, email: payload.email, emailVerified: payload.email_verified === true || payload.email_verified === 'true' };
}
oauth.apple = appleKey && {
  authorize: 'https://appleid.apple.com/auth/authorize', token: 'https://appleid.apple.com/auth/token', id: env.APPLE_CLIENT_ID, scope: 'name email', formPost: true,
  secretFn: appleSecret, fromToken: (token, body) => appleProfile(token.id_token, body.get('user')),
};
// 처음 소셜 로그인한 회원은 약관 동의 화면(#social/토큰)을 거친 뒤 가입한다. 소셜 프로필은 10분 동안만 서버 메모리에 둔다.
const pendingSocial = new Map();
const takeSocial = token => {
  const entry = pendingSocial.get(token);
  pendingSocial.delete(token);
  return entry && entry.expires > Date.now() ? entry : null;
};
setInterval(() => { const now = Date.now(); for (const [key, entry] of pendingSocial) if (entry.expires < now) pendingSocial.delete(key); }, 60000).unref();

async function handleOAuth(request, response, url) {
  const [, , provider, step] = url.pathname.split('/');
  const config = Object.hasOwn(oauth, provider) && oauth[provider];
  const redirect = (location, headers = {}) => { response.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...securityHeaders, ...headers }); response.end(); };
  if (!config) return redirect('/#login/social-unavailable');
  const callback = `${publicUrl}/auth/${provider}/callback`;
  // Apple은 결과를 다른 사이트에서 POST로 보내므로 SameSite=None 쿠키여야 state 쿠키가 함께 온다 (https 필수).
  const stateCookie = (value, age) => config.formPost ? cookie('sp_oauth', value, age).replace('SameSite=Lax', 'SameSite=None') + (secureCookie ? '' : '; Secure') : cookie('sp_oauth', value, age);
  if (!step) {
    const stateToken = randomBytes(16).toString('hex');
    const query = new URLSearchParams({ response_type: 'code', client_id: config.id, redirect_uri: callback, state: stateToken, ...(config.scope ? { scope: config.scope } : {}), ...(config.formPost ? { response_mode: 'form_post' } : {}) });
    return redirect(`${config.authorize}?${query}`, { 'Set-Cookie': stateCookie(stateToken, 600) });
  }
  const clear = stateCookie('', 0);
  try {
    // form_post(Apple)는 본문, 나머지는 주소의 값으로 결과를 받는다.
    const params = config.formPost && request.method === 'POST' ? new URLSearchParams(await readRaw(request, 16 * 1024)) : url.searchParams;
    if (params.get('error')) throw Object.assign(new Error('사용자 취소'), { quiet: true, code: 'social-canceled' });
    const expected = cookies(request).sp_oauth;
    if (!params.get('state') || !expected || !sameText(params.get('state'), expected)) throw new Error('state 불일치');
    const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: config.id, client_secret: config.secretFn ? config.secretFn() : config.secret ?? '', redirect_uri: callback, code: params.get('code') ?? '', state: params.get('state') });
    const token = await (await fetch(config.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(8000) })).json();
    if (!token.access_token && !token.id_token) throw new Error('토큰 발급 실패');
    const profile = config.fromToken ? config.fromToken(token, params) : await config.profile(token.access_token);
    if (!profile.id) throw new Error('프로필 조회 실패');
    let account;
    try { account = S.socialLogin(db, provider, profile); }
    catch (error) {
      if (error.need !== 'terms') throw error;
      const key = randomBytes(24).toString('base64url');
      pendingSocial.set(key, { provider, profile, expires: Date.now() + 10 * 60000 });
      return redirect(`/#social/${key}`, { 'Set-Cookie': clear });
    }
    // 이메일 소유가 확인되지 않았던 계정을 소셜 로그인으로 넘겨받은 경우: 그 계정에 남아 있던 로그인을 모두 끊는다.
    if (db.session?.revokeOthers) revokeSessions(account.id);
    S.noteLogin(db, account.id, { ip: ip(request), ua: request.headers['user-agent'] ?? '' });
    persist();
    redirect(`/#app/${account.role}/overview`, { 'Set-Cookie': [startSession(account.id), clear] });
  } catch (error) {
    if (!error.quiet) console.error(`[oauth:${provider}]`, error.message);
    // 안내 문구가 있는 코드만 쓴다 (통신 오류의 ECONNRESET 같은 코드가 그대로 주소에 붙으면 로그인 화면에 아무 안내도 나오지 않는다).
    const notice = ['social-canceled', 'social-email-exists'].includes(error.code) ? error.code : error instanceof S.AppError ? 'social-blocked' : 'social-failed';
    redirect(`/#login/${notice}`, { 'Set-Cookie': clear });
  }
}

// ───────── 제휴사 서버용 API (/api/v1) ─────────
const seenSignatures = new Map(); // 재전송 방지: 최근 10분 동안 받은 요청 서명
setInterval(() => { const cut = Date.now() - 600000; for (const [key, at] of seenSignatures) if (at < cut) seenSignatures.delete(key); }, 60000).unref();
// 업체 규격 통지: 자기 규격으로만 보낼 수 있는 웹하드는 POST /api/v1/inbound/{제휴사 ID} 로 보내고, 그 업체의 어댑터(webhard.mjs)가 표준 동작으로 바꾼다.
// 인증: X-Api-Key가 그 제휴사의 키와 같거나, 어댑터가 서명을 직접 확인한다고 선언한 경우(verifiesInbound)에만 받는다.
async function handlePartnerInbound(request, response, url, partnerId) {
  const started = Date.now();
  const partner = db.partners.find(item => item.id === partnerId);
  const adapter = partner && adapterFor(partner);
  if (!partner || typeof adapter.inbound !== 'function' || request.method !== 'POST') return json(response, 404, { error: 'not_found' });
  const finish = (status, body) => {
    S.apiLog(db, { partner: partner.id, method: 'POST', path: `${url.pathname} (${adapter.id})`, status, ms: Date.now() - started, source: 'partner-api', ip: ip(request) });
    persist();
    if (db.webhooks?.some(item => item.status === 'queued')) setImmediate(deliverWebhooks);
    if (db.mailQueue?.length) setImmediate(deliverMails);
    json(response, status, body);
  };
  if (limited('api:' + ip(request), 30)) return json(response, 429, { error: 'too_many_requests' });
  const key = String(request.headers['x-api-key'] ?? '');
  if (key ? !sameText(partner.apiKey, key) : adapter.verifiesInbound !== true) {
    failed('api:' + ip(request));
    if (limited('api:' + ip(request), 30)) return json(response, 429, { error: 'too_many_requests' });
    return json(response, 401, { error: 'invalid_api_key', message: 'X-Api-Key가 올바르지 않습니다.' });
  }
  const enforceIp = env.ENFORCE_PARTNER_IP === 'on' || (!demo && env.ENFORCE_PARTNER_IP !== 'off');
  if (enforceIp && !S.ipAllowed(partner, ip(request))) return finish(403, { error: 'ip_not_allowed', message: '등록되지 않은 IP에서 호출했습니다.' });
  let raw = '';
  try { raw = await readRaw(request, 64 * 1024); } catch (error) { return finish(error.status === 413 ? 413 : 400, { error: error.status === 413 ? 'payload_too_large' : 'invalid_request' }); }
  let body = null;
  try { body = raw ? sanitizeInput(JSON.parse(raw)) : null; } catch { /* JSON이 아닌 규격(폼 등)은 어댑터가 raw로 해석한다 */ }
  let parsed;
  try {
    parsed = await adapter.inbound({ partner: { id: partner.id, name: partner.name }, secret: partner.webhookSecret, headers: request.headers, raw, body, query: url.searchParams });
    checkCommands(parsed?.commands ?? []);
  } catch (error) {
    const status = error.status >= 400 && error.status < 500 ? error.status : 500;
    if (status === 500) console.error(`[웹하드 어댑터 ${adapter.id}] 통지 해석 오류:`, error.message);
    if (status === 401) failed('api:' + ip(request)); // 서명이 틀린 통지를 계속 보내면 잠시 막는다
    return finish(status, { error: status === 401 ? 'invalid_signature' : status === 500 ? 'adapter_error' : 'invalid_request', message: status === 500 ? '통지를 해석하지 못했습니다.' : error.message });
  }
  // 해석한 동작은 한꺼번에 반영한다: 하나라도 실패하면 이 통지의 변경을 모두 되돌린다 (백업부터 복구까지 await 없음).
  const actor = S.apiActor(partner.id);
  const backup = JSON.stringify(db);
  try {
    const results = (parsed?.commands ?? []).map(command => {
      if (command.type === 'transfer') { const r = S.transferIn(db, partner.id, command); return { type: 'transfer', transferId: r.transfer.transferId, duplicate: r.duplicate, status: r.transfer.status }; }
      if (command.type === 'cancel') { const r = S.cancelTransfer(db, actor, String(command.transferId ?? ''), command.reason ?? '', partner.id); return { type: 'cancel', transferId: r.transferId, status: r.status }; }
      const item = command.type === 'approve' ? S.approveConfirm(db, actor, String(command.confirmationId ?? '')) : S.rejectConfirm(db, actor, String(command.confirmationId ?? ''), command.reason ?? '');
      return { type: command.type, confirmationId: item.id, status: item.status, review: item.status === 'pending' && item.partnerApproved ? 'admin_review' : null };
    });
    return finish(parsed?.status ?? 200, parsed?.response ?? { ok: true, results });
  } catch (error) {
    if (!error.keep) db = JSON.parse(backup);
    const status = error.status ?? 500;
    if (status >= 500) console.error(error);
    const failure = { error: error.code ?? 'request_failed', message: status >= 500 ? '서버 오류가 발생했습니다.' : error.message };
    // 업체 규격의 오류 응답 모양이 따로 있으면 어댑터가 바꾼다 (없으면 표준 오류 JSON).
    let shaped = null;
    try { shaped = adapter.inboundError?.({ status, ...failure }) ?? null; } catch (shapeError) { console.error(`[웹하드 어댑터 ${adapter.id}] 오류 응답 생성 실패:`, shapeError.message); }
    return finish(shaped?.status ?? status, shaped?.response ?? failure);
  }
}
async function handlePartnerApi(request, response, url) {
  const inbound = /^\/api\/v1\/inbound\/([\w-]{1,40})$/.exec(url.pathname);
  if (inbound) return handlePartnerInbound(request, response, url, inbound[1]);
  const started = Date.now();
  const key = String(request.headers['x-api-key'] ?? '');
  const partner = key ? db.partners.find(item => item.apiKey && sameText(item.apiKey, key)) : null;
  const finish = (status, body) => {
    if (partner) { S.apiLog(db, { partner: partner.id, method: request.method, path: url.pathname, status, ms: Date.now() - started, source: 'partner-api', ip: ip(request) }); persist(); }
    if (db.webhooks?.some(item => item.status === 'queued')) setImmediate(deliverWebhooks);
    if (db.mailQueue?.length) setImmediate(deliverMails);
    json(response, status, body);
  };
  if (!partner) {
    failed('api:' + ip(request));
    if (limited('api:' + ip(request), 30)) return json(response, 429, { error: 'too_many_requests', message: '잘못된 키로 너무 많이 요청했습니다. 10분 뒤 다시 시도하세요.' });
    return json(response, 401, { error: 'invalid_api_key', message: 'X-Api-Key가 올바르지 않습니다.' });
  }
  // 허용 IP를 등록한 제휴사는 운영 모드에서 기본으로 IP를 확인한다 (ENFORCE_PARTNER_IP=off로 끌 수 있음, 데모는 =on일 때만)
  const enforceIp = env.ENFORCE_PARTNER_IP === 'on' || (!demo && env.ENFORCE_PARTNER_IP !== 'off');
  if (enforceIp && !S.ipAllowed(partner, ip(request))) return finish(403, { error: 'ip_not_allowed', message: '등록되지 않은 IP에서 호출했습니다. 최고 관리자에게 허용 IP 등록을 요청하세요.' });
  // 처리 주체: API 키로 인증된 제휴사 서버. 웹하드 담당자 계정이 없어도(대시보드를 쓰지 않는 업체) API만으로 승인·거절·취소·회수할 수 있다.
  const actor = S.apiActor(partner.id);
  const parts = url.pathname.split('/').filter(Boolean); // api v1 ...
  const page = () => ({ limit: Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100)), offset: Math.max(0, Number(url.searchParams.get('offset')) || 0) });
  const view = row => ({ id: row.id, status: row.status, member: row.member ?? S.account(db, row.userId)?.links?.[partner.id]?.loginId ?? null, amount: row.source, points: row.points, rate: row.rate, requestedAt: row.date, processedAt: row.updated ?? null, reason: row.reason ?? null,
    review: row.partnerApproved && row.status === 'pending' ? { status: 'admin_review', reason: row.review } : null, reversed: row.reversed ? { at: row.reversed.at, reason: row.reversed.reason } : null });
  // 본문을 먼저 다 읽은 뒤 백업한다. (본문을 기다리는 동안 다른 요청이 저장한 변경이 오류 복구 때 함께 지워지지 않도록,
  // 백업부터 복구까지는 await 없이 한 번에 처리한다.)
  let body = {}, raw = '';
  if (request.method === 'POST') {
    try {
      raw = await readRaw(request, 16 * 1024);
      if (raw) { body = JSON.parse(raw); if (!body || typeof body !== 'object' || Array.isArray(body)) throw new S.AppError('잘못된 요청 형식입니다.', 400); body = sanitizeInput(body); }
    } catch (error) { return finish(error.status === 413 ? 413 : 400, { error: error.status === 413 ? 'payload_too_large' : 'invalid_json', message: error.status === 413 ? error.message : '잘못된 요청 형식입니다.' }); }
  }
  // 요청 서명: 서명 필수로 설정한 제휴사는 X-SmilePoint-Timestamp(유닉스 초)와
  // X-SmilePoint-Signature: sha256=HMAC(웹훅 서명 키, "timestamp.METHOD.경로?쿼리.본문")을 보내야 한다. 5분 안의 요청만, 같은 서명은 한 번만 받는다.
  const signature = String(request.headers['x-smilepoint-signature'] ?? '');
  if (partner.signedRequests || signature) {
    const timestamp = String(request.headers['x-smilepoint-timestamp'] ?? '');
    const expected = 'sha256=' + createHmac('sha256', partner.webhookSecret).update(`${timestamp}.${request.method}.${url.pathname}${url.search}.${raw}`).digest('hex');
    if (!/^\d{9,11}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return finish(401, { error: 'invalid_timestamp', message: 'X-SmilePoint-Timestamp가 없거나 5분 넘게 차이 납니다.' });
    if (!signature || !sameText(signature, expected)) return finish(401, { error: 'invalid_signature', message: '요청 서명이 올바르지 않습니다.' });
    if (seenSignatures.has(signature)) return finish(409, { error: 'replayed_request', message: '이미 처리한 요청 서명입니다. 재시도할 때는 X-SmilePoint-Timestamp를 새로 만들어 다시 서명해 주세요.' });
    seenSignatures.set(signature, Date.now());
  }
  const backup = JSON.stringify(db);
  try {
    if (request.method === 'GET' && parts[2] === 'exchanges' && parts.length === 3) {
      const status = url.searchParams.get('status');
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      const rows = db.transactions.filter(row => row.type === 'exchange' && row.partner === partner.id && (!status || row.status === status));
      return finish(200, { data: rows.slice(offset, offset + limit).map(view), total: rows.length, next: offset + limit < rows.length ? offset + limit : null });
    }
    if (request.method === 'POST' && parts[2] === 'exchanges' && ['approve', 'reject', 'reverse'].includes(parts[4]) && parts.length === 5) {
      const row = db.transactions.find(item => item.id === parts[3] && item.type === 'exchange' && item.partner === partner.id);
      if (!row) return finish(404, { error: 'not_found' });
      if (parts[4] === 'reverse') S.reverseExchange(db, actor, row.id, body.reason ?? '');
      else S.update(db, actor, row.id, parts[4] === 'approve' ? 'complete' : 'rejected', body.reason ?? '');
      return finish(200, { data: view(row) });
    }
    if (request.method === 'GET' && parts[2] === 'link-requests' && parts.length === 3) return finish(200, { data: S.linkRequests(db, partner.id) });
    // ── 포인트 전환 (웹하드 → 스마일 포인트): 수수료를 뺀 포인트를 보내면 회원에게 미확정으로 적립된다
    if (parts[2] === 'transfers') {
      if (request.method === 'POST' && parts.length === 3) {
        const result = S.transferIn(db, partner.id, body);
        return finish(result.duplicate ? 200 : 201, { data: result.transfer, duplicate: result.duplicate });
      }
      if (request.method === 'GET' && parts.length === 3) {
        const status = url.searchParams.get('status');
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
        const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
        const list = S.transferViews(db, partner.id).filter(item => !status || item.status === status);
        return finish(200, { data: list.slice(offset, offset + limit), total: list.length, next: offset + limit < list.length ? offset + limit : null });
      }
      if (request.method === 'GET' && parts.length === 4) {
        const item = S.transferView(db, partner.id, decodeURIComponent(parts[3]));
        return item ? finish(200, { data: item }) : finish(404, { error: 'not_found' });
      }
      if (request.method === 'POST' && parts.length === 5 && parts[4] === 'cancel') {
        return finish(200, { data: S.cancelTransfer(db, actor, decodeURIComponent(parts[3]), body.reason ?? '', partner.id) });
      }
    }
    // ── 정산서: 발행된 정산서 목록 (웹훅 settlement.issued 로도 전달)
    if (request.method === 'GET' && parts[2] === 'statements' && parts.length === 3) {
      const list = (db.statements ?? []).filter(item => item.partner === partner.id && item.status !== 'canceled')
        .map(item => ({ id: item.id, from: item.from, to: item.to, count: item.count, amount: item.points, gross: item.gross ?? item.points, deduct: item.deduct ?? 0, adjustments: item.adjustments ?? [], source: item.source, status: item.status, due: item.due, issuedAt: item.issuedAt, paidAt: item.paidAt ?? null, paidAmount: item.paidAmount ?? null }));
      return finish(200, { data: list });
    }
    // 정산서 확인·이의 제기 (대시보드를 쓰지 않는 웹하드도 API로 처리할 수 있게)
    if (request.method === 'POST' && parts[2] === 'statements' && parts.length === 5 && ['confirm', 'dispute'].includes(parts[4])) {
      const item = parts[4] === 'confirm' ? S.ackStatement(db, actor, parts[3]) : S.disputeStatement(db, actor, parts[3], body.message ?? body.reason ?? '');
      return finish(200, { data: { id: item.id, status: item.status, confirmedAt: item.ack?.at ?? null, dispute: item.dispute ? { at: item.dispute.at, message: item.dispute.message } : null } });
    }
    // ── 포인트 확정 요청: 회원이 확정하면 웹훅 points.confirm_requested 로 알리고, 웹하드가 승인·거절 API를 호출한다
    if (parts[2] === 'confirmations') {
      const confirmView = item => ({ id: item.id, status: item.status, member: item.member, points: item.points, source: item.source, transfers: item.transfers, requestedAt: item.date, processedAt: item.updated ?? null, reason: item.reason ?? null,
        review: item.status === 'pending' && item.partnerApproved ? { status: 'admin_review', reason: item.review } : null });
      if (request.method === 'GET' && parts.length === 3) {
        // 다른 목록과 같이 limit(최대 200)·offset으로 나눠 받는다. 대기 건이 200건을 넘어도 next로 끝까지 읽을 수 있다.
        const status = url.searchParams.get('status');
        const { limit, offset } = page();
        const list = (db.confirmations ?? []).filter(item => item.partner === partner.id && (!status || item.status === status));
        return finish(200, { data: list.slice(offset, offset + limit).map(confirmView), total: list.length, next: offset + limit < list.length ? offset + limit : null });
      }
      if (request.method === 'POST' && parts.length === 5 && ['approve', 'reject'].includes(parts[4])) {
        const item = parts[4] === 'approve' ? S.approveConfirm(db, actor, parts[3]) : S.rejectConfirm(db, actor, parts[3], body.reason ?? '');
        return finish(200, { data: confirmView(item) });
      }
    }
    if (request.method === 'POST' && parts[2] === 'settlements' && parts[3] && parts.length === 4) {
      const result = S.confirmSettlement(db, partner.id, parts[3], body, 'partner-api');
      return finish(200, { date: parts[3], status: result.status, ours: result.ours, theirs: result.theirs, diff: result.diff });
    }
    if (request.method === 'GET' && parts[2] === 'settlements' && parts.length === 3) {
      const date = url.searchParams.get('date') ?? S.kstDay();
      if (!S.realDay(date)) return finish(400, { error: 'invalid_date' });
      const rows = db.transactions.filter(row => row.type === 'exchange' && row.partner === partner.id && row.status === 'complete' && !row.reversed && S.kstDay(row.updated ?? row.date) === date);
      return finish(200, { date, count: rows.length, amount: rows.reduce((s, r) => s + r.source, 0), points: rows.reduce((s, r) => s + r.points, 0), reconciliation: S.settlementStatus(db, partner.id, date).status, data: rows.map(view) });
    }
    return finish(404, { error: 'not_found' });
  } catch (error) {
    if (!error.keep) db = JSON.parse(backup);
    const status = error.status ?? 500;
    if (status >= 500) console.error(error);
    return finish(status, { error: error.code ?? 'request_failed', message: status >= 500 ? '서버 오류가 발생했습니다.' : error.message });
  }
}

// ───────── 외부 전송 (웹훅) ─────────
// 접속 직전에 DNS 결과를 다시 검사해 내부망으로 가는 요청을 막는다 (DNS 재바인딩 방지: 검사한 주소로 바로 접속).
function guardedLookup(hostname, options, callback) {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options.family || 4 }];
    if (!list.length || list.some(item => S.isPrivateIp(item.address))) return callback(Object.assign(new Error('blocked private address'), { code: 'BLOCKED_PRIVATE_ADDRESS' }));
    if (options.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  });
}
// 바깥으로 보내는 요청 공통 함수. 기본은 https POST(JSON). 호출 방식 웹하드는 GET, 그리고 http 주소만 받는 곳에 한해 http도 쓴다(allowHttp).
function sendOut(target, body, headers, { method = 'POST', timeout = 5000, allowHttp = false } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(target);
    const plain = url.protocol === 'http:';
    if (url.protocol !== 'https:' && !(plain && allowHttp)) return reject(Object.assign(new Error('https only'), { code: 'HTTPS_ONLY' }));
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    if (S.isPrivateHost(hostname) || (isIP(hostname) && S.isPrivateIp(hostname))) return reject(Object.assign(new Error('blocked'), { code: 'BLOCKED_PRIVATE_ADDRESS' }));
    const get = method === 'GET';
    const req = (plain ? httpRequest : httpsRequest)(url, { method, lookup: guardedLookup, timeout, headers: { ...(get ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }), 'User-Agent': 'SmilePoint-Webhook/1', ...headers } }, res => {
      // 응답 본문은 앞 8KB만 읽는다 (사용 요청에 대한 즉시 승인·거절 응답 해석용).
      let size = 0; const chunks = [];
      res.on('data', chunk => { if (size < 8192) { chunks.push(chunk); size += chunk.length; } });
      res.on('end', () => resolve({ code: res.statusCode, text: Buffer.concat(chunks).toString('utf8').slice(0, 8192) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })));
    req.on('error', reject);
    req.end(get ? undefined : body);
  });
}
const postJson = (target, body, headers, timeout = 5000) => sendOut(target, body, headers, { timeout });

// 웹훅 응답(또는 업체 규격 통지)으로 받은 승인·거절을 반영한다. 실패해도 웹훅 전송 결과에는 영향을 주지 않고 연동 기록에 남긴다.
function applyDecision(partner, hook, decision) {
  const id = String(hook.data?.[DECIDABLE[hook.event]] ?? '');
  const actor = S.apiActor(partner.id);
  const backup = JSON.stringify(db);
  try {
    if (hook.event === 'points.confirm_requested') decision.type === 'approve' ? S.approveConfirm(db, actor, id) : S.rejectConfirm(db, actor, id, decision.reason ?? '');
    else S.update(db, actor, id, decision.type === 'approve' ? 'complete' : 'rejected', decision.reason || (decision.type === 'reject' ? '웹하드에서 승인이 거절되었습니다.' : ''));
    const current = (db.webhooks ?? []).find(item => item.id === hook.id);
    if (current) current.decision = decision.type;
    S.apiLog(db, { partner: partner.id, method: 'REPLY', path: `${hook.event} → ${decision.type} (${id})`, status: 200, ms: 0, source: 'webhook' });
  } catch (error) {
    db = JSON.parse(backup);
    // 이미 처리된 요청(승인 API를 먼저 호출했거나 재전송에 다시 답한 경우)은 정상이다. 그 밖의 오류만 기록한다.
    if (error.status !== 409) { console.error('[웹훅] 즉시 응답 반영 실패:', hook.event, id, error.message); S.apiLog(db, { partner: partner.id, method: 'REPLY', path: `${hook.event} → ${decision.type} (${id})`, status: error.status ?? 500, ms: 0, source: 'webhook' }); }
  }
}
// ───────── 호출 방식 웹하드 (포인트리 호환 규격 등) ─────────
// 포인트 조회·교환신청은 회원이 기다리는 요청 안에서 바로 호출하고 결과를 돌려준다 (상태 통지는 위 웹훅 대기열로 보낸다).
// 비밀번호는 이 함수의 인자로만 다루고 저장·기록하지 않는다. 호출 기록에는 주소의 경로만 남긴다 (쿼리 문자열 제외).
const CALL_TIMEOUT = Math.min(30000, Math.max(3000, Number(env.WEBHARD_CALL_TIMEOUT_MS) || 10000));
// 응답을 받지 못한 교환신청은 이 시간 뒤에 웹하드로 취소를 보낸다 (늦게 도착한 교환신청과 엇갈리지 않게 기다린다).
const CALL_CANCEL_DELAY = /^\d+$/.test(String(env.WEBHARD_CALL_CANCEL_DELAY_MS ?? '')) ? Math.min(600000, Number(env.WEBHARD_CALL_CANCEL_DELAY_MS)) : 60000;
// 접속 자체가 이뤄지지 않은 오류: 웹하드가 요청을 받지 못한 것이 확실한 경우
const UNREACHED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'BLOCKED_PRIVATE_ADDRESS', 'HTTPS_ONLY', 'NO_CALL_URL', 'ERR_INVALID_URL']);
const callLive = partnerId => { const partner = db.partners.find(item => item.id === String(partnerId ?? '')); return !!(partner?.flow === 'call' && partner.callUrl && callable(adapterFor(partner))); };
async function callWebhard(partner, kind, args) {
  const adapter = adapterFor(partner);
  const started = Date.now();
  let path = '', outcome;
  try {
    const target = adapter.request(kind, { partner, seal: value => sealValue(partner, value), ...args });
    path = new URL(target.url).pathname;
    const reply = await sendOut(target.url, '', target.headers ?? {}, { method: target.method ?? 'GET', timeout: CALL_TIMEOUT, allowHttp: true });
    const parsed = adapter.parse({ status: reply.code, text: reply.text }) ?? {};
    outcome = parsed.code ? { ...parsed, status: reply.code } : { unknown: true, error: `응답을 읽지 못함 (HTTP ${reply.code})`, status: reply.code };
  } catch (error) {
    const code = String(error.code ?? error.name ?? 'ERROR');
    // 요청을 보내기도 전에(주소 조회·접속·인증서 단계) 실패했다면 웹하드는 이 요청을 받지 못했다 → 차감됐을 가능성이 없다.
    // 그 밖의 실패(시간 초과·응답 도중 끊김 등)는 웹하드가 처리했는지 알 수 없다.
    outcome = { unknown: true, unreached: UNREACHED.has(code) || /^(CERT_|ERR_TLS_|UNABLE_TO_|SELF_SIGNED|DEPTH_ZERO)/.test(code), error: code, status: 0 };
  }
  S.apiLog(db, { partner: partner.id, method: 'GET', path: `${path} (${adapter.kinds?.[kind] ?? kind}${outcome.code ? ' → ' + outcome.code : outcome.error ? ' → ' + outcome.error.slice(0, 40) : ''})`, status: outcome.status, ms: Date.now() - started, source: 'call' });
  return outcome;
}
// 외부 응답을 기다린 뒤의 변경은 그 자리에서 되돌릴 수 있게 감싼다 (기다리는 동안 다른 요청이 저장한 내용은 그대로 둔다).
function applyAfterCall(run) {
  const backup = JSON.stringify(db);
  try { return { result: run() }; }
  catch (error) { db = JSON.parse(backup); if (!(error instanceof S.AppError)) console.error(error); return { status: error.status ?? 500, error: error instanceof S.AppError ? error.message : '서버 오류가 발생했습니다.' }; }
}
// 회원 요청(계정 연결·잔액 조회·전환 신청)의 뒷부분: 웹하드를 호출하고 결과를 반영한다.
async function runCall(op, userId, payload, started) {
  const partner = db.partners.find(item => item.id === String(payload.partnerId ?? ''));
  const adapter = adapterFor(partner);
  const password = String(payload.password ?? '');
  // 아이디·비밀번호가 틀리면 회원 기준으로, 계정 연결은 대상 웹하드 아이디 기준으로도 실패를 센다 (계정을 바꿔 가며 한 아이디를 대입하는 것 방지).
  const targetKey = op === 'callLink' ? `callid:${partner.id}:${String(started.loginId).toLowerCase()}` : '';
  const wrong = code => { if (code === '01' || code === '02') { failed('callpw:' + userId); if (targetKey) failed(targetKey, 3600000); } };
  const right = () => attempts.delete('callpw:' + userId);
  const silent = `${partner.name} 서버에서 응답을 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.`;
  const said = code => adapter.message?.(code) ?? `웹하드에서 요청을 처리하지 못했습니다 (결과 코드 ${code}).`;
  if (op === 'callLink' || op === 'callBalance') {
    const loginId = op === 'callLink' ? started.loginId : S.account(db, userId)?.links?.[partner.id]?.loginId;
    if (targetKey && limited(targetKey, 10, 3600000)) return { status: 429, error: '이 웹하드 아이디는 확인에 여러 번 실패해 잠시 연결할 수 없습니다. 1시간 뒤 다시 시도해 주세요.' };
    const out = await callWebhard(partner, 'balance', { loginId, password });
    if (out.unknown) return { status: 502, error: silent };
    if (out.code !== '00') { wrong(out.code); return { status: 400, error: said(out.code) }; }
    right();
    const balance = Number.isSafeInteger(out.point) ? out.point : null;
    return applyAfterCall(() => op === 'callLink' ? S.callLinkFinish(db, userId, partner.id, loginId, balance) : S.callBalanceSave(db, userId, partner.id, balance));
  }
  // 전환 신청: 호출 전에 저장해 둔 '전환 시도'(started.exCode)에 결과를 반영한다.
  const attempt = (db.callAttempts ?? []).find(item => item.id === started.exCode);
  const out = await callWebhard(partner, 'exchange', { loginId: attempt.member, password, amount: attempt.source, exCode: attempt.id });
  // 접속조차 되지 않았으면(웹하드가 요청을 받지 못함) 차감될 수 없으므로 바로 닫는다. 그 밖의 무응답은 결과 불명으로 넘긴다.
  const outcome = out.unreached ? { result: 'refused', code: 'NET', message: silent } : out.unknown ? { result: 'unknown', error: out.error } : out.code === '00' ? { result: 'ok', balance: out.point } : { result: 'refused', code: out.code, message: said(out.code) };
  const done = applyAfterCall(() => S.callExchangeFinish(db, attempt.id, outcome));
  if (done.error) return done;
  const status = done.result.attempt.status;
  if (status === 'refused') { if (out.unreached) return { status: 502, error: silent }; wrong(out.code); return { status: 400, error: said(out.code) }; }
  if (status === 'done') right();
  if (status === 'unknown') {
    const hook = (db.webhooks ?? []).find(item => item.event === 'transfer.canceled' && item.data?.transferId === attempt.id && item.status === 'retry');
    if (hook) hook.next = Date.now() + CALL_CANCEL_DELAY;
    setTimeout(deliverWebhooks, CALL_CANCEL_DELAY + 200).unref();
  }
  if (status === 'unknown') return { result: { pending: true, exCode: attempt.id, message: `${partner.name}에서 응답을 받지 못해 결과를 확인하고 있어요. 포인트가 차감됐다면 되돌린 뒤 알려 드릴게요.` } };
  return { result: done.result.row };
}
// ───────── 호출 방식 웹하드 연결 테스트 (최고 관리자 > 제휴사 관리) ─────────
// 테스트용 웹하드 아이디·비밀번호로 포인트 조회를 한 번 부르고, 어디에서 막히는지 단계별로 알려 준다:
//   호출 주소 → 주소 조회(DNS) → 접속·응답 → 디코딩 주소 호출(웹하드가 우리에게) → 결과 코드
// 포인트는 움직이지 않는다 (조회만 한다). 비밀번호는 이 호출에만 쓰고 저장·기록하지 않는다.
const probes = new Map(); // partnerId → { hits: [{ ip, allowed }] } : 테스트 중 들어온 디코딩 호출
const probeFailures = {
  ENOTFOUND: ['주소를 찾지 못했습니다 (DNS).', '호출 주소의 도메인 철자를 확인해 주세요.'],
  EAI_AGAIN: ['주소 조회가 일시적으로 실패했습니다 (DNS).', '잠시 뒤 다시 시도해 주세요. 계속되면 도메인의 DNS 설정을 확인해 주세요.'],
  ECONNREFUSED: ['접속이 거부되었습니다.', '웹하드 서버가 켜져 있는지, 주소의 포트가 맞는지 확인해 주세요.'],
  EHOSTUNREACH: ['웹하드 서버에 닿지 못했습니다.', '웹하드 서버 상태와 네트워크 경로를 확인해 주세요.'],
  ENETUNREACH: ['웹하드 서버에 닿지 못했습니다.', '우리 서버의 외부 통신과 웹하드 서버 상태를 확인해 주세요.'],
  ECONNRESET: ['응답 도중 연결이 끊겼습니다.', '웹하드 방화벽·보안 장비가 연결을 끊었을 수 있습니다. 웹하드가 우리 서버 IP를 허용했는지 확인해 주세요.'],
  TIMEOUT: [`${CALL_TIMEOUT / 1000}초 안에 응답이 없었습니다.`, '웹하드 방화벽이 우리 서버 IP를 허용했는지 확인해 주세요. 허용 전에는 보통 응답 없이 시간만 지납니다.'],
  BLOCKED_PRIVATE_ADDRESS: ['내부망 주소라 호출하지 않았습니다.', '외부에서 접속할 수 있는 공인 주소를 등록해 주세요.'],
  HTTPS_ONLY: ['허용되지 않는 주소 형식입니다.', 'https:// 또는 http:// 로 시작하는 주소를 등록해 주세요.'],
};
async function runProbe(payload, started) {
  const partner = db.partners.find(item => item.id === String(payload.partnerId ?? ''));
  const adapter = adapterFor(partner);
  const steps = [];
  const finish = (extra = {}) => ({ result: { partner: partner.id, live: true, ok: steps.every(step => step.ok !== false) && extra.code === '00', steps, ...extra } });
  let url = null;
  try { url = new URL(partner.callUrl); } catch { /* 아래에서 안내 */ }
  steps.push({ name: '호출 주소', ok: !!url, detail: url ? `${url.protocol}//${url.host}${url.pathname}` : '주소 형식이 올바르지 않습니다.', hint: !url ? '정책 수정에서 웹하드 호출 주소를 다시 입력해 주세요.' : url.protocol === 'http:' ? 'http 주소입니다. 아이디·비밀번호는 암호화해 보내지만, 가능하면 https 주소를 권합니다.' : '' });
  if (!url) return finish();
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : await new Promise(resolve => lookup(host, { all: true }, (error, list) => resolve(error ? [] : list.map(item => item.address))));
  const inner = addresses.some(address => S.isPrivateIp(address)) || S.isPrivateHost(host);
  steps.push({ name: '주소 조회 (DNS)', ok: addresses.length > 0 && !inner, detail: addresses.length ? addresses.slice(0, 3).join(', ') : '조회 실패', hint: !addresses.length ? '도메인 철자와 DNS 등록을 확인해 주세요.' : inner ? '내부망 주소로는 호출하지 않습니다. 외부에서 접속할 수 있는 주소를 등록해 주세요.' : '' });
  const probe = { hits: [] };
  probes.set(partner.id, probe);
  const began = Date.now();
  let out;
  try { out = await callWebhard(partner, 'balance', { loginId: started.loginId, password: String(payload.password ?? '') }); }
  finally { setTimeout(() => { if (probes.get(partner.id) === probe) probes.delete(partner.id); }, 3000).unref(); }
  const ms = Date.now() - began;
  // 주소 조회는 실패했는데 호출은 연결된 경우(프록시 등을 거치는 환경): 실패로 보지 않고 참고로만 남긴다.
  if (!addresses.length && (out.code || out.status)) steps[1] = { name: '주소 조회 (DNS)', ok: null, detail: '조회 결과를 직접 확인하지 못했습니다 (호출은 연결됨).', hint: '' };
  if (out.unknown) {
    const cert = /^(CERT_|ERR_TLS_|UNABLE_TO_|SELF_SIGNED|DEPTH_ZERO)/.test(out.error ?? '');
    const [detail, hint] = cert ? ['https 인증서를 확인하지 못했습니다.', '웹하드의 https 인증서(만료·도메인 불일치·사설 인증서)를 확인해 주세요.']
      : probeFailures[out.error] ?? (out.status ? [`${out.error}`, '호출 주소의 경로가 맞는지, 포인트리 연동 규격(XML: <information><result>…)으로 응답하는지 확인해 주세요.'] : [`응답을 받지 못했습니다 (${out.error}).`, '웹하드 서버 상태와 방화벽(우리 서버 IP 허용)을 확인해 주세요.']);
    steps.push({ name: '접속 · 응답', ok: false, detail: `${detail} · ${ms.toLocaleString('ko-KR')}ms`, hint });
  } else steps.push({ name: '접속 · 응답', ok: true, detail: `HTTP ${out.status} · ${ms.toLocaleString('ko-KR')}ms`, hint: ms > 5000 ? '응답이 느립니다. 회원 요청은 ' + CALL_TIMEOUT / 1000 + '초까지만 기다립니다.' : '' });
  // 웹하드가 암호화 값을 풀려고 우리 디코딩 주소를 불렀는지 (접속이 된 경우에만 의미가 있다)
  const allowedHits = probe.hits.filter(hit => hit.allowed), refusedIps = [...new Set(probe.hits.filter(hit => !hit.allowed).map(hit => hit.ip))];
  if (!out.unreached && (probe.hits.length || !out.unknown)) {
    const decodeUrl = `${publicUrl}/api/v1/dec`;
    if (allowedHits.length) steps.push({ name: '디코딩 주소 호출', ok: true, detail: `${allowedHits.length}번 · ${[...new Set(allowedHits.map(hit => hit.ip))].join(', ')}`, hint: refusedIps.length ? `등록되지 않은 IP(${refusedIps.join(', ')})에서 온 호출은 거절했습니다.` : '' });
    else if (refusedIps.length) steps.push({ name: '디코딩 주소 호출', ok: false, detail: `등록되지 않은 IP에서 호출: ${refusedIps.join(', ')}`, hint: `웹하드 서버가 맞다면 정책 수정의 웹하드 서버 IP에 ${refusedIps.join(', ')} 을(를) 추가해 주세요. 거절하면 웹하드는 아이디·비밀번호 오류로 답합니다.` });
    else steps.push({ name: '디코딩 주소 호출', ok: out.code === '00' ? null : false, detail: '웹하드가 디코딩 주소를 부르지 않았습니다.', hint: out.code === '00' ? '' : `웹하드 쪽 디코딩 주소가 ${decodeUrl} 로 바뀌었는지, 웹하드 서버에서 이 주소로 나가는 통신이 되는지 확인해 주세요.` });
  }
  if (out.code) {
    const point = out.code === '00' && Number.isSafeInteger(out.point) ? out.point : null;
    steps.push({ name: '결과 코드', ok: out.code === '00', detail: out.code === '00' ? `00 정상${point === null ? '' : ` · 웹하드 보유 포인트 ${point.toLocaleString('ko-KR')} P`}` : `${out.code} · ${adapter.message?.(out.code) ?? '웹하드에서 요청을 처리하지 못했습니다.'}`,
      hint: out.code === '00' ? '' : (out.code === '01' || out.code === '02') && !allowedHits.length ? '디코딩이 되지 않으면 웹하드는 아이디·비밀번호 오류로 답합니다. 위의 디코딩 단계를 먼저 해결해 주세요.' : (out.code === '01' || out.code === '02') ? '테스트 아이디·비밀번호가 맞는지 확인해 주세요.' : '결과 코드의 뜻은 연동 매뉴얼의 결과 코드 표를 참고해 주세요.' });
    return finish({ code: out.code, ...(point === null ? {} : { balance: point }) });
  }
  return finish();
}
// '호출 중'에 머문 전환 시도(서버 재시작 등)는 30초마다 확인해 결과 불명으로 넘기고 웹하드에 취소를 보낸다.
setInterval(() => { try { if (S.sweepCallAttempts(db)) persist(); } catch (error) { console.error('[호출 방식] 전환 시도 정리 오류:', error); } }, 30000).unref();

// 디코딩 주소: 호출 방식 웹하드가 우리에게서 받은 암호화 값(user_id · user_pass · ex_code)을 풀 때 부른다.
//   GET /api/v1/dec?data=<값>            → 본문에 풀린 값 (text/plain)
//   GET /api/v1/dec?dlm=|&data=<값>|<값>  → 구분자로 이어 붙인 값
// 포인트리의 /bender/dec_data.php 와 쓰는 법이 같아 같은 경로도 받는다. 비밀번호를 평문으로 돌려주는 주소이므로
// 운영 모드에서는 그 웹하드의 허용 IP로 등록된 서버에서 온 요청에만 답한다 (허용 IP가 없으면 답하지 않는다).
function handleDecode(request, response, url) {
  const started = Date.now();
  const who = ip(request);
  const text = (status, body = '') => { response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders }); response.end(body); };
  if (request.method !== 'GET') return text(405);
  if (limited('dec:' + who, 30)) return text(429);
  const dlm = url.searchParams.get('dlm') ?? '';
  const data = url.searchParams.get('data') ?? '';
  const parts = dlm ? data.split(dlm) : [data];
  if (!data || data.length > 4000 || dlm.length > 8 || parts.length > 10) { failed('dec:' + who); return text(400); }
  let owner = null;
  const values = [];
  for (const part of parts) {
    const opened = openValue(part, id => db.partners.find(item => item.id === id && item.flow === 'call'));
    if (!opened || (owner && opened.partner.id !== owner.id)) { failed('dec:' + who); return text(400); }
    owner = opened.partner;
    values.push(opened.value);
  }
  const enforceIp = env.ENFORCE_PARTNER_IP === 'on' || (!demo && env.ENFORCE_PARTNER_IP !== 'off');
  const allowed = !enforceIp || (!!owner.ip && S.ipAllowed(owner, who));
  S.apiLog(db, { partner: owner.id, method: 'GET', path: `${url.pathname} (디코딩 ${values.length}건)`, status: allowed ? 200 : 403, ms: Date.now() - started, source: 'partner-api', ip: who });
  probes.get(owner.id)?.hits.push({ ip: who, allowed }); // 연결 테스트 중이면 어느 IP에서 디코딩을 불렀는지 진단에 쓴다
  // 거절은 바로 저장해 기록을 남긴다. 성공은 회원 요청 하나에 여러 번 불리므로 따로 저장하지 않는다 (그 요청이 끝날 때 호출 기록과 함께 저장된다).
  if (!allowed) {
    // 웹하드가 등록한 것과 다른 서버에서 디코딩을 부르면 회원에게는 '아이디·비밀번호 오류'처럼 보인다. 운영팀이 원인을 바로 알 수 있게 알린다 (제휴사당 1시간에 한 번).
    if (!limited('decwarn:' + owner.id, 1, 3600000)) {
      failed('decwarn:' + owner.id, 3600000);
      S.notify(db, 'admin', `${owner.name}: ${owner.ip ? `등록되지 않은 IP(${who})에서` : '웹하드 서버 IP가 등록되지 않은 상태에서'} 디코딩 주소 호출이 와서 거절했습니다. 웹하드 서버가 맞다면 제휴사 정책 수정의 웹하드 서버 IP에 추가해 주세요. 그 전까지 회원의 계정 연결·전환 신청이 실패합니다.`, 'app/admin/partners');
    }
    persist(); failed('dec:' + who); return text(403);
  }
  return text(200, values.join(dlm));
}

// 웹훅 재시도: 실패하면 30초 · 2분 · 10분 · 30분 뒤에 다시 보내 모두 5번까지 시도한다 (웹하드 서버의 배포·재시작 시간을 넘길 수 있게).
// 그래도 못 보낸 이벤트는 '전송 실패'로 남고, 웹하드는 조회 API(확정 요청·연결 인증번호·정산서)로 같은 내용을 가져갈 수 있다.
const WEBHOOK_RETRY_MS = [30000, 120000, 600000, 1800000];
let delivering = false;
async function deliverWebhooks() {
  if (delivering || !webhookDelivery) return;
  delivering = true;
  try {
    // 먼저 생긴 이벤트부터 보낸다 (대기열은 최신순으로 쌓인다). 최신순으로 보내면 '사용 요청'보다 '승인 결과'가 먼저 도착하거나,
    // 새 이벤트가 계속 생길 때 오래된 재시도가 밀려 나지 않는다.
    const due = [...(db.webhooks ?? [])].reverse().filter(item => item.status === 'queued' || (item.status === 'retry' && item.next <= Date.now()))
      .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 10).map(item => item.id); // 같은 시각이면 먼저 쌓인 것부터 (안정 정렬)
    for (const id of due) {
      const pick = () => (db.webhooks ?? []).find(item => item.id === id); // 전송 중 db가 바뀌어도 현재 기록에 결과를 적는다
      const hook = pick();
      if (!hook) continue;
      const partner = db.partners.find(item => item.id === hook.partner);
      if (!partner) { Object.assign(hook, { status: 'skipped', error: '제휴사 없음' }); continue; }
      // 보낼 요청은 그 웹하드의 연동 어댑터가 만든다 (기본: 표준 규격 웹훅). 표준 본문·서명 헤더를 넘겨주고, 업체 규격이면 어댑터가 바꾼다.
      const adapter = adapterFor(partner);
      // createdAt: 이벤트가 생긴 시각 (재시도로 늦게 도착해도 수신 측이 순서를 맞출 수 있게) · sentAt: 이번 전송 시각
      const body = JSON.stringify({ id: hook.id, event: hook.event, data: hook.data, createdAt: hook.date, sentAt: new Date().toISOString() });
      // 서명: 웹훅 서명 키로 "타임스탬프.본문"을 HMAC — 수신 측은 시각이 5분 이내인지와 서명을 함께 확인해 재전송 공격을 막는다.
      const timestamp = String(Math.floor(Date.now() / 1000));
      const secret = partner.webhookSecret || partner.apiKey;
      const standardHeaders = { 'X-SmilePoint-Event': hook.event, 'X-SmilePoint-Timestamp': timestamp, 'X-SmilePoint-Signature': 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex') };
      let target = null;
      try { target = adapter.outbound({ partner, hook, body, standardHeaders, secret, seal: value => sealValue(partner, value) }); }
      catch (error) { console.error(`[웹훅] 어댑터(${adapter.id}) 요청 생성 오류:`, error.message); Object.assign(hook, { status: 'failed', error: 'ADAPTER_ERROR', attempts: (hook.attempts ?? 0) + 1 }); continue; }
      if (!target?.url) {
        const noUrl = callable(adapter) ? !partner.callUrl : !partner.webhook;
        Object.assign(hook, { status: 'skipped', error: noUrl ? (callable(adapter) ? '웹하드 호출 주소 없음' : '웹훅 주소 없음') : '이 연동 규격에서 보내지 않는 이벤트' });
        // 호출 방식의 상태 통지를 보낼 주소가 없으면 운영팀이 알 수 있게 한다.
        if (hook.event.startsWith('transfer.')) { try { S.callNoticeDone(db, hook, { ok: false, final: true }); } catch (error) { console.error('[웹훅] 통지 결과 기록 오류:', error.message); } }
        continue;
      }
      const started = Date.now();
      const result = { attempts: (hook.attempts ?? 0) + 1 };
      const method = target.method ?? 'POST';
      let decision = null;
      let read = {};
      try {
        // 호출 방식 웹하드의 GET 호출만, 등록한 호출 주소가 http일 때 http로 보낸다.
        const reply = await sendOut(target.url, String(target.body ?? ''), target.headers ?? {}, { method, allowHttp: method === 'GET' && callable(adapter) });
        result.code = reply.code;
        try { read = adapter.reply({ partner, hook, status: reply.code, text: reply.text }) ?? {}; }
        catch (error) { console.error(`[웹훅] 어댑터(${adapter.id}) 응답 해석 오류:`, error.message); read = { delivered: reply.code >= 200 && reply.code < 300 }; }
        result.status = read.delivered ? 'delivered' : read.final || result.attempts > WEBHOOK_RETRY_MS.length ? 'failed' : 'retry';
        if (!read.delivered && read.code) result.error = '결과 코드 ' + read.code; // HTTP는 200인데 웹하드가 거절한 경우
        if (read.delivered && read.decision && DECIDABLE[hook.event]) decision = read.decision;
      } catch (error) {
        result.status = error.code === 'BLOCKED_PRIVATE_ADDRESS' || result.attempts > WEBHOOK_RETRY_MS.length ? 'failed' : 'retry';
        result.error = error.code ?? error.name;
      }
      result.ms = Date.now() - started;
      if (result.status === 'retry') result.next = Date.now() + WEBHOOK_RETRY_MS[result.attempts - 1];
      const current = pick();
      if (current) { Object.assign(current, result); if (result.status === 'delivered') delete current.error; }
      let path = '';
      try { path = new URL(target.url).pathname; } catch {}
      S.apiLog(db, { partner: partner.id, method, path: `${path} (${hook.event})`, status: result.code ?? 0, ms: result.ms, source: 'webhook' });
      // 호출 방식의 상태 통지(매체승인·교환완료·신청취소) 결과를 전환 기록에 남기고, 끝내 실패하면 운영팀에 알린다.
      if (hook.event.startsWith('transfer.') && current && result.status !== 'retry') {
        try { S.callNoticeDone(db, current, { ok: result.status === 'delivered', final: result.status === 'failed', code: read.code }); }
        catch (error) { console.error('[웹훅] 통지 결과 기록 오류:', error.message); }
      }
      // 웹하드가 사용 요청에 바로 승인·거절로 답한 경우: 승인 API를 호출한 것과 똑같이 반영한다 (고액·한도 초과는 2차 승인으로 넘어감).
      if (decision && current) applyDecision(partner, hook, decision);
    }
    persist();
  } catch (error) { console.error('[웹훅] 전송 처리 오류:', error); } // 주기 작업의 오류로 서버가 멈추지 않게 한다
  finally { delivering = false; }
}
setInterval(deliverWebhooks, 15000).unref();

// 1원 인증 송금 요청: BANK_VERIFY_URL(지급대행·펌뱅킹 업체 연동 주소)이 있으면 요청하고, 없으면 최고 관리자에게 확인을 맡긴다.
// 반환: { ok } 송금 요청 접수 | { refused, message } 업체가 거절(4xx: 계좌 없음·예금주 불일치 등) | { delayed } 응답 없음·5xx (운영팀 확인)
async function requestBankTransfer(account, request) {
  const who = `${account.name} · ${request.bank} ••••${request.number.slice(-4)} · 예금주 ${request.holder}`;
  if (!env.BANK_VERIFY_URL) {
    if (!demo) S.notify(db, 'admin', `계좌 인증 확인 필요: ${who} (1원 송금 연동 없음 — 회원 관리에서 명의 확인 후 승인)`, 'app/admin/members');
    return { ok: true, manual: true };
  }
  try {
    const res = await fetch(env.BANK_VERIFY_URL, { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'Content-Type': 'application/json', ...(env.BANK_VERIFY_TOKEN ? { Authorization: `Bearer ${env.BANK_VERIFY_TOKEN}` } : {}) },
      body: JSON.stringify({ bank: request.bank, bankCode: bankCodes[request.bank] ?? '', accountNumber: request.number, holder: request.holder, amount: 1, memo: '스마일' + request.code }) });
    if (res.ok) return { ok: true };
    const data = await res.json().catch(() => ({}));
    const message = String(data?.message ?? data?.error ?? '').replace(/\s+/g, ' ').slice(0, 80);
    if (res.status >= 400 && res.status < 500 && ![401, 403, 408, 429].includes(res.status)) {
      console.warn(`[bank] 1원 송금 거절 (HTTP ${res.status}):`, who, message);
      return { refused: true, message };
    }
    throw new Error(`HTTP ${res.status}${message ? ' ' + message : ''}`);
  } catch (error) {
    console.error('[bank] 1원 송금 요청 실패:', error.message);
    S.notify(db, 'admin', `1원 송금 요청 실패: ${who} (${String(error.message).slice(0, 40)}) — 회원 관리에서 명의 확인 후 승인할 수 있습니다`, 'app/admin/members');
    return { delayed: true };
  }
}

// ───────── 지급대행 이체 ─────────
// 접수(sent) 뒤 24시간이 지나도 결과가 확정되지 않으면 '확인 중'으로 바꿔 운영팀이 직접 확인하게 한다.
function staleSent(row, reason = '') {
  if (row.payout?.status !== 'sent' || Date.now() - Date.parse(row.payout.sentAt) < 24 * 3600000) return false;
  S.payoutChecking(db, row.id, `접수 후 24시간 동안 결과 미확정${reason ? ' · ' + reason : ''}`);
  return true;
}
// 승인된 출금(이체 요청 대기)을 지급대행사로 보내고 결과를 원장에 반영한다.
let paying = false;
async function processPayouts() {
  if (paying || !payout) return;
  paying = true;
  try {
    if (payout.mock) { if (S.runMockPayouts(db)) persist(); return; }
    let changed = false;
    const apply = (id, result) => {
      if (result.state === 'paid') S.payoutResult(db, id, { ok: true, ref: result.ref, provider: payout.name });
      else if (result.state === 'failed') S.payoutResult(db, id, { ok: false, ref: result.ref, provider: payout.name, error: result.error });
      else return false;
      return true;
    };
    for (const { id } of S.payoutQueue(db).slice(0, 10)) {
      const row = db.transactions.find(item => item.id === id);
      const request = S.payoutRequest(db, row);
      changed = true;
      if (!request?.bankCode) { S.payoutResult(db, id, { ok: false, provider: payout.name, error: '출금 계좌를 확인할 수 없음' }); continue; }
      // 외부 전송 전에 저장해 재시작 시 같은 주문을 다시 보내지 않고 결과부터 조회한다.
      S.payoutSending(db, id, payout.name);
      persist();
      try {
        const result = await payout.transfer(request);
        const latest = db.transactions.find(item => item.id === id);
        if (latest?.status !== 'processing' || latest.payout?.status !== 'sending') continue;
        if (!apply(id, result)) {
          if (result.state === 'unknown') S.payoutChecking(db, id, result.error || '지급대행사 응답으로 결과를 알 수 없음');
          else S.payoutSent(db, id, { ref: result.ref, provider: payout.name });
        }
      } catch (error) {
        // 응답을 받지 못하면 송금 여부를 알 수 없다. 자동으로 다시 보내지 않고 관리자가 확인하게 한다.
        console.error('[지급대행] 이체 요청 실패:', id, error.message);
        const latest = db.transactions.find(item => item.id === id);
        if (latest?.status === 'processing' && latest.payout?.status === 'sending') S.payoutChecking(db, id, `응답 없음: ${error.message}`);
      }
    }
    // 접수 후 1분이 지나도 결과 통지가 없으면 상태를 조회한다.
    const waiting = db.transactions.filter(row => row.type === 'withdrawal' && row.status === 'processing' && ['sent', 'checking'].includes(row.payout?.status)
      && Date.now() - Date.parse(row.payout.sentAt) > 60000 && Date.now() - (row.payout.checkedAt ?? 0) > 60000).slice(0, 10);
    for (const pending of waiting) {
      const { id } = pending;
      const attempts = pending.payout.attempts;
      pending.payout.checkedAt = Date.now();
      try {
        const result = await payout.status({ transferId: S.payoutTransferId(pending) });
        const row = db.transactions.find(item => item.id === id);
        if (!['sent', 'checking'].includes(row?.payout?.status) || row.payout.attempts !== attempts) continue;
        row.payout.checkedAt = Date.now();
        if (!apply(id, result)) staleSent(row, result.error);
        changed = true;
      } catch (error) {
        console.error('[지급대행] 상태 조회 실패:', id, error.message);
        const row = db.transactions.find(item => item.id === id);
        if (row?.status === 'processing' && row.payout?.status === 'sent' && staleSent(row, error.message)) changed = true;
      }
    }
    if (changed) persist();
  } catch (error) { console.error('[지급대행]', error); }
  finally { paying = false; }
}
setInterval(processPayouts, 10000).unref();
// 공급사(쿠폰) 작업이 30분 넘게 끝나지 않으면 운영팀에 알린다.
if (connectors.voucher) setInterval(() => { try { if (staleVoucherJobs(db)) persist(); } catch (error) { console.error('[쿠폰] 지연 확인 오류:', error); } }, 5 * 60000).unref();
const schedulePayouts = () => { if (payout && S.payoutQueue(db).length) setTimeout(processPayouts, payout.mock ? 3000 : 0).unref(); };
schedulePayouts();
// 데모: '자동 승인' 웹하드의 포인트 사용 승인을 3초 뒤 흉내 낸다. (운영에서는 웹하드가 승인 API를 호출)
let confirmTimer = null;
const scheduleMockConfirms = () => {
  if (!demo || confirmTimer || !S.mockConfirmQueue(db).length) return;
  confirmTimer = setTimeout(() => {
    confirmTimer = null;
    try { if (S.runMockConfirms(db)) { persist(); setImmediate(deliverWebhooks); } } catch (error) { console.error('[mock-confirm]', error.message); }
  }, 3000);
  confirmTimer.unref();
};
scheduleMockConfirms();

// 지급대행사의 이체 결과 통지. 서명이 맞을 때만 반영하고, 같은 통지가 여러 번 와도 한 번만 처리한다.
function readRaw(request, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    request.on('data', chunk => { size += chunk.length; if (size > limit) overflow(request, reject); else chunks.push(chunk); });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}
async function handlePayoutWebhook(request, response) {
  if (request.method !== 'POST' || !payout?.live) return json(response, 404, { error: 'not_found' });
  const raw = await readRaw(request);
  if (!payout.verifyWebhook(raw, request.headers['x-payout-signature'])) return json(response, 401, { error: 'invalid_signature' });
  let data;
  try { data = JSON.parse(raw); } catch { return json(response, 400, { error: 'invalid_json' }); }
  const event = payout.parseWebhook(data);
  const found = S.payoutByTransfer(db, event.transferId);
  if (!found) return json(response, 404, { error: 'unknown_transfer' });
  const { row } = found;
  if (!found.current) {
    // 다시 보내기 전의 이전 시도에 대한 늦은 통지. 실패 통지는 무시하고, 송금 완료 통지면 이중 송금일 수 있으므로 운영팀에 바로 알린다.
    if (event.state === 'paid' && !(row.payout?.staleNotices ?? []).includes(event.transferId)) {
      row.payout = { ...row.payout, staleNotices: [...(row.payout?.staleNotices ?? []), event.transferId].slice(-5) };
      S.notify(db, 'admin', `주의: 출금 ${row.id}의 이전 이체 시도(${event.transferId})가 지급대행사에서 송금 완료로 통지되었습니다. 다시 보낸 이체와 이중 송금이 아닌지 지급대행사 관리 화면에서 확인해 주세요.`, 'app/admin/payouts');
      persist();
    }
    return json(response, 200, { ok: true, ignored: 'stale_attempt', status: row.status });
  }
  if (row.status === 'rejected' && event.state === 'paid' && !row.payout?.lateNotice) {
    // 이미 반려(포인트 복원)한 출금이 실제로는 송금된 경우: 관리자가 바로 알 수 있게 한다.
    row.payout = { ...row.payout, lateNotice: true, ref: event.ref || row.payout?.ref };
    S.notify(db, 'admin', `주의: 반려한 출금 ${row.id}이(가) 지급대행사에서는 송금 완료로 통지되었습니다. 회원 포인트를 확인해 주세요.`, 'app/admin/payouts');
    persist();
  }
  if (row.status !== 'processing' || !['paid', 'failed'].includes(event.state)) return json(response, 200, { ok: true, status: row.status });
  // 실패로 기록된 뒤 늦게 도착한 성공 통지도 반영한다 (응답 없음 → 실제로는 송금된 경우).
  if (row.payout?.status === 'failed' && event.state === 'failed') return json(response, 200, { ok: true, status: row.status });
  S.payoutResult(db, row.id, { ok: event.state === 'paid', ref: event.ref, provider: payout.name, error: event.error });
  persist();
  return json(response, 200, { ok: true, status: row.status });
}

// ───────── PG 카드 충전 (토스페이먼츠) ─────────
// 충전 신청 직후 브라우저에 돌려줄 결제창 정보. orderId = 충전 거래번호 (원장과 1:1).
// 결제 주문번호는 거래번호(순번)가 아니라 추측할 수 없는 무작위 값을 쓴다 (토스 규격: 영문·숫자·-_ 6~64자).
function pgCheckout(row) {
  const owner = S.account(db, row.userId);
  row.pg = { ...(row.pg ?? {}), orderId: row.pg?.orderId ?? 'SPC' + randomBytes(15).toString('base64url') };
  return { ...row, pgCheckout: { provider: pg.provider, script: pg.script, clientKey: pg.clientKey, method: row.method === 'transfer' ? '계좌이체' : '카드', /* 간편결제는 카드 결제창 안에서 고른다 */ orderId: row.pg.orderId, amount: row.points,
    orderName: `스마일 포인트 ${row.points.toLocaleString('ko-KR')} P 충전`, customerName: owner?.name ?? '',
    successUrl: `${publicUrl}/pay/toss/success`, failUrl: `${publicUrl}/pay/toss/fail` } };
}
// 승인·조회 결과를 원장에 반영한다. 반환: 'paid' | 'failed' | 'pending'
function applyPg(orderId, result) {
  const row = S.chargeByOrder(db, orderId);
  if (!row) return 'missing';
  if (row.status !== 'pending') {
    // 원장은 끝났는데 PG에서 결제가 승인된 경우(예: 시간 초과로 닫은 뒤 늦은 승인) → 운영팀 확인
    if (result.state === 'paid' && row.status === 'canceled' && !row.pg?.lateNotice) {
      row.pg = { ...(row.pg ?? {}), lateNotice: true, paymentKey: result.paymentKey || row.pg?.paymentKey };
      S.notify(db, 'admin', `주의: 닫힌 충전 ${row.id}의 카드 결제가 PG에서 승인 상태입니다. 토스페이먼츠 관리 화면에서 결제 취소 또는 충전 처리를 확인해 주세요.`, 'app/admin/transactions');
      persist();
    }
    return row.status === 'complete' ? 'paid' : 'failed';
  }
  if (result.state === 'paid') {
    if (result.amount && result.amount !== row.points) {
      // 금액 위변조 방지: 원장 금액과 승인 금액이 다르면 충전하지 않고 운영팀에 알린다.
      S.failCharge(db, row.id, `승인 금액 불일치 (${result.amount}원)`);
      S.notify(db, 'admin', `주의: 충전 ${row.id} 승인 금액(${result.amount}원)이 신청 금액(${row.points}원)과 달라 충전하지 않았습니다. PG에서 결제를 취소해 주세요.`, 'app/admin/transactions');
      persist();
      return 'failed';
    }
    S.completeCharge(db, row.id, { ref: result.paymentKey, provider: pg.name });
    persist();
    return 'paid';
  }
  if (result.state === 'failed' || result.state === 'canceled') { S.failCharge(db, row.id, result.error || 'PG 결제 실패'); persist(); return 'failed'; }
  return 'pending';
}
async function handlePg(request, response, url) {
  const redirect = location => { response.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...securityHeaders }); response.end(); };
  const route = /^\/pay\/toss\/(success|fail|webhook)$/.exec(url.pathname);
  if (!pg || !route) return json(response, 404, { error: 'not_found' });
  const step = route[1];
  if (step === 'fail') {
    // 본인(로그인한 충전 신청자)의 결제 대기만 닫는다. 결제 키를 받은 충전(승인 확인 중)은 닫지 않고 조회로 확정한다.
    // 그 밖의 경우(다른 사람·로그인 만료)에는 아무것도 바꾸지 않으며, 대기 충전은 1시간 뒤 자동으로 닫힌다.
    const row = S.chargeByOrder(db, url.searchParams.get('orderId'));
    const canceled = url.searchParams.get('code') === 'PAY_PROCESS_CANCELED';
    const viewer = viewerOf(request);
    if (row?.status === 'pending' && !row.pg?.paymentKey && viewer?.id === row.userId) { S.failCharge(db, row.id, canceled ? '결제창에서 취소' : String(url.searchParams.get('message') ?? '결제 실패').slice(0, 80)); persist(); }
    return redirect(`/#app/user/charge/${canceled ? 'pg-canceled' : 'pg-failed'}`);
  }
  if (step === 'success') {
    const paymentKey = String(url.searchParams.get('paymentKey') ?? '');
    const orderId = String(url.searchParams.get('orderId') ?? '');
    const amount = Number(url.searchParams.get('amount'));
    const row = S.chargeByOrder(db, orderId);
    if (!row || !paymentKey || paymentKey.length > 200) return redirect('/#app/user/charge/pg-failed');
    // 다른 회원으로 로그인한 브라우저에서 들어오면 처리하지 않는다 (로그인이 만료된 경우는 PG 승인 API가 결제 키·금액을 확인한다).
    const viewer = viewerOf(request);
    if (viewer && viewer.id !== row.userId) return redirect('/#app/user/charge/pg-failed');
    if (row.status === 'complete') return redirect('/#app/user/charge/pg-ok'); // 새로고침 등으로 다시 들어온 경우
    if (row.status !== 'pending') return redirect('/#app/user/charge/pg-failed');
    // 이미 다른 결제 키로 승인 확인 중인 충전은 덮어쓰지 않는다 (1분마다 조회로 확정).
    if (row.pg?.paymentKey && row.pg.paymentKey !== paymentKey) return redirect('/#app/user/charge/pg-pending');
    // 결제창에서 돌아온 금액이 원장과 다르면 승인하지 않는다 (금액 위변조 방지)
    if (amount !== row.points) { S.failCharge(db, row.id, '결제 금액 불일치'); persist(); return redirect('/#app/user/charge/pg-failed'); }
    S.chargePaymentKey(db, row.id, paymentKey, pg.name);
    persist();
    try {
      const result = await pg.confirm({ paymentKey, orderId, amount });
      const state = applyPg(orderId, result);
      return redirect(`/#app/user/charge/${state === 'paid' ? 'pg-ok' : state === 'pending' ? 'pg-pending' : 'pg-failed'}`);
    } catch (error) {
      // 응답을 못 받으면 승인 여부를 알 수 없다 → 대기로 두고 1분마다 결제 조회로 확인한다.
      console.error('[PG] 승인 응답 없음:', orderId, error.message);
      return redirect('/#app/user/charge/pg-pending');
    }
  }
  // 결제 상태 변경 웹훅: 본문은 믿지 않고 결제 조회 API로 다시 확인한다.
  if (request.method !== 'POST') return json(response, 405, { error: 'method_not_allowed' });
  let data;
  try { data = JSON.parse(await readRaw(request, 32 * 1024)); } catch { return json(response, 400, { error: 'invalid_json' }); }
  const paymentKey = String(data?.data?.paymentKey ?? '');
  const orderId = String(data?.data?.orderId ?? '');
  if (!S.chargeByOrder(db, orderId) || !paymentKey) return json(response, 200, { ok: true, ignored: true });
  try {
    const result = await pg.get(paymentKey);
    if (result.state === 'none' || result.orderId !== orderId) return json(response, 200, { ok: true, ignored: true });
    const row = S.chargeByOrder(db, orderId); // 조회를 기다린 뒤 원장을 다시 찾는다
    if (!row) return json(response, 200, { ok: true, ignored: true });
    // 일부 취소와 전액 취소는 원장에서 할 일이 다르므로 나눠 알린다 (일부 취소를 알린 뒤 전액 취소되면 다시 알린다).
    const partial = String(result.raw ?? '').toUpperCase() === 'PARTIAL_CANCELED';
    if (result.state === 'canceled' && row.status === 'complete' && row.pg?.cancel?.status !== 'done' && (partial ? !row.pg?.externalCancel : row.pg?.externalCancel !== true)) {
      // PG 관리 화면에서 직접 취소한 결제: 포인트가 남아 있는지 운영팀이 확인해 원장도 취소한다.
      row.pg = { ...(row.pg ?? {}), externalCancel: partial ? 'partial' : true };
      S.notify(db, 'admin', partial ? `충전 ${row.id}의 카드 결제가 PG에서 일부만 취소되었습니다. 충전 취소를 누르면 전액이 회수되므로, 취소된 금액을 토스페이먼츠 관리 화면에서 확인해 회원 상세의 포인트 조정으로 맞춰 주세요.`
        : `충전 ${row.id}의 카드 결제가 PG에서 취소되었습니다. 전체 거래에서 충전 취소로 원장을 맞춰 주세요.`, 'app/admin/transactions');
      persist();
    } else if (row.status === 'pending') {
      if (!row.pg?.paymentKey) { S.chargePaymentKey(db, row.id, paymentKey, pg.name); persist(); }
      applyPg(orderId, result);
    }
    return json(response, 200, { ok: true });
  } catch (error) {
    console.error('[PG] 웹훅 확인 조회 실패:', error.message);
    return json(response, 503, { error: 'retry_later' });
  }
}
// 승인 결과를 모르는 충전(결제 키는 있는데 대기 중)을 1분마다 조회하고, 결제창에서 돌아오지 않은 충전은 1시간 뒤 닫는다.
let pgChecking = false;
async function checkPgCharges() {
  if (!pg || pgChecking) return;
  pgChecking = true;
  try {
    const waiting = db.transactions.filter(row => row.type === 'charge' && row.status === 'pending' && row.pg?.paymentKey && Date.now() - (row.pg.checkedAt ?? 0) > 60000).slice(0, 10);
    for (const row of waiting) {
      row.pg.checkedAt = Date.now();
      try {
        const result = await pg.get(row.pg.paymentKey);
        if (result.state === 'none') continue; // PG에 아직(또는 영영) 없는 결제 키: 24시간 뒤 운영팀 알림으로 넘어간다
        // 결제창에서 돌아온 뒤 승인 요청이 닿지 않은 결제(READY 등)는 다시 승인을 시도한다.
        const orderId = S.chargeOrderId(row);
        if (result.state === 'pending' && ['READY', 'IN_PROGRESS'].includes(result.raw)) applyPg(orderId, await pg.confirm({ paymentKey: row.pg.paymentKey, orderId, amount: row.points }));
        else applyPg(orderId, result);
      } catch (error) { console.error('[PG] 결제 조회 실패:', row.id, error.message); }
    }
    if (S.expireCharges(db)) persist();
    // 결제 키를 받은 지 24시간이 지나도 확정되지 않으면 운영팀에 한 번 알린다.
    for (const row of db.transactions) if (row.type === 'charge' && row.status === 'pending' && row.pg?.paymentKey && !row.pg.stuckNotice && Date.now() - Date.parse(row.pg.returnedAt ?? row.date) > 24 * 3600000) {
      row.pg.stuckNotice = true;
      S.notify(db, 'admin', `충전 ${row.id}의 결제 승인 결과를 24시간 동안 확인하지 못했습니다. 토스페이먼츠 관리 화면에서 확인해 주세요.`, 'app/admin/transactions');
      persist();
    }
  } catch (error) { console.error('[PG] 결제 확인 처리 오류:', error); }
  finally { pgChecking = false; }
}
if (pg) setInterval(checkPgCharges, 60000).unref();
// 관리자 충전 취소: 원장은 이미 취소(포인트 묶임)된 상태에서 PG 취소를 요청한다. 거절되면 원장을 되돌린다.
async function cancelPgPayment(id, reason) {
  const row = db.transactions.find(item => item.id === id);
  row.pg.cancel = { status: 'requesting', at: new Date().toISOString() };
  persist();
  try {
    const result = await pg.cancel(row.pg.paymentKey, reason || '관리자 충전 취소', id);
    const latest = db.transactions.find(item => item.id === id);
    if (result.state === 'canceled') {
      latest.pg.cancel = { status: 'done', at: new Date().toISOString() };
      S.chargeCancelNotice(db, id);
      persist();
      return {};
    }
    S.revertChargeCancel(db, id, result.error);
    persist();
    return { status: 409, error: `PG에서 결제 취소를 거절해 충전 취소를 되돌렸습니다: ${result.error}` };
  } catch (error) {
    // 응답이 없으면 취소 여부를 알 수 없다. 원장은 취소로 두고(포인트 사용 방지) 운영팀이 PG 화면에서 확인한다.
    const latest = db.transactions.find(item => item.id === id);
    latest.pg.cancel = { status: 'checking', at: new Date().toISOString(), error: String(error.message).slice(0, 80) };
    S.notify(db, 'admin', `충전 ${id} 결제 취소 응답을 받지 못했습니다. 토스페이먼츠 관리 화면에서 취소 여부를 확인해 주세요.`, 'app/admin/transactions');
    persist();
    return { status: 502, error: 'PG 취소 응답을 받지 못했습니다. 충전은 취소 상태로 두었으니 토스페이먼츠 관리 화면에서 결제 취소 여부를 확인해 주세요.' };
  }
}

// 탈퇴한 회원의 카카오 앱 연결을 끊는다 (KAKAO_ADMIN_KEY가 있을 때). 실패해도 탈퇴는 그대로 진행한다.
// 네이버·Google·Apple은 회원의 토큰을 보관하지 않으므로 각 서비스의 연결된 앱 관리에서 회원이 직접 해제한다.
function unlinkKakao(kakaoId) {
  if (!env.KAKAO_ADMIN_KEY || !kakaoId) return;
  fetch('https://kapi.kakao.com/v1/user/unlink', { method: 'POST', signal: AbortSignal.timeout(8000), headers: { Authorization: `KakaoAK ${env.KAKAO_ADMIN_KEY}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ target_id_type: 'user_id', target_id: String(kakaoId) }) })
    .then(res => { if (!res.ok) console.warn('[kakao] 탈퇴 회원 연결 끊기 실패: HTTP', res.status); })
    .catch(error => console.warn('[kakao] 탈퇴 회원 연결 끊기 실패:', error.message));
}

// ───────── 서비스 API ─────────
// 스냅샷의 프로필 사진은 주소로 바꿔 보낸다 (관리자 화면이 모든 회원 사진을 매번 받지 않도록).
function view(viewer) {
  // 외부 응답을 기다린 뒤에 부를 수 있으므로, 계정은 항상 지금 데이터에서 다시 찾는다 (정지·탈퇴한 계정에는 공개 데이터만 보낸다).
  if (viewer) { viewer = S.account(db, viewer.id); if (viewer?.status !== 'active') viewer = null; }
  const snap = S.snapshot(db, viewer, { demo });
  if (viewer?.role === 'admin') snap.serverInfo = health(true);
  if (viewer) snap.sessionCount = sessionCount(viewer.id); // 프로필의 '로그인해 있는 기기 수'
  snap.accounts = snap.accounts.map(account => account.photo ? { ...account, photo: '', photoUrl: `./api/photo/${account.id}?v=${createHash('sha1').update(account.photo).digest('hex').slice(0, 10)}` } : account);
  return snap;
}
function servePhoto(response, viewer, id) {
  let targetId = '';
  try { targetId = decodeURIComponent(id); } catch {}
  const target = S.account(db, targetId);
  const allowed = viewer && target?.photo && (viewer.id === target.id || viewer.role === 'admin'
    || (viewer.role === 'user' && db.transactions.some(row => row.userId === viewer.id && row.counterpart === target.id)));
  if (!allowed) return json(response, 404, { error: '사진을 찾을 수 없습니다.' });
  const match = target.photo.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!match) return json(response, 404, { error: '사진을 찾을 수 없습니다.' });
  const buffer = Buffer.from(match[2], 'base64');
  response.writeHead(200, { 'Content-Type': match[1], 'Content-Length': buffer.length, 'Cache-Control': 'private, max-age=86400', ...securityHeaders });
  response.end(buffer);
}
// 메일 발송: MAIL_WEBHOOK_URL(메일 발송 서비스의 웹훅)이 있으면 그곳으로 보내고, 없으면 서버 로그와 관리자 알림으로 남긴다.
// 메일 1통 보내기: 성공하면 true. MAIL_WEBHOOK_URL에 { to, subject, text, kind }를 POST한다.
async function sendMail(to, subject, text, kind) {
  if (!env.MAIL_WEBHOOK_URL) return false;
  try {
    const res = await fetch(env.MAIL_WEBHOOK_URL, { method: 'POST', signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'application/json', ...(env.MAIL_WEBHOOK_TOKEN ? { Authorization: `Bearer ${env.MAIL_WEBHOOK_TOKEN}` } : {}) }, body: JSON.stringify({ to, subject, text, kind }) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return true;
  } catch (error) { console.error('[mail] 발송 실패:', error.message); return false; }
}
async function deliverResetMail(account, link) {
  const text = `${account.name}님, 아래 링크에서 30분 안에 비밀번호를 다시 설정해 주세요.\n${link}\n요청하지 않았다면 이 메일을 무시하세요.`;
  if (await sendMail(account.email, '[스마일 포인트] 비밀번호 재설정 안내', text, 'password_reset')) return;
  const why = env.MAIL_WEBHOOK_URL ? '메일 발송 실패' : '메일 발송 설정 없음';
  console.log(`[mail] ${why} — ${account.email} 재설정 링크: ${link}`);
  if (!demo) { S.notify(db, 'admin', `비밀번호 재설정 요청: ${account.email} (${env.MAIL_WEBHOOK_URL ? '메일 발송에 실패해' : '메일 발송 설정이 없어'} 서버 로그에 링크를 남겼습니다)`, 'app/admin/integrations'); persist(); }
}
async function deliverVerifyMail(account, token) {
  const link = `${publicUrl}/#verify/${token}`;
  const sent = await sendMail(account.email, '[스마일 포인트] 이메일 인증 안내', `${account.name}님, 아래 링크를 눌러 이메일 인증을 완료해 주세요 (24시간 유효).\n${link}\n인증을 마치면 출금과 선물을 이용할 수 있습니다.`, 'email_verify');
  if (!sent) console.log(`[mail] ${env.MAIL_WEBHOOK_URL ? '메일 발송 실패' : '메일 발송 설정 없음'} — ${account.email} 인증 링크: ${link}`);
  return link;
}
// 회원 알림 메일: state.notify가 쌓은 대기열을 10초마다 보낸다. 발송 설정이 없으면 대기열만 비운다 (앱 안 알림은 그대로).
let mailing = false;
async function deliverMails() {
  if (mailing || !(db.mailQueue ?? []).length) return;
  mailing = true;
  try {
    const batch = db.mailQueue.splice(0, 20);
    persist();
    if (!env.MAIL_WEBHOOK_URL) return;
    const retry = [];
    for (const item of batch) {
      const ok = await sendMail(item.to, '[스마일 포인트] 알림', `${item.name}님, ${item.text}${item.link ? `\n\n바로 가기: ${publicUrl}/#${item.link}` : ''}\n\n알림 메일은 내 프로필 > 알림 설정에서 끌 수 있습니다.`, 'notification');
      if (!ok && (item.tries ?? 0) < 2) retry.push({ ...item, tries: (item.tries ?? 0) + 1 });
    }
    if (retry.length) { db.mailQueue = [...retry, ...(db.mailQueue ?? [])]; persist(); }
  } catch (error) { console.error('[mail] 발송 처리 오류:', error); }
  finally { mailing = false; }
}
setInterval(deliverMails, 10000).unref();
const emailVerifyOn = () => demo || !!env.MAIL_WEBHOOK_URL; // 메일을 보낼 수 있을 때만 이메일 인증을 요구한다
// 화면에 필요한 연동 여부만 공개한다. 지급대행사 이름·웹훅 발송 등 운영 정보는 최고 관리자 화면 데이터(serverInfo)로만 보낸다.
function health(full = false) {
  const base = { ok: true, mode: 'server', demo, version: 2, oauth: Object.fromEntries(Object.keys(oauth).map(key => [key, !!oauth[key]])), mail: !!env.MAIL_WEBHOOK_URL, emailVerify: emailVerifyOn(), bankVerify: !!env.BANK_VERIFY_URL,
    coupon: couponLive, couponProducts: couponLive ? Object.keys(S.supplierSkus(db, connectors.skus)) : [], alimtalk: !!connectors.alimtalk, pg: pg ? { provider: pg.name, mode: pg.mode, modeLabel: pg.modeLabel } : null };
  if (!full) return base;
  return { ...base, webhooks: webhookDelivery, payout: { provider: payout?.name ?? '', live: !!payout?.live, mock: !!payout?.mock, webhook: !!payout?.webhook }, kakaoUnlink: !!env.KAKAO_ADMIN_KEY, warnings: configWarnings, publicUrl, adapters: adapterList(),
    backup: { keepDays: backupKeep, remote: remoteBackup?.name ?? '', encrypted: !!remoteBackup?.encrypted, status: db.backupRemote ?? null }, time: new Date().toISOString() };
}
const sessionOps = { changePassword: 1, resetPassword: 1, setStaffStatus: 1, setMemberStatus: 1, resetWithToken: 1, deleteAccount: 1 };
// 로그인한 상태에서 비밀번호·인증 코드를 다시 확인하는 기능: 계정별로 10분에 10번까지만 틀릴 수 있다 (훔친 세션으로 비밀번호·OTP를 맞혀 보는 시도 차단).
const secretOps = { changePassword: 1, deleteAccount: 1, enableTotp: 1, disableTotp: 1 };
const codeOps = ['confirmLink', 'confirmBank', 'socialComplete', 'verifyEmail', 'resetWithToken'];
const callOps = new Set(['callLink', 'callBalance', 'callExchange']); // 호출 방식 웹하드: 요청 안에서 웹하드를 부르는 기능
async function handleApi(request, response, url) {
  const route = /^\/api\/connectors\/(voucher|alimtalk)\/(jobs|result)$/.exec(url.pathname);
  if (route) {
    const [, channel, action] = route;
    if (!connectors[channel]) return json(response, 404, { error: 'disabled' });
    if (!sameText(request.headers.authorization || '', 'Bearer ' + connectors[channel])) return json(response, 401, { error: 'unauthorized' });
    if (action === 'jobs' && request.method === 'GET')
      return json(response, 200, { jobs: pendingJobs(db, channel, url.searchParams.get('after') || '') });
    if (action !== 'result' || request.method !== 'POST') return json(response, 405, { error: 'method_not_allowed' });
    try {
      const body = await readBody(request, 4096);
      const before = structuredClone(db);
      try {
        const outcome = finishJob(db, channel, body);
        persist();
        if (outcome?.review) return json(response, 422, { error: '만료된 발행 번호입니다. 공급사에서 유효한 번호 또는 미발행 여부를 확인해 주세요.' });
      }
      catch (error) { db = before; throw error; }
      return json(response, 200, { ok: true });
    } catch (error) {
      if (error instanceof S.AppError) return json(response, error.status, { error: error.message });
      throw error;
    }
  }
  if (url.pathname === '/api/health') return json(response, 200, health());
  let viewer = viewerOf(request);
  if (url.pathname === '/api/state' && request.method === 'GET') return json(response, 200, { state: view(viewer), server: health(viewer?.role === 'admin') });
  if (url.pathname.startsWith('/api/photo/') && request.method === 'GET') return servePhoto(response, viewer, url.pathname.slice(11));
  if (url.pathname !== '/api/action' || request.method !== 'POST') return json(response, 404, { error: '찾을 수 없는 API입니다.' });
  if (request.headers['x-smilepoint'] !== '1' || !String(request.headers['content-type']).startsWith('application/json')) return json(response, 403, { error: '허용되지 않은 요청입니다.' });
  let backup = '';
  let dupKey = '';
  try {
    const { op, payload: raw = {} } = await readBody(request);
    // 본문을 기다리는 동안 다른 요청이 계정을 바꿨을 수 있으므로(정지·탈퇴·오류 복구) 요청한 사람을 다시 확인한다.
    viewer = viewerOf(request);
    // 요청 값은 먼저 정리한다 (toString 같은 이름을 가진 객체가 글자 자리에 오면 아래 사전 검사에서 서버 오류가 난다).
    const payload = raw && typeof raw === 'object' && !Array.isArray(raw) ? sanitizeInput(raw) : {};
    const spec = typeof op === 'string' && Object.hasOwn(ops, op) ? ops[op] : null;
    const who = ip(request);
    const email = String(payload.email ?? '').trim().toLowerCase().slice(0, 200);
    // 로그인 제한: 같은 IP·이메일 5회, 같은 IP 30회, 같은 이메일(여러 IP 합산) 10회 실패하면 잠시 막는다.
    const loginKeys = [`login:${who}:${email}`, `login-ip:${who}`, `login-email:${email}`];
    if (op === 'login' && (limited(loginKeys[0]) || limited(loginKeys[1], 30) || limited(loginKeys[2], 10, 15 * 60000))) return json(response, 429, { error: '로그인 시도가 너무 많습니다. 10~15분 뒤 다시 시도해 주세요.' });
    if (op === 'signup' && limited('signup:' + who, 3, 3600000)) return json(response, 429, { error: '같은 곳에서 가입이 너무 많습니다. 1시간 뒤 다시 시도해 주세요.' });
    if (op === 'checkResetToken') { if (limited('resetcheck:' + who, 30)) return json(response, 429, { error: '요청이 너무 많습니다. 잠시 뒤 다시 시도해 주세요.' }); failed('resetcheck:' + who); }
    if (op === 'requestReset' && limited('reset:' + who, 5, 3600000)) return json(response, 429, { error: '요청이 너무 많습니다. 잠시 뒤 다시 시도해 주세요.' });
    if (op === 'requestEmailVerify' && limited('verify:' + who, 5, 3600000)) return json(response, 429, { error: '인증 메일 요청이 너무 많습니다. 1시간 뒤 다시 시도해 주세요.' });
    if (codeOps.includes(op) && limited(`code:${who}`, 30)) return json(response, 429, { error: '인증 시도가 너무 많습니다. 10분 뒤 다시 시도해 주세요.' });
    if (viewer && secretOps[op] && limited(`secret:${viewer.id}`, 10)) return json(response, 429, { error: '확인에 여러 번 실패했습니다. 10분 뒤 다시 시도해 주세요.' });
    if (viewer && duplicateGuarded.has(op)) {
      const key = `${viewer.id}:${op}:${createHash('sha1').update(JSON.stringify(payload)).digest('hex')}`;
      if (Date.now() - (recent.get(key) ?? 0) < 3000) return json(response, 409, { error: '같은 요청이 방금 처리되었습니다. 결과를 확인해 주세요.' });
      recent.set(key, Date.now());
      dupKey = key; // 처리에 실패하면 지워서 바로 다시 시도할 수 있게 한다
    }
    if (op === 'updateSettings' && payload.payoutMode === 'api' && !payout) return json(response, 400, { error: '지급대행 API 키(PAYOUT_API_URL, PAYOUT_API_KEY)가 설정되지 않아 자동 이체를 켤 수 없습니다.' });
    if (op === 'updatePartner' && payload.adapter !== undefined && !adapters[String(payload.adapter)]) return json(response, 400, { error: '서버에 없는 연동 규격입니다. adapters 폴더의 어댑터 파일을 확인해 주세요.' });
    // 연동 방식 '웹하드 호출'은 호출 방식 규격(포인트리 호환 등)과 짝이어야 한다.
    if (op === 'updatePartner' && viewer?.role === 'admin') {
      const current = db.partners.find(item => item.id === String(payload.partnerId ?? ''));
      if (current) {
        const nextFlow = ['push', 'pull', 'call'].includes(payload.flow) ? payload.flow : current.flow;
        const nextCallable = callable(adapters[String(payload.adapter ?? current.adapter ?? 'standard')] ?? adapters.standard);
        if ((nextFlow === 'call') !== nextCallable) return json(response, 400, { error: nextFlow === 'call' ? "연동 방식 '웹하드 호출'은 호출 방식 연동 규격(예: 포인트리 호환 규격)과 함께 골라야 합니다." : "이 연동 규격은 연동 방식 '웹하드 호출'에서만 쓸 수 있습니다. 연동 방식을 함께 바꿔 주세요." });
      }
    }
    // 웹하드 비밀번호 확인에 여러 번 실패하면 잠시 막는다 (우리 서버를 거친 비밀번호 대입 방지).
    if (viewer && callOps.has(op) && limited('callpw:' + viewer.id, 5)) return json(response, 429, { error: '웹하드 아이디·비밀번호 확인에 여러 번 실패했습니다. 10분 뒤 다시 시도해 주세요.' });
    // 조회·신청은 한 번마다 웹하드 서버를 부르므로 회원당 10분에 30번까지만 받는다.
    // 연결 테스트는 실제 웹하드를 부르므로 관리자당 10분에 10번까지
    if (viewer && op === 'probePartner') { if (limited('probe:' + viewer.id, 10)) return json(response, 429, { error: '연결 테스트는 10분에 10번까지 할 수 있습니다. 잠시 뒤 다시 시도해 주세요.' }); failed('probe:' + viewer.id); }
    if (viewer && callOps.has(op)) { if (limited('callrate:' + viewer.id, 30)) return json(response, 429, { error: '요청이 너무 많습니다. 10분 뒤 다시 시도해 주세요.' }); failed('callrate:' + viewer.id); }
    // 이체 재시도 전에 지급대행사에 실제 송금 여부를 먼저 조회한다 (응답 없음 → 실제로는 송금된 경우 이중 송금 방지).
    let payoutCheck;
    if (op === 'retryPayout' && viewer?.role === 'admin' && payout?.live) {
      const target = db.transactions.find(item => item.id === String(payload.id ?? '') && item.type === 'withdrawal');
      try { payoutCheck = await payout.status({ transferId: target ? S.payoutTransferId(target) : String(payload.id ?? '') }); }
      catch (error) { payoutCheck = { state: 'unknown', error: error.message }; }
    }
    // [지금 백업 올리기]: 외부 저장소에 올린 결과를 기능에 넘겨 감사 기록에 남긴다 (2단계 인증을 켠 최고 관리자만)
    let backupRun;
    if (op === 'backupNow' && viewer?.role === 'admin' && (demo || viewer.totp?.enabled || db.settings?.requireStaffTotp === false)) backupRun = remoteBackup ? await uploadBackup({ force: true }) : null;
    const socialBefore = op === 'deleteAccount' && viewer?.social ? { ...viewer.social } : null; // 탈퇴하면 지워지므로 미리 보관
    db.session = null;
    backup = JSON.stringify(db); // 처리 중 오류가 나면 이 시점으로 되돌린다 (백업~저장 사이에 await가 없어 다른 요청과 섞이지 않음)
    let result;
    try { result = dispatch(db, viewer?.id ?? null, op, payload, { demo, takeSocial, payoutCheck, backupRun, coupon: couponLive, couponSkus: S.supplierSkus(db, connectors.skus), emailVerify: emailVerifyOn(), pg: pg ? pgCheckout : null, pgCancel: !!pg, callLive, client: { ip: who, ua: request.headers['user-agent'] ?? '' } }); }
    catch (error) {
      if (op === 'login') for (const key of loginKeys) failed(key, key.startsWith('login-email') ? 15 * 60000 : 10 * 60000);
      if (codeOps.includes(op)) failed(`code:${who}`);
      if (viewer && secretOps[op]) failed(`secret:${viewer.id}`);
      throw error;
    }
    if (viewer && secretOps[op]) attempts.delete(`secret:${viewer.id}`);
    const headers = {};
    let next = viewer;
    // 화면에 돌려줄 계정은 처리 후의 최신 데이터에서 다시 찾는다.
    if (viewer) next = S.account(db, viewer.id) ?? null;
    if (spec?.auth && db.session?.accountId) {
      // 이메일 소유가 확인되지 않았던 계정을 소셜 로그인으로 넘겨받은 경우: 그 계정에 남아 있던 로그인을 모두 끊는다.
      if (db.session.revokeOthers) revokeSessions(db.session.accountId);
      headers['Set-Cookie'] = startSession(db.session.accountId, payload.remember !== false);
      next = S.account(db, db.session.accountId);
      attempts.delete(loginKeys[0]);
    }
    if (op === 'signup') failed('signup:' + who, 3600000);
    if (op === 'logout') { headers['Set-Cookie'] = endSession(request); next = null; }
    // 다른 기기 모두 로그아웃: 지금 쓰는 기기의 로그인만 남긴다.
    if (op === 'logoutOthers' && viewer) result = { count: revokeSessions(viewer.id, cookies(request).sp_sid) };
    // 비밀번호가 바뀌거나 계정이 정지·탈퇴되면 다른 기기의 로그인을 끊는다.
    if (sessionOps[op]) {
      if (op === 'changePassword') revokeSessions(viewer.id, cookies(request).sp_sid);
      if (op === 'resetPassword') revokeSessions(payload.id);
      if ((op === 'setStaffStatus' || op === 'setMemberStatus') && payload.status === 'suspended') revokeSessions(payload.id ?? payload.userId);
      if (op === 'resetWithToken' && result?.id) revokeSessions(result.id);
      if (op === 'deleteAccount') { revokeSessions(viewer.id); headers['Set-Cookie'] = cookie('sp_sid', '', 0); next = null; if (socialBefore?.kakao) unlinkKakao(socialBefore.kakao); }
    }
    if (op === 'requestReset') failed('reset:' + who, 3600000);
    if (op === 'resetDemo') { sessions = viewer ? Object.fromEntries(Object.entries(sessions).filter(([, s]) => s.accountId === viewer.id)) : {}; persistSessions(); }
    persist(); // 외부 전송(메일 등)을 기다리기 전에 먼저 저장한다
    backup = ''; // 저장을 마쳤으므로 이후 오류가 나도 되돌리지 않는다 (기다리는 동안 다른 요청이 저장한 변경 보호)
    if (callOps.has(op) && viewer && result?.calling) {
      // 호출 방식 웹하드: 웹하드 응답을 기다렸다가 결과(연결·잔액·적립 또는 거절 사유)를 회원에게 바로 알린다.
      const out = await runCall(op, viewer.id, payload, result);
      persist();
      if (db.webhooks?.some(item => item.status === 'queued')) setImmediate(deliverWebhooks);
      if (out.error) {
        if (dupKey) recent.delete(dupKey);
        return json(response, out.status ?? 400, { error: out.error, state: view(next) }, headers);
      }
      result = out.result;
    }
    if (op === 'probePartner' && viewer && result?.calling) {
      // 연결 테스트: 웹하드를 실제로 불러 단계별 결과를 돌려준다 (포인트는 움직이지 않는다).
      result = (await runProbe(payload, result)).result;
      persist();
    }
    if (op === 'setBank' && viewer) {
      // 1원 송금 결과를 기다렸다가 회원에게 바로 알린다. 업체가 거절하면 인증 요청을 닫는다.
      const request = S.account(db, viewer.id)?.bankRequest;
      if (request) {
        const sent = await requestBankTransfer(S.account(db, viewer.id), { ...request });
        const latest = S.account(db, viewer.id);
        const same = latest?.bankRequest?.requestedAt === request.requestedAt;
        if (sent.refused && same) {
          delete latest.bankRequest;
          persist();
          if (dupKey) recent.delete(dupKey); // 정보를 고쳐 바로 다시 등록할 수 있게
          return json(response, 400, { error: `계좌를 확인하지 못해 1원을 보내지 못했습니다${sent.message ? ` (${sent.message})` : ''}. 은행·계좌번호·예금주 실명을 확인한 뒤 다시 등록해 주세요.`, state: view(next) }, headers);
        }
        if (sent.delayed && same) latest.bankRequest.delayed = true;
        persist();
        if (sent.delayed && result && typeof result === 'object') result = { ...result, delayed: true };
      }
    }
    if (op === 'cancelCharge' && pg && result?.pg?.paymentKey && result.status === 'canceled') {
      const outcome = await cancelPgPayment(result.id, payload.reason);
      if (outcome.error) return json(response, outcome.status, { error: outcome.error, state: view(next) }, headers);
      result = db.transactions.find(item => item.id === result.id);
    }
    if (op === 'requestReset') {
      const link = result ? `${publicUrl}/#reset/${result.token}` : '';
      // 메일 발송은 기다리지 않는다: 가입된 이메일일 때만 응답이 늦어지면 응답 시간으로 가입 여부를 알 수 있다.
      if (result) deliverResetMail(result.account, link).catch(error => console.error('[mail] 재설정 메일 처리 오류:', error.message));
      result = { sent: true, ...(demo && link ? { link } : {}) };
    }
    if (op === 'requestEmailVerify' && viewer) {
      failed('verify:' + who, 3600000);
      const link = await deliverVerifyMail(S.account(db, viewer.id), result.token);
      result = { sent: true, ...(demo ? { link } : {}) }; // 운영에서는 링크를 메일로만 보낸다
    }
    if (op === 'signup' && result?.id && !demo && env.MAIL_WEBHOOK_URL) {
      // 이메일 가입 직후 인증 메일을 자동으로 보낸다
      try { const issued = S.requestEmailVerify(db, result.id); persist(); deliverVerifyMail(issued.account, issued.token); } catch {}
    }
    if (db.webhooks?.some(item => item.status === 'queued')) setImmediate(deliverWebhooks);
    if (db.mailQueue?.length) setImmediate(deliverMails);
    schedulePayouts();
    scheduleMockConfirms();
    const plain = typeof result === 'string' && ['resetPassword', 'regenerateKey'].includes(op) ? result : ['requestReset', 'requestEmailVerify'].includes(op) ? result : clean(result, (next ?? viewer)?.role);
    return json(response, 200, { result: plain, state: view(next) }, headers);
  } catch (error) {
    if (dupKey) recent.delete(dupKey);
    if (backup) {
      if (error.keep) persist(); // 인증번호 오입력 횟수처럼 실패해도 남겨야 하는 변경
      else db = JSON.parse(backup);
    }
    db.session = null;
    const status = error.status ?? 500;
    const known = error instanceof S.AppError || status < 500;
    if (!known) console.error(error);
    return json(response, status, { error: known ? error.message : '서버 오류가 발생했습니다.', ...(error.need ? { need: error.need } : {}) });
  }
}

// ───────── 정적 파일 ─────────
const rootFiles = new Set(['/index.html', '/styles.css', '/views/palette.css', '/views/themes.css', '/app.js', '/catalog.js', '/state.js', '/actions.js']);
const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2',
};
// 공유 서비스는 자바스크립트를 실행하지 않으므로 최초 HTML에 테마별 메타 정보를 담는다.
// 주소에 지정한 테마는 미리보기 전용이다. 요청의 Host·임의 쿼리를 카드에 복사하지 않는다.
const shareBase = new URL(publicUrl);
shareBase.username = shareBase.password = shareBase.search = shareBase.hash = '';
if (!shareBase.pathname.endsWith('/')) shareBase.pathname += '/';
function indexPage(file, url) {
  const preview = findTheme(url.searchParams.get('theme'));
  const theme = preview ?? findTheme(db.settings.appearance.theme);
  const original = theme.id === 'original';
  const base = `theme-${theme.id}`;
  const image = new URL('assets/' + (original ? 'share-card-social-v3.jpg' : base + '-share.jpg'), shareBase);
  const canonical = new URL(shareBase);
  if (preview) canonical.searchParams.set('theme', theme.id);
  const meta = { 'og:url': canonical.href, 'og:image': image.href, 'twitter:image': image.href };
  if (!original) {
    for (const key of ['og', 'twitter']) {
      meta[key + ':title'] = `스마일 포인트 · ${theme.slogan}`;
      meta[key + ':description'] = `${theme.slogan} 웹하드 포인트 교환부터 계좌 출금과 쿠폰 쇼핑까지 스마일 포인트에서.`;
      meta[key + ':image:alt'] = `스마일 포인트 · ${theme.name} · ${theme.slogan}`;
    }
  }
  let html = readFileSync(file, 'utf8').replace(/(<meta (?:name|property)="([^"]+)" content=")[^"]*/g,
    (tag, start, key) => Object.hasOwn(meta, key) ? start + escape(meta[key]) : tag);
  if (!original) {
    html = html
      .replace('./assets/smile-coin-v1.svg', `./assets/${base}.svg`)
      .replace(/<link rel="icon" href="\.\/assets\/smile-coin-32\.png"[^>]*>/, '')
      .replace('./assets/smile-coin-touch.png', `./assets/${base}-touch.png`);
  }
  // 압축 캐시는 등록된 테마별로만 구분해 쿼리 개수에 따라 커지지 않게 한다.
  return { key: (preview ? 'preview-' : '') + theme.id, body: Buffer.from(html) };
}
function serveStatic(request, response, path, url) {
  if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
  if (path === '/') path = '/index.html';
  const permitted = rootFiles.has(path) || /^\/views\/[a-z]+\.js$/.test(path) || /^\/assets\/[a-z0-9][a-z0-9-]*\.(svg|jpg|webp|png|woff2)$/.test(path);
  const file = join(root, path.slice(1));
  if (!permitted || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...securityHeaders }).end('페이지를 찾을 수 없습니다.');
    return;
  }
  const info = statSync(file);
  const type = contentTypes[extname(file)] || 'application/octet-stream';
  // 캐시: 버전(?v=)이 붙은 파일은 1년, 이미지는 7일, 나머지(index.html·버전 없는 모듈)는 매번 확인
  const page = path === '/index.html' ? indexPage(file, url) : null;
  const cache = !page && /^\?v=[\w.-]+$/.test(url.search) ? 'public, max-age=31536000, immutable'
    : path.startsWith('/assets/') ? 'public, max-age=604800' : 'no-cache';
  const etag = page ? `"${createHash('sha256').update(page.body).digest('base64url')}"` : `"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
  const base = { 'Content-Type': type, 'Cache-Control': cache, ETag: etag, Vary: 'Accept-Encoding', ...securityHeaders };
  if (request.headers['if-none-match'] === etag) { response.writeHead(304, base).end(); return; }
  // 글자 파일(html·css·js·svg)은 brotli 또는 gzip으로 압축해 보낸다 (파일이 바뀔 때까지 메모리에 보관)
  const accept = String(request.headers['accept-encoding'] ?? '');
  const encoding = /\b(text|svg)/.test(type) && info.size > 1024 ? (/\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : '') : '';
  if (encoding) {
    const body = compressed(file, info, encoding, page);
    response.writeHead(200, { ...base, 'Content-Encoding': encoding, 'Content-Length': body.length });
    response.end(request.method === 'HEAD' ? undefined : body);
    return;
  }
  response.writeHead(200, { ...base, 'Content-Length': page?.body.length ?? info.size });
  if (request.method === 'HEAD' || page) response.end(request.method === 'HEAD' ? undefined : page.body);
  else createReadStream(file).on('error', () => response.destroy()).pipe(response);
}
const compressCache = new Map();
function compressed(file, info, encoding, page) {
  const key = `${file}:${encoding}:${page?.key ?? ''}`;
  const hit = compressCache.get(key);
  if (hit && hit.mtime === info.mtimeMs && hit.size === info.size) return hit.body;
  const raw = page?.body ?? readFileSync(file);
  const body = encoding === 'br' ? brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9 } }) : gzipSync(raw, { level: 9 });
  compressCache.set(key, { mtime: info.mtimeMs, size: info.size, body });
  return body;
}

const server = createServer(async (request, response) => {
  // 본문이 너무 커서 읽기를 멈춘 요청은 응답을 보낸 뒤 연결을 끊는다.
  response.on('finish', () => { if (request.overflow) request.destroy(); });
  let url, path;
  try { url = new URL(request.url, 'http://localhost'); path = decodeURIComponent(url.pathname); } catch { response.writeHead(400).end(); return; }
  try {
    if (url.pathname === '/api/v1/dec' || url.pathname === '/bender/dec_data.php') return handleDecode(request, response, url);
    if (url.pathname.startsWith('/api/v1/')) return await handlePartnerApi(request, response, url);
    if (url.pathname === '/api/payout/webhook') return await handlePayoutWebhook(request, response);
    if (url.pathname.startsWith('/api/')) return await handleApi(request, response, url);
    if (url.pathname.startsWith('/auth/')) return await handleOAuth(request, response, url);
    if (url.pathname.startsWith('/pay/')) return await handlePg(request, response, url);
    serveStatic(request, response, path, url);
  } catch (error) {
    // 요청이 너무 큰 경우 등 알려진 오류는 그 상태 코드로 답한다.
    const known = error instanceof S.AppError && error.status >= 400 && error.status < 500;
    if (!known) console.error(error);
    if (!response.headersSent) json(response, known ? error.status : 500, { error: known ? error.message : '서버 오류가 발생했습니다.' });
  }
});
server.on('error', error => { console.error(`서버를 시작할 수 없습니다. ${error.message}`); process.exitCode = 1; });
server.listen(port, host, () => {
  booted = true;
  console.log(`스마일 포인트 서버 http://localhost:${server.address().port}/`);
  console.log(`  데이터: ${dbFile}`);
  console.log(`  데모 모드: ${demo ? '켜짐 (테스트 계정 로그인 가능)' : '꺼짐 (운영 모드)'}`);
  console.log(`  소셜 로그인: ${Object.entries(oauth).map(([k, v]) => `${k}=${v ? '연동' : '미설정'}`).join(', ')}`);
  console.log(`  출금 지급: ${payout ? payout.name + (payout.live ? ' (API 연동)' : ' (데모)') : '수동 지급 (지급대행 미설정)'}`);
  console.log(`  카드 충전: ${pg ? `${pg.name} (${pg.modeLabel})` : demo ? '모의 결제 (데모)' : '미설정 — 충전 불가'} · 메일: ${env.MAIL_WEBHOOK_URL ? '연동' : '미설정'} · 1원 인증: ${env.BANK_VERIFY_URL ? '연동' : '운영팀 승인'} · 쿠폰 공급사: ${couponLive ? '연동' : demo ? '모의 발행 (데모)' : '미설정 — 구매 불가'} · 알림톡: ${connectors.alimtalk ? '연동' : '미설정'}`);
  if (!demo && couponLive && !Object.keys(S.supplierSkus(db, connectors.skus)).length) console.warn('[연동 점검] 쿠폰 공급사: 공급사 상품 코드가 연결된 상품이 없습니다. 최고 관리자 > 상품 관리에서 상품마다 공급사 상품 코드를 넣어 주세요.');
  if (customAdapters.length) console.log(`  웹하드 연동 어댑터: 표준 + ${customAdapters.join(', ')}`);
  for (const partner of db.partners) if (partner.adapter && !adapters[partner.adapter]) console.warn(`[연동 점검] ${partner.name}: 연동 규격 '${partner.adapter}' 어댑터 파일이 없어 표준 규격으로 동작합니다.`);
  for (const partner of db.partners) {
    if (partner.flow !== 'call' || demo) continue;
    if (!callable(adapterFor(partner))) configWarnings.push(`${partner.name}: 연동 방식이 '웹하드 호출'인데 연동 규격이 호출 방식이 아닙니다. 제휴사 정책 수정에서 연동 규격을 다시 골라 주세요.`);
    else if (!partner.callUrl) configWarnings.push(`${partner.name}: 웹하드 호출 주소가 없어 계정 연결·전환 신청을 할 수 없습니다.`);
    else if (partner.callUrl.startsWith('http://')) configWarnings.push(`${partner.name}: 웹하드 호출 주소가 http입니다. 전환 금액과 호출 내용이 암호화되지 않은 채 전달됩니다. 웹하드에 https 주소를 요청해 주세요.`);
    if (!partner.ip && env.ENFORCE_PARTNER_IP !== 'off') configWarnings.push(`${partner.name}: 허용 IP가 없어 디코딩 주소(/api/v1/dec)가 응답하지 않습니다. 웹하드 서버 IP를 등록해 주세요.`);
  }
  console.log(`  백업: 서버 안 ${backupKeep}일 보관${remoteBackup ? ` · 외부 ${remoteBackup.name}${remoteBackup.encrypted ? ' (암호화)' : ' (암호화 안 함)'}` : ' · 외부 백업 미설정'}`);
  if (remoteBackup && !remoteBackup.encrypted) configWarnings.push('외부 백업: BACKUP_ENCRYPTION_KEY가 없어 개인정보가 든 백업을 암호화하지 않고 올립니다. 키를 넣어 주세요.');
  if (!demo && !remoteBackup) configWarnings.push('외부 백업이 설정되지 않았습니다. 서버 디스크가 고장 나면 백업도 함께 잃습니다. BACKUP_S3_* 설정을 넣어 주세요 (.env.example 참고).');
  uploadBackup().catch(() => {});
  for (const text of configWarnings) console.warn('[연동 점검] ' + text);
});
// 종료 신호(배포·재시작)를 받으면 새 요청을 받지 않고, 처리 중인 요청을 마친 뒤 저장하고 끝낸다.
let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`${signal} 수신: 처리 중인 요청을 마치고 종료합니다.`);
  const done = () => { try { persist(); } catch (error) { console.error('[종료] 저장 실패:', error.message); } process.exit(0); };
  server.close(done);
  server.closeIdleConnections?.();
  setTimeout(done, 8000).unref(); // 외부 응답을 기다리는 요청이 있어도 8초 뒤에는 저장하고 끝낸다
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
// 기다리지 않는 외부 호출(메일·연결 끊기 등)의 실패로 서버가 멈추지 않게 기록만 남긴다.
process.on('unhandledRejection', error => console.error('[처리되지 않은 오류]', error));

function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
