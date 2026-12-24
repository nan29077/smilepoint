// 잘못된 형식 입력 점검 (npm run fuzz:input)
// 모든 기능(화면 API · 제휴사 서버 API · 공급사 커넥터 · 지급대행/PG 결과)에 이상한 값을 넣어 본다:
//   자료형이 다른 값(배열·객체·불리언·null), 극단적인 숫자(음수·소수·1e308·2^53), 특수 문자열('NaN'·전각 숫자·긴 글자·스크립트·__proto__ 등).
// 매 요청 뒤 확인하는 것:
//   - 정해진 오류(AppError)가 아닌 오류가 나지 않는다 (서버에서는 500 '서버 오류'가 된다)
//   - 원장·설정에 NaN·Infinity·소수·음수가 들어가지 않는다, 원장 점검에 문제가 생기지 않는다
//   - 회원·웹하드 관리자·최고 관리자 화면 데이터(스냅샷)를 만들 수 있다
// 실패한 요청은 서버와 같이 되돌린다.
//   실행: node tools/type-fuzz.mjs [시드=1] [단계=20000]
import { pathToFileURL } from 'node:url';
import { dispatch, ops as baseOps, sanitizeInput } from '../actions.js';
import { finishJob } from '../provider-jobs.mjs';
import * as S from '../state.js';

export function runTypeFuzz(seed0 = 1, steps = 20000) {
const ops = { ...baseOps };
let r = seed0 >>> 0 || 1;
const rand = () => { r ^= r << 13; r >>>= 0; r ^= r >>> 17; r ^= r << 5; r >>>= 0; return r / 4294967296; };
const pick = list => list[Math.floor(rand() * list.length)];

const KEYS = ['email', 'password', 'otp', 'id', 'provider', 'token', 'terms', 'privacy', 'age', 'marketing', 'partnerId', 'amount', 'method', 'loginId', 'code', 'transferId', 'productId', 'quantity', 'used', 'reason', 'message',
  'name', 'phone', 'notify', 'before', 'after', 'photo', 'status', 'ids', 'url', 'date', 'member', 'source', 'points', 'memo', 'from', 'userId', 'text', 'outcome', 'note', 'withdraw', 'gift', 'reply', 'active',
  'bank', 'number', 'holder', 'category', 'transaction', 'confirm', 'count', 'divisor', 'min', 'dailyLimit', 'reviewOver', 'creditLimit', 'ip', 'flow', 'demoAutoApprove', 'autoApprove', 'adapter', 'callUrl', 'feeRate',
  'webhook', 'signedRequests', 'replyDecision', 'settleCycle', 'settleDays', 'max', 'cost', 'stock', 'supplyPrice', 'sku', 'theme', 'title', 'body', 'pinned', 'role', 'rate', 'until', 'firstOnly', 'partner', 'brand', 'type', 'approval',
  'referral', 'remember', 'expires', 'withdrawFeeRate', 'withdrawalMinimum', 'maintenance', 'giftFeeRate', 'giftMinimum', 'dailyGiftLimit', 'signupBonus', 'referralBonus', 'attendancePoints', 'attendanceBonus',
  'dailyWithdrawLimit', 'payoutMode', 'payoutAutoLimit', 'withdrawHoldHours', 'requireStaffTotp', 'bonusMinExchange', 'chargeMinimum', 'chargeMaximum', 'dailyChargeLimit', 'business', 'mockWebhardBalance', 'banner', 'referralMonthlyLimit'];

const WEIRD = [null, true, false, [], {}, [1, 2], ['a'], { a: 1 }, -1, 0, 1, 0.5, 1.5, -0.1, 1e21, 1e308, -1e308, 2 ** 53, 2 ** 53 + 2, 999999999999, '', ' ', '0', '-1', '1.5', '1e5', '0x10', 'NaN', 'Infinity', '-Infinity', '１０００', '1,000', ' 1000 ',
  'a'.repeat(3000), '<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', '__proto__', 'constructor', 'toString', 'hasOwnProperty', '\u0000', '😀'.repeat(10), '가'.repeat(300), 'null', 'undefined', 'true', '../../etc/passwd',
  'http://127.0.0.1/', 'https://example.com/hook', 'javascript:alert(1)', '2026-13-45', '2026-12-01', '0000-00-00', 'user@smilepoint.kr', 'a@b', 'x'.repeat(250) + '@a.kr', { toString: 1 }, { length: 5 }, [[[]]], [null], 1000, 5000, 10000, 50000, 100000, '1000', '10000'];

function freshWorld() {
  const state = S.normalize(S.freshState(), false);
  state.settings.requireStaffTotp = false;
  return state;
}
let state = freshWorld();
const options = { demo: false, coupon: true, couponSkus: Object.fromEntries(state.products.map(p => [p.id, 'SKU-' + p.id])), emailVerify: false, pg: null, pgCancel: false, callLive: () => false };
const demoOptions = { ...options, demo: true };

// 그럴듯한 값: 실제 데이터에서 뽑는다
let curOp = '', curActor = null;
const idFor = () => {
  const tx = state.transactions, of = (type, ...st) => pick(tx.filter(t => t.type === type && (!st.length || st.includes(t.status))))?.id;
  const me = curActor;
  switch (curOp) {
    case 'loginAs': return pick(['u1', 'p1', 'a1']);
    case 'closeCharge': case 'cancelCharge': case 'pg:complete': case 'pg:fail': return of('charge', 'pending', 'complete') ?? of('charge');
    case 'revealCoupon': case 'setCouponUsed': case 'cancelCoupon': case 'resolveCoupon': case 'job:voucher': case 'job:alimtalk': return pick(tx.filter(t => t.type === 'coupon' && (rand() < .5 || t.userId === me)))?.id;
    case 'cancel': return pick(tx.filter(t => t.userId === me && t.status === 'pending'))?.id ?? of('withdrawal');
    case 'review': case 'api:update': return pick(tx.filter(t => ['withdrawal', 'exchange'].includes(t.type) && ['pending', 'processing'].includes(t.status)))?.id ?? of('withdrawal');
    case 'reverseExchange': case 'api:reverse': return of('exchange', 'complete');
    case 'approveConfirm': case 'rejectConfirm': case 'resendConfirm': case 'api:approveConfirm': case 'api:rejectConfirm': return pick((state.confirmations ?? []).filter(c => c.status === 'pending' || rand() < .2))?.id;
    case 'markStatementPaid': case 'cancelStatement': case 'ackStatement': case 'disputeStatement': case 'api:ack': case 'api:dispute': return pick(state.statements ?? [])?.id;
    case 'deleteMemo': return pick(state.memos ?? [])?.id;
    case 'retryPayout': case 'refundPayout': case 'completePayout': case 'resolvePayout': case 'payoutAccount': case 'payout:result': return of('withdrawal', 'processing') ?? of('withdrawal');
    case 'resolveCallAttempt': case 'call:finish': return pick(state.callAttempts ?? [])?.id;
    case 'toggleAnnouncement': return pick(state.announcements ?? [])?.id;
    case 'replyTicket': return pick(state.tickets ?? [])?.id;
    case 'setEventActive': return pick(state.events ?? [])?.id;
    case 'setStaffStatus': case 'resetPassword': return pick(state.accounts.filter(a => a.role !== 'user' || curOp === 'resetPassword'))?.id;
    default: return pick(tx)?.id;
  }
};
function plausible(key) {
  const tx = state.transactions, accts = state.accounts;
  switch (key) {
    case 'id': if (rand() < .85) return idFor();
      return pick([pick(tx)?.id, pick(accts)?.id, pick(state.confirmations ?? [{}])?.id, pick(state.statements ?? [{}])?.id, pick(state.tickets ?? [{}])?.id, pick(state.events ?? [{}])?.id, pick(state.announcements ?? [{}])?.id, pick(state.callAttempts ?? [{}])?.id, pick(state.memos ?? [{}])?.id]);
    case 'ids': return curOp === 'approveConfirms' ? (state.confirmations ?? []).filter(c => c.status === 'pending').slice(0, 3).map(c => c.id) : tx.filter(t => ['withdrawal', 'exchange'].includes(t.type) && t.status === 'pending').slice(0, 3).map(t => t.id);
    case 'userId': return rand() < .85 ? pick(accts.filter(a => a.role === 'user')).id : pick(accts).id;
    case 'partnerId': case 'partner': return pick(state.partners).id;
    case 'productId': return pick(state.products).id;
    case 'amount': case 'points': case 'source': return pick([1000, 2000, 4000, 5000, 10000, 10000, 20000, 30000, 1, 999, 100000, 1000000, -5000]);
    case 'quantity': return pick([1, 2, 5, 10, 99]);
    case 'status': return ['setMemberStatus', 'setStaffStatus'].includes(curOp) ? pick(['active', 'suspended']) : pick(['complete', 'complete', 'rejected', 'canceled', 'pending', 'processing', 'held']);
    case 'email': return curOp === 'signup' ? 'new' + Math.floor(rand() * 1e6) + '@example.com' : pick(accts).email;
    case 'password': case 'before': return 'smile1234';
    case 'after': return 'Abcd1234!x';
    case 'phone': return '010-1234-5678';
    case 'provider': return pick(['kakao', 'naver', 'google', 'apple']);
    case 'theme': return pick(['original', 'blue', 'candy']);
    case 'photo': return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    case 'transferId': return curOp.endsWith('transferIn') || curOp === 'partnerTransfer' ? 'TF-' + Math.floor(rand() * 1e6) : pick(tx.filter(t => t.transferId && (t.status === 'held' || rand() < .3)))?.transferId ?? 'T-1';
    case 'member': case 'loginId': { const links = accts.flatMap(a => Object.values(a.links ?? {})).filter(l => l?.loginId); return rand() < .7 && links.length ? pick(links).loginId : pick(['green_user', 'tester01', 'abc123']); }
    case 'outcome': return pick(['paid', 'unpaid', 'deducted', 'not_deducted', 'issued', 'refund']);
    case 'from': case 'date': case 'until': return pick([S.kstDay(), '2026-12-01', '2026-11-16', '2027-01-31']);
    case 'reason': case 'note': case 'text': case 'message': case 'reply': case 'memo': case 'title': case 'body': case 'name': return pick(['테스트 사유입니다', '확인 완료', 'ok']);
    case 'bank': return '국민은행';
    case 'number': return '12345678901234';
    case 'holder': return '김스마일';
    case 'code': return pick(['123456', '000000']);
    case 'method': return pick(['card', 'easy', 'transfer']);
    case 'flow': return pick(['push', 'pull', 'call']);
    case 'adapter': return pick(['standard', 'pointree']);
    case 'role': return pick(['admin', 'partner']);
    case 'category': return pick(['카페', '기타', '포인트 교환']);
    case 'terms': case 'privacy': case 'age': case 'used': case 'active': return true;
    case 'confirm': return '탈퇴합니다';
    case 'rate': case 'feeRate': case 'withdraw': case 'gift': case 'withdrawFeeRate': case 'giftFeeRate': return pick([0, 1, 2.2, 5.5, 30, 50]);
    case 'divisor': return pick([1, 2, 4]);
    case 'min': return pick([1000, 2000]);
    case 'cost': case 'stock': case 'supplyPrice': return pick([0, 10, 4500, 100]);
    case 'callUrl': case 'url': case 'webhook': return 'https://wh.example.com/point.php';
    default: return undefined;
  }
}

function bad(value, path = '') {
  if (typeof value === 'number') return Number.isFinite(value) ? null : path;
  if (Array.isArray(value)) { for (let i = 0; i < value.length; i++) { const hit = bad(value[i], path + '[' + i + ']'); if (hit) return hit; } return null; }
  if (value && typeof value === 'object') { for (const key of Object.keys(value)) { const hit = bad(value[key], path + '.' + key); if (hit) return hit; } }
  return null;
}
const moneyKeys = ['points', 'source', 'fee', 'net'];
function badMoney() {
  for (const row of state.transactions) for (const key of moneyKeys) if (key in row && row[key] != null && !(Number.isInteger(row[key]))) return `${row.id}.${key}=${row[key]} (${row.type})`;
  for (const row of state.transactions) if (row.type !== 'adjust' && typeof row.points === 'number' && row.points < 0) return `${row.id}.points<0 (${row.type})`;
  for (const a of state.accounts) if (a.role === 'user') {
    const b = S.balances(state, a.id);
    for (const [k, v] of Object.entries(b)) if (typeof v === 'number' && (!Number.isInteger(v))) return `balances(${a.id}).${k}=${v}`;
  }
  for (const p of state.products) if (!Number.isInteger(p.stock) || p.stock < 0 || !Number.isInteger(p.cost) || p.cost < 0) return `product ${p.id} stock=${p.stock} cost=${p.cost}`;
  for (const p of state.partners) for (const k of ['divisor', 'min', 'dailyLimit', 'reviewOver', 'creditLimit', 'feeRate', 'max']) if (k in p && p[k] != null && (typeof p[k] !== 'number' || !Number.isFinite(p[k]) || p[k] < 0)) return `partner ${p.id}.${k}=${JSON.stringify(p[k])}`;
  for (const [k, v] of Object.entries(state.settings)) if (typeof v === 'number' && (!Number.isFinite(v) || v < 0)) return `settings.${k}=${v}`;
  return null;
}

// 제휴사 서버 API·커넥터·지급대행 통지가 부르는 기능 (server.mjs handlePartnerApi 등과 같은 인자)
const extra = {
  'api:transferIn': (s, p) => S.transferIn(s, p.partnerId, p),
  'api:cancelTransfer': (s, p) => S.cancelTransfer(s, S.apiActor(p.partnerId), String(p.transferId ?? ''), p.reason ?? '', p.partnerId),
  'api:approveConfirm': (s, p) => S.approveConfirm(s, S.apiActor(p.partnerId), String(p.id ?? '')),
  'api:rejectConfirm': (s, p) => S.rejectConfirm(s, S.apiActor(p.partnerId), String(p.id ?? ''), p.reason ?? ''),
  'api:update': (s, p) => S.update(s, S.apiActor(p.partnerId), p.id, p.status === 'complete' ? 'complete' : 'rejected', p.reason ?? ''),
  'api:reverse': (s, p) => S.reverseExchange(s, S.apiActor(p.partnerId), p.id, p.reason ?? ''),
  'api:ack': (s, p) => S.ackStatement(s, S.apiActor(p.partnerId), p.id),
  'api:dispute': (s, p) => S.disputeStatement(s, S.apiActor(p.partnerId), p.id, p.message ?? p.reason ?? ''),
  'api:settlement': (s, p) => S.confirmSettlement(s, p.partnerId, p.date, p, 'partner-api'),
  'job:voucher': (s, p) => finishJob(s, 'voucher', { id: p.id, operation: p.method === 'card' ? 'issue' : p.method === 'easy' ? 'cancel' : p.method, result: p.outcome === 'issued' ? 'issued' : p.outcome === 'refund' ? 'not_issued' : p.outcome === 'paid' ? 'canceled' : p.outcome, code: p.code, expires: p.until }),
  'job:alimtalk': (s, p) => finishJob(s, 'alimtalk', { id: p.id, operation: p.method, result: p.outcome }),
  'payout:result': (s, p) => S.payoutResult(s, p.id, { ok: !!p.active, ref: p.reason, provider: p.name, error: p.note }),
  'pg:complete': (s, p) => S.completeCharge(s, p.id, { ref: p.reason, provider: p.name }),
  'pg:fail': (s, p) => S.failCharge(s, p.id, p.reason),
  'call:finish': (s, p) => S.callExchangeFinish(s, p.id, { result: p.outcome === 'paid' ? 'ok' : p.outcome === 'unpaid' ? 'refused' : 'unknown', balance: p.amount, code: p.code, message: p.message, error: p.note }),
};
for (const [name, run] of Object.entries(extra)) ops[name] = { public: true, extra: true, run: (s, _, p) => run(s, p) };
const opNames = Object.keys(ops).filter(name => name !== 'resetDemo');
const found = new Map();
const report = (kind, op, payload, detail) => {
  const key = kind + ':' + op + ':' + String(detail).split('\n')[0].slice(0, 160);
  if (found.has(key)) { found.get(key).n++; return; }
  found.set(key, { n: 1, kind, op, payload: JSON.stringify(payload)?.slice(0, 400), detail: String(detail).slice(0, 1200) });
};
let okCount = 0, refused = 0; const per = {};
for (let step = 0; step < steps; step++) {
  if (step % 2500 === 2499) state = freshWorld();
  const op = pick(opNames);
  const spec = ops[op];
  // 요청자: 역할에 맞는 계정을 주로, 가끔 다른 역할·없는 계정
  const roleList = [].concat(spec.role ?? ['user', 'partner', 'admin']);
  const actors = state.accounts.filter(a => roleList.includes(a.role));
  const actor = spec.public && rand() < .5 ? null : rand() < .92 ? pick(actors)?.id : pick(state.accounts).id;
  const payload = {};
  const mode = rand();
  curOp = op; curActor = actor;
  if (mode < .1) { for (const key of KEYS) if (rand() < .5) payload[key] = pick(WEIRD); }   // 전부 이상한 값
  else {
    for (const key of KEYS) { const v = plausible(key); if (v !== undefined && v !== null) payload[key] = v; }
    const weirdCount = mode < .45 ? 0 : mode < .8 ? 1 : 3;   // 정상 / 한 값만 이상 / 몇 값 이상
    for (let i = 0; i < weirdCount; i++) payload[pick(KEYS)] = pick(WEIRD);
    if (rand() < .3) for (const key of pick([['ip'], ['settleCycle'], ['max'], ['business'], ['notify'], ['phone'], ['referral'], ['theme'], ['banner']])) delete payload[key];
  }
  const jsonPayload = JSON.parse(JSON.stringify(payload));
  const backup = JSON.stringify(state);
  let failed = null;
  try {
    const result = spec.extra ? spec.run(state, null, sanitizeInput(jsonPayload)) : dispatch(state, actor, op, jsonPayload, spec.demo ? demoOptions : options);
    JSON.stringify(result);
    okCount++; per[op] = (per[op] ?? 0) + 1;
  } catch (error) {
    failed = error;
    if (!(error instanceof S.AppError)) report('CRASH', op, jsonPayload, error.stack ?? error);
    else if (error.status >= 500 && error.status !== 503) report('5xx', op, jsonPayload, error.message);
    refused++;
    if (!error.keep) state = JSON.parse(backup);
  }
  state.session = null;
  // 성공한 요청 뒤: 숫자·원장 확인
  if (!failed) {
    const text = JSON.stringify(state);
    const nan = bad(state);
    if (nan) { report('NaN', op, jsonPayload, nan); state = JSON.parse(backup); continue; }
    if (text.length !== JSON.stringify(JSON.parse(text)).length) report('JSON', op, jsonPayload, 'roundtrip differs');
    const money = badMoney();
    if (money) { report('MONEY', op, jsonPayload, money); state = JSON.parse(backup); continue; }
    let check;
    try { check = S.ledgerCheck(state); } catch (error) { report('LEDGER-CRASH', op, jsonPayload, error.stack); state = JSON.parse(backup); continue; }
    const issues = check;
    if (issues.length) { report('LEDGER', op, jsonPayload, JSON.stringify(issues.slice(0, 3))); state = JSON.parse(backup); continue; }
    // 화면 데이터(스냅샷)도 만들어 본다
    try { for (const who of [null, 'u1', 'p1', 'a1']) { const viewer = who ? S.account(state, who) : null; if (who && viewer?.status !== 'active') continue; JSON.stringify(S.snapshot(state, viewer, { demo: false })); } }
    catch (error) { report('SNAPSHOT-CRASH', op, jsonPayload, error.stack); state = JSON.parse(backup); }
  }
}
return { seed: seed0, steps, ok: okCount, refused, per, found: [...found.values()] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = runTypeFuzz(Number(process.argv[2] ?? 1), Number(process.argv[3] ?? 20000));
  console.log(`시드 ${result.seed} · ${result.steps}단계 · 성공 ${result.ok} · 거절 ${result.refused} · 발견 ${result.found.length}종`);
  for (const item of result.found) console.log(`\n[${item.kind}] ${item.op} ×${item.n}\n  요청 값: ${item.payload}\n  ${item.detail}`);
  if (!result.found.length) console.log('형식이 잘못된 입력으로 생긴 오류·원장 이상 없음');
  process.exit(result.found.length ? 1 : 0);
}
