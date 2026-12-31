import { animals, announcementSeeds, bankCodes, banks, bonusWhen, grades, partnerSeeds, productSeeds, testPassword, ticketCategories } from './catalog.js';
import { appearance, findTheme } from './views/themes.js';

export const storageKey = 'smilepoint-demo-v2';
export const types = {
  exchange: '포인트 교환', withdrawal: '계좌 출금', coupon: '쿠폰 구매', attendance: '출석체크',
  reward: '이벤트 적립', adjust: '관리자 조정', gift_out: '포인트 선물', gift_in: '선물 받음', reversal: '교환 회수', charge: '포인트 충전',
};
// held: 웹하드에서 넘어왔지만 아직 확정 전(미확정) · confirming: 확정 요청 후 웹하드 사용 승인 대기
export const statuses = { pending: '처리 대기', processing: '이체 중', complete: '완료', rejected: '반려', canceled: '취소', held: '미확정', confirming: '승인 대기' };
export const chargeMethods = { card: '신용·체크카드', easy: '간편결제', transfer: '계좌이체' };
// 출금의 지급대행 이체 단계 (row.payout.status)
export const payoutLabels = { queued: '이체 요청 대기', sending: '지급대행 요청 중', sent: '이체 처리 중', checking: '지급 결과 확인 중', paid: '입금 완료', failed: '이체 실패' };
const credits = new Set(['exchange', 'attendance', 'reward', 'gift_in', 'charge']);
const day = 86400000;
// 출금 수수료: 출금 금액의 %(부가세 포함) · 최소 출금 금액 — 최고 관리자가 운영 설정에서 바꾼다.
const feeDefaults = { withdrawFeeRate: 5.5, withdrawalMinimum: 10000, gradeFeeDiscount: false, giftFeeRate: 0 };
// 포인트 충전(신용카드 등): 충전한 포인트는 쿠폰·상품권 구매에만 쓰고 현금으로 출금할 수 없다.
const chargeDefaults = { chargeEnabled: true, chargeMinimum: 1000, chargeMaximum: 500000, dailyChargeLimit: 1000000 };
// 쿠폰 공급가 기본값(데모): 판매 포인트의 92% (마진 약 8%)
export const defaultSupply = cost => Math.round(cost * 0.92 / 10) * 10;

// ───────── 공통 유틸 ─────────
// 날짜 형식기는 한 번만 만들어 다시 쓴다 (거래마다 새로 만들면 목록·집계·원장 점검이 거래 수에 비례해 크게 느려진다).
// 한국은 서머타임이 없어(1989년 이후) 9시간을 더한 날짜와 같다 — 형식기보다 훨씬 빨라 거래가 많아도 리포트가 바로 열린다.
export const kstDay = (value = new Date()) => new Date(new Date(value).getTime() + 9 * 3600000).toISOString().slice(0, 10);
export const hashPassword = text => {
  let h = 2166136261;
  for (const char of 'smilepoint:' + text) { h ^= char.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return 'fnv1a:' + h.toString(16);
};
// 서버에서는 scrypt 기반 해시로 교체한다 (server.mjs 참고).
export const security = {
  hash: text => hashPassword(text),
  tokenHash: text => hashPassword('token:' + text),
  token: () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join(''),
  verify: (text, stored) => !!stored && stored === hashPassword(text),
};
// extra.keep: 실패해도 변경(시도 횟수 등)을 저장한다 · extra.need: 화면이 추가 입력을 요청할 때 (예: 'otp', 'terms')
export class AppError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}
const fail = (message, status, extra) => { throw new AppError(message, status, extra); };
const int = value => Number.isSafeInteger(value) ? value : NaN;

// 보안 난수 (브라우저·Node 22 공통 Web Crypto). 편향 없이 문자를 고른다.
export function randomChars(alphabet, length) {
  const limit = 256 - (256 % alphabet.length);
  let out = '';
  while (out.length < length) {
    for (const byte of globalThis.crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte < limit) out += alphabet[byte % alphabet.length];
      if (out.length === length) break;
    }
  }
  return out;
}
export const randomDigits = length => randomChars('0123456789', length);
export const newApiKey = () => 'sp_live_' + randomChars('0123456789abcdef', 32);
// 웹훅 서명 전용 키 (API 키와 분리 — API 키가 바뀌거나 노출돼도 서명 키는 따로 관리)
export const newWebhookSecret = () => 'whsec_' + randomChars('0123456789abcdef', 40);
const clip = (value, max) => String(value ?? '').trim().slice(0, max);
function seeded(seed) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const code = (random, length = 12) => Array.from({ length }, () => Math.floor(random() * 10)).join('');

// 시각으로 만드는 id (제휴사·상품·운영진 등): 같은 밀리초에 둘을 만들어도 겹치지 않게 한다.
const timeId = (prefix, list) => { let stamp = Date.now(); while (list.some(item => item.id === prefix + stamp.toString(36))) stamp++; return prefix + stamp.toString(36); };
export function nextId(state, prefix = 'SP') {
  state.seq += 1;
  return prefix + '-' + state.seq;
}

// ───────── 초기 데이터 ─────────
export function freshState(now = new Date()) {
  const random = seeded(3070);
  const at = (daysAgo, hour = 11) => {
    const date = new Date(now.getTime() - daysAgo * day);
    date.setUTCHours(hour - 9, Math.floor(random() * 60), 0, 0);
    // 이른 시간에 데모를 만들면 '오늘 ○시' 샘플이 미래 시각이 된다 → 하루 전 같은 시각으로 옮긴다
    if (date > now) date.setTime(date.getTime() - day);
    return date.toISOString();
  };
  const pw = security.hash(testPassword);
  const people = [
    ['u2', '김하늘', 'haneul@example.com', 'kakao'], ['u3', '이도윤', 'doyun@example.com', 'naver'],
    ['u4', '박서연', 'seoyeon@example.com', 'email'], ['u5', '최민준', 'minjun@example.com', 'kakao'],
    ['u6', '정지아', 'jia@example.com', 'google'], ['u7', '강태오', 'taeo@example.com', 'naver'],
    ['u8', '윤시우', 'siwoo@example.com', 'apple'], ['u9', '한예린', 'yerin@example.com', 'kakao'],
  ];
  const state = {
    version: 2, seq: 1023,
    settings: { ...feeDefaults, appearance: appearance(), rewardCashout: false, withdrawHoldHours: 0, requireStaffTotp: true, fee: 500, dailyWithdrawLimit: 500000, attendancePoints: 10, attendanceBonus: 50, signupBonus: 1000, referralBonus: 500, bonusMinExchange: 10000, referralMonthlyCap: 10, giftMinimum: 1000, dailyGiftLimit: 100000, maintenance: false, mockWebhardBalance: true, payoutMode: 'api', payoutAutoLimit: 0, ...chargeDefaults },
    session: null,
    // flow 'push': 웹하드 쪽에서 회원이 전환을 신청하면 수수료를 뺀 포인트가 API로 넘어온다 (미확정 → 확정 요청 → 웹하드 사용 승인)
    // demoAutoApprove: 데모에서 웹하드 서버의 자동 승인을 흉내 낸다 (그린파일은 담당자가 직접 승인하는 예시)
    partners: partnerSeeds.map((item, i) => ({ ...item, apiKey: newApiKey(), webhookSecret: newWebhookSecret(), creditLimit: 0, webhook: `https://api.${item.id}.example.com/smilepoint/webhook`, ip: `203.0.113.${10 + i}`, dailyLimit: 1000000, reviewOver: 100000, flow: 'push', demoAutoApprove: item.id !== 'green' })),
    products: productSeeds.map(item => ({ ...item, supplyPrice: defaultSupply(item.cost) })),
    announcements: announcementSeeds.map(item => ({ ...item })),
    accounts: [
      { id: 'u1', role: 'user', name: '스마일 회원', email: 'user@smilepoint.kr', phone: '010-3070-1004', provider: 'email', status: 'active', createdAt: at(120), referral: 'SMILE3070',
        bank: { bank: '국민은행', number: '123401043070', holder: '스마일 회원', verified: true },
        links: { green: { loginId: 'smile_green', balance: 128000, linkedAt: at(90), verified: true }, cloud: { loginId: 'smile_cloud', balance: 22000, linkedAt: at(60), verified: true } },
        notify: { email: true, sms: true, marketing: false } },
      { id: 'p1', role: 'partner', partnerId: 'green', name: '그린파일 담당자', email: 'partner@smilepoint.kr', phone: '02-3070-2000', provider: 'email', status: 'active', createdAt: at(150) },
      { id: 'p2', role: 'partner', partnerId: 'cloud', name: '클라우드박스 담당자', email: 'cloud@smilepoint.kr', phone: '02-3070-3000', provider: 'email', status: 'active', createdAt: at(140) },
      { id: 'a1', role: 'admin', name: '서비스 운영자', email: 'admin@smilepoint.kr', phone: '02-3070-0000', provider: 'email', status: 'active', createdAt: at(200) },
      ...people.map(([id, name, email, provider], i) => ({
        id, role: 'user', name, email, phone: '010-' + code(random, 4) + '-' + code(random, 4), provider, status: i === 6 ? 'suspended' : 'active', createdAt: at(10 + i * 9),
        referral: 'SP' + code(random, 6),
        bank: i % 3 === 2 ? null : { bank: ['신한은행', '카카오뱅크', '우리은행', '토스뱅크'][i % 4], number: code(random, 12), holder: name, verified: true },
        links: Object.fromEntries(partnerSeeds.filter((_, p) => (i + p) % 2 === 0).map(p => [p.id, { loginId: email.split('@')[0] + '_' + p.id, balance: 20000 + Math.floor(random() * 60) * 1000, linkedAt: at(8 + i), verified: true }])),
        notify: { email: true, sms: false, marketing: i % 2 === 0 },
      })),
    ],
    transactions: [], tickets: [], notifications: [], audit: [], attendance: {}, apiLogs: [], webhooks: [], confirmations: [], statements: [], memos: [],
  };
  for (const account of state.accounts) {
    account.password = pw;
    account.avatar = Math.floor(random() * animals.length);
    account.photo = '';
  }

  const push = row => { state.transactions.push({ id: nextId(state), ...row }); return row; };
  // 대표 사용자 내역
  push({ userId: 'u1', type: 'reward', points: 1000, status: 'complete', date: at(119), memo: '회원가입 축하 포인트' });
  push({ userId: 'u1', type: 'exchange', partner: 'green', source: 60000, points: 30000, rate: 2, status: 'complete', date: at(12, 11), updated: at(12, 13) });
  push({ userId: 'u1', type: 'exchange', partner: 'cloud', source: 10000, points: 10000, rate: 1, status: 'complete', date: at(9, 15), updated: at(9, 16) });
  push({ userId: 'u1', type: 'exchange', partner: 'green', source: 24000, points: 12000, rate: 2, status: 'complete', date: at(6, 10), updated: at(6, 12) });
  push({ userId: 'u1', type: 'coupon', product: 'coffee', points: 4500, status: 'complete', date: at(5, 13), coupon: { code: randomDigits(12), expires: at(-85), used: false, revealed: false } });
  push({ userId: 'u1', type: 'withdrawal', points: 8000, fee: 500, status: 'complete', date: at(4, 9), updated: at(3, 10), bank: '국민은행 ••••3070' });
  push({ userId: 'u1', type: 'coupon', product: 'market', points: 5000, status: 'complete', date: at(3, 19), coupon: { code: randomDigits(12), expires: at(-87), used: true, revealed: true } });
  push({ userId: 'u1', type: 'charge', points: 10000, status: 'complete', method: 'card', date: at(2, 20), updated: at(2, 20), memo: '신용·체크카드 충전', pg: { provider: '모의 PG', ref: 'MOCK-PG-1' } });
  for (const d of [3, 2, 1]) push({ userId: 'u1', type: 'attendance', points: 10, status: 'complete', date: at(d, 8), memo: '출석체크' });
  push({ userId: 'u1', type: 'exchange', partner: 'green', source: 8000, points: 4000, rate: 2, status: 'pending', date: at(0, 10) });
  state.attendance.u1 = [3, 2, 1].map(d => kstDay(new Date(now.getTime() - d * day)));

  // 다른 회원 거래 (최근 14일 추이용)
  for (const account of state.accounts.filter(item => item.role === 'user' && item.id !== 'u1')) {
    let earned = 0;
    push({ userId: account.id, type: 'reward', points: 1000, status: 'complete', date: account.createdAt, memo: '회원가입 축하 포인트' });
    for (const [partnerId] of Object.entries(account.links)) {
      const partner = partnerSeeds.find(item => item.id === partnerId);
      const times = 1 + Math.floor(random() * 3);
      for (let t = 0; t < times; t++) {
        const source = (2 + Math.floor(random() * 10)) * partner.divisor * 1000;
        const daysAgo = Math.floor(random() * 14);
        const status = daysAgo < 1 ? 'pending' : random() < .1 ? 'rejected' : 'complete';
        push({ userId: account.id, type: 'exchange', partner: partnerId, source, points: source / partner.divisor, rate: partner.divisor, status, date: at(daysAgo, 9 + Math.floor(random() * 12)), ...(status !== 'pending' ? { updated: at(daysAgo, 21) } : {}), ...(status === 'rejected' ? { reason: '판매 포인트 정산 보류 건' } : {}) });
        if (status === 'complete') earned += source / partner.divisor;
      }
    }
    if (account.bank && earned > 12000) {
      const amount = Math.floor(earned * .5 / 1000) * 1000;
      const daysAgo = Math.floor(random() * 4);
      push({ userId: account.id, type: 'withdrawal', points: amount, fee: 500, status: daysAgo === 0 ? 'pending' : 'complete', date: at(daysAgo, 14), bank: account.bank.bank + ' ••••' + account.bank.number.slice(-4), ...(daysAgo ? { updated: at(daysAgo, 18) } : {}) });
      earned -= amount;
    }
    if (earned > 6000) {
      const product = productSeeds[Math.floor(random() * 6)];
      if (product.cost < earned) push({ userId: account.id, type: 'coupon', product: product.id, points: product.cost, status: 'complete', date: at(Math.floor(random() * 10), 12), coupon: { code: randomDigits(12), expires: at(-80), used: random() < .5, revealed: true } });
    }
  }
  state.transactions.sort((a, b) => b.date.localeCompare(a.date));

  state.tickets.push(
    { id: 'T-2', userId: 'u3', category: '계좌 출금', transaction: '', message: '출금 계좌를 다른 은행으로 바꾸고 싶어요. 어떻게 해야 하나요?', reply: '', status: 'open', date: at(0, 9) },
    { id: 'T-1', userId: 'u1', category: '포인트 교환', transaction: '', message: '그린파일 판매 포인트도 교환이 되나요?', reply: '네, 그린파일 판매 적립 포인트는 2:1 비율로 교환하실 수 있습니다.', status: 'answered', date: at(7, 14), repliedAt: at(7, 16) },
  );
  notify(state, 'u1', '그린파일 교환 12,000 P가 적립되었습니다.', 'app/user/activity', at(6, 12));
  notify(state, 'u1', '출금 8,000 P가 국민은행 계좌로 지급되었습니다.', 'app/user/activity', at(3, 10));
  notify(state, 'u1', '디스크온 제휴 오픈! 첫 교환 시 5% 추가 적립', 'app/user/exchange', at(0, 8));
  notify(state, 'partner:green', '새 교환 신청이 접수되었습니다. (8,000 P)', 'app/partner/requests', at(0, 10));
  notify(state, 'admin', '새 1:1 문의가 등록되었습니다.', 'app/admin/support', at(0, 9));
  notify(state, 'admin', '출금 심사 대기 건을 확인해 주세요.', 'app/admin/payouts', at(0, 14));
  for (const item of state.notifications) if (item.date < at(1)) item.read = true;
  for (const row of state.transactions.filter(r => r.type === 'exchange').slice(0, 40)) {
    state.apiLogs.push({ id: 'A-' + row.id, partner: row.partner, method: 'POST', path: '/api/v1/exchanges/' + row.id + (row.status === 'complete' ? '/approve' : row.status === 'rejected' ? '/reject' : ''), status: 200, ms: 80 + Math.floor(random() * 140), date: row.updated ?? row.date, source: row.status === 'pending' ? 'webhook' : 'partner-api' });
  }
  log(state, 'a1', '설정 변경', '운영 설정', '출금 수수료 5.5%(부가세 포함) · 최소 출금 10,000 P', at(30));
  log(state, 'a1', '공지 등록', 'n3', '디스크온 제휴 오픈 기념 교환 이벤트', at(0, 8));
  state.webhardBalances = {};
  for (const item of state.accounts) for (const [partnerId, link] of Object.entries(item.links ?? {})) {
    state.webhardBalances[ledgerKey(partnerId, link.loginId)] = link.balance;
    delete link.balance;
  }
  for (const row of state.transactions) if (row.type === 'exchange') row.member = account(state, row.userId)?.links?.[row.partner]?.loginId;
  // 처리 대기였던 샘플 교환은 새 방식(웹하드에서 넘어온 미확정 포인트)으로 둔다.
  for (const row of state.transactions) if (row.type === 'exchange' && row.status === 'pending') Object.assign(row, { status: 'held', flow: 'push', transferId: 'WH-' + row.id.slice(3) });
  state.events = [{ id: 'e1', partner: 'disk', rate: 5, from: kstDay(now.getTime() - 14 * day), until: kstDay(now.getTime() + 30 * day), firstOnly: true, active: true, title: '디스크온 첫 교환 5% 추가 적립' }];
  // 정산서 샘플: 클라우드박스는 주 1회(지난 기간 정산서 발행됨 → 입금 확인 대기), 파일가든은 월 2회(발행 대기), 나머지는 월 1회
  for (const partner of state.partners) Object.assign(partner, { settleCycle: { cloud: 'weekly', file: 'semimonthly' }[partner.id] ?? 'monthly', settleDue: 10 });
  try {
    const closed = statementPeriods(state, 'cloud', 8).filter(period => !period.current && period.live.count);
    if (closed.length) issueStatement(state, 'a1', 'cloud', closed[closed.length - 1].from);
  } catch { /* 샘플이 없으면 건너뛴다 */ }
  state.mailQueue = []; // 샘플 알림은 메일로 보내지 않는다
  return state;
}

// 운영 모드(DEMO_MODE=off)의 첫 데이터: 샘플 회원·거래 없이 최고 관리자 1명으로 시작한다.
export function productionState({ adminEmail, adminName = '서비스 운영자', passwordHash }) {
  const fresh = freshState();
  return {
    version: 2, seq: 1000, settings: { ...fresh.settings, mockWebhardBalance: false, payoutMode: 'manual' }, session: null,
    partners: [], products: [], announcements: [], events: [], confirmations: [], statements: [], memos: [],
    accounts: [{ id: 'a1', role: 'admin', name: adminName, email: adminEmail, phone: '', provider: 'email', status: 'active', createdAt: new Date().toISOString(), password: passwordHash, avatar: 0, photo: '' }],
    transactions: [], tickets: [], notifications: [], audit: [], attendance: {}, apiLogs: [], webhooks: [], webhardBalances: {}, resets: [], settlements: {},
  };
}

export function load(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(storageKey));
    if (saved?.version === 2 && Array.isArray(saved.accounts) && Array.isArray(saved.transactions)) return normalize(saved, true);
  } catch {}
  return freshState();
}
export function save(state, storage = globalThis.localStorage) { storage.setItem(storageKey, JSON.stringify(state)); }

// ───────── 계정·세션 ─────────
export const account = (state, id) => state.accounts.find(item => item.id === id);
export const current = state => state.session ? account(state, state.session.accountId) ?? null : null;
const byEmail = (state, email) => state.accounts.find(item => item.email.toLowerCase() === String(email).trim().toLowerCase());
const emailPattern = /^(?=.{5,254}$)[^\s@]+@[^\s@]+\.[^\s@]{2,}$/; // 이메일 주소는 최대 254자

function startSession(state, target, method) {
  if (target.status !== 'active') fail(target.status === 'deleted' ? '탈퇴한 계정입니다.' : '이용이 정지된 계정입니다. 고객센터로 문의해 주세요.');
  state.session = { accountId: target.id, method, at: new Date().toISOString() };
  target.lastLogin = state.session.at;
  return target;
}

let decoy = null;
const decoyHash = () => { if (!decoy || decoy.by !== security.hash) decoy = { by: security.hash, value: security.hash('decoy:' + security.token()) }; return decoy.value; };
export function login(state, email, password, otp = '') {
  const target = byEmail(state, email);
  // 없는 이메일(또는 비밀번호가 없는 소셜 계정)이어도 같은 계산을 한 번 한다 — 응답 시간 차이로 가입 여부를 알아낼 수 없게 한다.
  if (!target?.password) { security.verify(String(password ?? ''), decoyHash()); fail('이메일 또는 비밀번호가 일치하지 않습니다.', 401); }
  if (!security.verify(String(password ?? ''), target.password)) fail('이메일 또는 비밀번호가 일치하지 않습니다.', 401);
  // 2단계 인증(OTP)을 켠 계정은 인증 앱의 6자리 코드까지 확인한다.
  if (target.totp?.enabled) {
    if (!String(otp ?? '').trim()) fail('인증 앱의 6자리 코드를 입력해 주세요.', 401, { need: 'otp' });
    const step = security.totpCheck?.(target.totp.secret, String(otp).trim(), target.totp.last);
    if (step === null || step === undefined) fail('인증 코드가 올바르지 않습니다.', 401, { need: 'otp' });
    target.totp.last = step;
  }
  return startSession(state, target, 'email');
}
// ───────── 로그인 기록 ─────────
// 계정마다 최근 로그인 20건(시각·방법·기기·IP)을 남겨 본인이 프로필에서 확인할 수 있게 한다.
// 처음 보는 기기(운영체제 + 브라우저)에서 로그인하면 본인에게 알린다 — IP는 이동통신망에서 수시로 바뀌므로 알림 기준으로 쓰지 않는다.
export function deviceLabel(ua) {
  const text = String(ua ?? '').slice(0, 400);
  if (!text) return '알 수 없는 기기';
  const os = /iPhone|iPod/.test(text) ? 'iPhone' : /iPad/.test(text) ? 'iPad' : /Android/.test(text) ? 'Android' : /Windows/.test(text) ? 'Windows' : /Mac OS X|Macintosh/.test(text) ? 'Mac' : /CrOS/.test(text) ? 'ChromeOS' : /Linux/.test(text) ? 'Linux' : '기타';
  const browser = /KAKAOTALK/i.test(text) ? '카카오톡' : /NAVER\(/i.test(text) ? '네이버 앱' : /SamsungBrowser/.test(text) ? '삼성 인터넷' : /Whale\//.test(text) ? '웨일' : /Edg(e|A|iOS)?\//.test(text) ? 'Edge' : /OPR\/|Opera/.test(text) ? 'Opera' : /Firefox\/|FxiOS/.test(text) ? 'Firefox' : /Chrome\/|CriOS/.test(text) ? 'Chrome' : /Safari\//.test(text) ? 'Safari' : '브라우저';
  return `${os} · ${browser}`;
}
// 화면에 보여 줄 IP: 뒤쪽을 가린다 (211.234.•••.•••). IPv6는 앞 두 묶음만.
export function maskIp(ip) {
  const text = String(ip ?? '').replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(text)) return text.split('.').slice(0, 2).join('.') + '.•••.•••';
  return text.includes(':') ? text.split(':').slice(0, 2).join(':') + ':••••' : '';
}
const loginMethods = { email: '이메일', test: '테스트 로그인', kakao: '카카오', naver: '네이버', google: '구글', apple: '애플' };
export const loginMethodName = method => loginMethods[method] ?? '소셜 로그인';
export function noteLogin(state, accountId, { ip = '', ua = '' } = {}) {
  const target = account(state, accountId);
  if (!target) return null;
  const device = deviceLabel(ua);
  const list = Array.isArray(target.logins) ? target.logins : [];
  const fresh = list.length > 0 && !list.some(item => item.device === device);
  const entry = { at: new Date().toISOString(), method: String(state.session?.method ?? '').slice(0, 20), device, ip: String(ip ?? '').replace(/^::ffff:/, '').slice(0, 45) };
  target.logins = [entry, ...list].slice(0, 20);
  if (fresh) notify(state, accountId, `새 기기에서 로그인했습니다 (${device}${maskIp(entry.ip) ? ' · ' + maskIp(entry.ip) : ''}). 본인이 아니라면 내 프로필에서 비밀번호를 바꾸고 다른 기기를 모두 로그아웃해 주세요.`, `app/${target.role}/profile`);
  return { fresh, entry };
}
export function loginAs(state, id) {
  const target = account(state, id) ?? fail('테스트 계정을 찾을 수 없습니다.');
  return startSession(state, target, 'test');
}
export function logout(state) { state.session = null; }

export function signup(state, input, now = new Date()) {
  if (state.settings?.maintenance) fail('서비스 점검 중에는 회원가입을 할 수 없습니다.', 503);
  const name = String(input.name ?? '').trim();
  const email = String(input.email ?? '').trim();
  if (name.length < 2 || name.length > 20) fail('이름은 2~20자로 입력해 주세요.');
  if (!emailPattern.test(email)) fail('올바른 이메일 주소를 입력해 주세요.');
  if (byEmail(state, email)) fail('이미 가입된 이메일입니다. 로그인해 주세요.');
  if (input.provider === 'email' || !input.provider) {
    const pw = String(input.password ?? '');
    if (pw.length < 8 || !/[a-z]/i.test(pw) || !/\d/.test(pw)) fail('비밀번호는 영문과 숫자를 포함해 8자 이상으로 입력해 주세요.');
    if (pw !== input.confirm) fail('비밀번호 확인이 일치하지 않습니다.');
  }
  if (!input.terms || !input.privacy || !input.age) fail('필수 약관에 모두 동의해 주세요.');
  const referrer = input.referral ? state.accounts.find(item => item.referral === String(input.referral).trim().toUpperCase()) : null;
  if (input.referral && (!referrer || referrer.role !== 'user' || referrer.status !== 'active')) fail('추천인 코드를 찾을 수 없습니다.');
  const phone = String(input.phone ?? '').trim();
  if (!/^[0-9+\-\s()]{0,20}$/.test(phone)) fail('휴대폰 번호는 숫자와 - 만 입력해 주세요.');
  const created = {
    id: 'u' + (state.accounts.length + 1) + '-' + now.getTime().toString(36), role: 'user', name, email, phone,
    provider: input.provider || 'email', status: 'active', createdAt: now.toISOString(), referral: uniqueReferral(state),
    password: input.provider && input.provider !== 'email' ? '' : security.hash(input.password), avatar: Math.floor(Math.random() * animals.length), photo: '',
    bank: null, links: {}, notify: { email: true, sms: false, marketing: !!input.marketing }, ...(referrer ? { referredBy: referrer.id, referralPaid: false } : {}),
    emailVerified: false, // 이메일 소유 확인 전 (인증 메일의 링크를 누르면 true)
    consent: { terms: now.toISOString(), privacy: now.toISOString(), marketing: input.marketing ? now.toISOString() : null },
  };
  state.accounts.push(created);
  // 가입·추천 보너스는 '적립 예정'으로 두었다가 교환 누적이 기준 금액(bonusMinExchange) 이상이 되면 지급한다 (다계정 가입으로 쿠폰을 뽑아 가는 악용 방지).
  const held = (points, memo) => points > 0 && record(state, { userId: created.id, type: 'reward', points, status: 'pending', memo, hold: 'first-exchange' });
  held(state.settings.signupBonus, '회원가입 축하 포인트');
  if (referrer) {
    held(state.settings.referralBonus, '추천인 코드 입력 보너스');
    notify(state, referrer.id, `${name}님이 추천 코드로 가입했어요. ${state.settings.referralBonus ? `친구가 ${bonusWhen(state.settings)} ${state.settings.referralBonus.toLocaleString('ko-KR')} P를 드려요.` : ''}`.trim(), 'app/user/gift');
  }
  const bonus = state.settings.signupBonus + (referrer ? state.settings.referralBonus : 0);
  notify(state, created.id, bonus > 0 ? `가입을 환영합니다! ${bonusWhen(state.settings)} ${bonus.toLocaleString('ko-KR')} P를 드려요.` : '가입을 환영합니다!', 'app/user/overview');
  notify(state, 'admin', `신규 회원 가입: ${name}`, 'app/admin/members');
  startSession(state, created, created.provider);
  return created;
}

// profile: 실제 OAuth 연동 시 { id, name, email, emailVerified } — 없으면 데모 회원으로 처리한다.
// consent: 처음 가입하는 경우에만 필요 { terms, privacy, age, marketing }. 없으면 need: 'terms' 오류로 동의 화면을 요청한다.
export function socialLogin(state, provider, profile = null, now = new Date(), consent = null) {
  if (!['kakao', 'naver', 'google', 'apple'].includes(provider)) fail('지원하지 않는 로그인 방식입니다.');
  const socialId = profile?.id ? String(profile.id) : 'demo';
  const existing = state.accounts.find(item => item.role === 'user' && item.social?.[provider] === socialId);
  if (existing) return startSession(state, existing, provider);
  const names = { kakao: '카카오 회원', naver: '네이버 회원', google: 'Google 회원', apple: 'Apple 회원' };
  const email = profile?.email && emailPattern.test(profile.email) ? String(profile.email).trim() : '';
  const sameEmail = email ? byEmail(state, email) : null;
  // 인증된 이메일일 때만 기존 계정에 연결한다. (미인증 이메일로 남의 계정에 들어가는 것을 막음)
  if (sameEmail && profile?.emailVerified && sameEmail.role === 'user') {
    // 기존 계정이 이메일 소유를 확인하지 않은 계정이면, 누군가 이 이메일로 먼저 가입해 비밀번호를 걸어 둔 것일 수 있다.
    // (그대로 연결하면 그 사람이 알고 있는 비밀번호로 계속 로그인할 수 있다 — 계정 선점 공격)
    if (!emailVerified(sameEmail)) {
      // 거래·계좌·웹하드 연결이 있는 계정은 넘겨주지 않고, 이메일 로그인(비밀번호 찾기)으로 본인 확인을 거치게 한다.
      const used = !!sameEmail.bank || !!sameEmail.bankRequest || Object.keys(sameEmail.links ?? {}).length > 0
        || state.transactions.some(row => row.userId === sameEmail.id && !row.hold);
      if (used || sameEmail.status !== 'active') fail('이 이메일로 가입한 계정이 있습니다. 이메일과 비밀번호로 로그인해 주세요. 비밀번호가 기억나지 않으면 비밀번호 찾기를 이용해 주세요.', 409, { code: 'social-email-exists' });
      // 아직 쓰지 않은 계정은 소셜 로그인 제공자가 확인한 이메일 주인에게 넘긴다: 기존 비밀번호를 없애고 다른 기기의 로그인을 끊는다.
      sameEmail.password = '';
      Object.assign(sameEmail, { emailVerified: true, emailVerifiedAt: now.toISOString(), emailVerifiedBy: provider });
      // 먼저 가입한 사람이 넣어 둔 이름·연락처·추천인도 지운다 (추천인 보너스를 노린 선점 방지).
      const realName = String(profile.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 20);
      Object.assign(sameEmail, { name: realName.length >= 2 ? realName : names[provider], phone: '', notify: { email: true, sms: false, marketing: false } });
      if (sameEmail.referredBy) {
        delete sameEmail.referredBy; delete sameEmail.referralPaid;
        for (const row of state.transactions) if (row.userId === sameEmail.id && row.hold && row.status === 'pending' && row.memo === '추천인 코드 입력 보너스') row.status = 'canceled';
      }
      state.verifies = (state.verifies ?? []).filter(item => item.accountId !== sameEmail.id);
      state.resets = (state.resets ?? []).filter(item => item.accountId !== sameEmail.id);
      sameEmail.social = { ...(sameEmail.social ?? {}), [provider]: socialId };
      log(state, sameEmail.id, '소셜 계정 연결', sameEmail.id, `${provider} 인증 이메일로 미인증 이메일 가입 계정을 넘겨받음 · 기존 비밀번호 폐기`);
      const taken = startSession(state, sameEmail, provider);
      state.session.revokeOthers = true; // 서버가 이 계정의 기존 로그인을 모두 끊는다
      return taken;
    }
    sameEmail.social = { ...(sameEmail.social ?? {}), [provider]: socialId };
    return startSession(state, sameEmail, provider);
  }
  if (!consent?.terms || !consent?.privacy || !consent?.age) fail('처음 가입하는 경우 필수 약관에 동의해 주세요.', 400, { need: 'terms' });
  let name = String(profile?.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 2) name = names[provider];
  const created = signup(state, {
    provider, name: name.slice(0, 20), email: email && !sameEmail ? email : `${provider}.${now.getTime().toString(36)}${randomChars('abcdefghijklmnopqrstuvwxyz0123456789', 4)}@social.smilepoint.kr`,
    terms: true, privacy: true, age: true, marketing: !!consent.marketing,
  }, now);
  created.social = { [provider]: socialId };
  // 소셜 회원은 로그인 제공자가 신원을 확인했으므로, 아래 두 경우는 이메일 인증을 다시 요구하지 않는다.
  // ① 제공자가 인증한 이메일로 가입 ② 이메일 제공 없이 임시 주소로 가입 (임시 주소는 메일을 받을 수 없어 인증 자체가 불가능)
  // 제공자가 인증하지 않은 실제 이메일만 인증 메일로 확인한다.
  if (isPlaceholderEmail(created.email) || profile?.emailVerified === true || !profile) {
    created.emailVerified = true;
    created.emailVerifiedAt = now.toISOString();
    created.emailVerifiedBy = isPlaceholderEmail(created.email) ? 'social-no-email' : provider;
  }
  return created;
}
// 이메일 제공에 동의하지 않은 소셜 회원에게 붙이는 임시 주소 (메일 수신 불가)
export const isPlaceholderEmail = email => /@social\.smilepoint\.kr$/i.test(String(email ?? ''));

export function updateProfile(state, id, { name, phone, notify: prefs }) {
  const target = account(state, id);
  if (name !== undefined) {
    const value = String(name).trim().replace(/\s+/g, ' ');
    if (!value || value.length > 24) fail('표시 이름은 1~24자로 입력해 주세요.');
    // 출금 계좌 예금주 확인에 이름을 쓰므로, 계좌를 등록(또는 인증 중)한 회원은 이름을 바꿀 수 없다.
    if (value !== target.name && target.role === 'user' && (target.bank || target.bankRequest)) fail('출금 계좌를 등록한 회원은 이름을 바꿀 수 없습니다. 고객센터로 문의해 주세요.');
    target.name = value;
  }
  if (phone !== undefined) {
    const value = String(phone).trim();
    if (!/^[0-9+\-\s()]{0,20}$/.test(value)) fail('연락처는 숫자와 - 만 20자 이내로 입력해 주세요.');
    target.phone = value;
    // 휴대폰 번호를 지우거나 유선 번호로 바꾸면 알림톡을 보낼 수 없으므로 스위치도 끈다 (켜진 채로 알림이 오지 않는 일이 없게).
    if (target.notify?.alimtalk && !mobileNumber(value)) target.notify = { ...target.notify, alimtalk: false };
  }
  if (prefs && typeof prefs === 'object') {
    const next = { ...(target.notify ?? {}) };
    for (const key of ['email', 'sms', 'marketing', 'alimtalk']) if (key in prefs) next[key] = !!prefs[key];
    if (next.alimtalk && !target.notify?.alimtalk && !mobileNumber(target.phone)) fail('알림톡을 받으려면 연락처에 휴대폰 번호(010…)를 먼저 저장해 주세요.');
    target.notify = next;
  }
  return target;
}
export function changePassword(state, id, before, after) {
  const target = account(state, id);
  after = String(after ?? '');
  if (target.password && !security.verify(String(before ?? ''), target.password)) fail('현재 비밀번호가 일치하지 않습니다.');
  if (after.length < 8 || !/[a-z]/i.test(after) || !/\d/.test(after)) fail('새 비밀번호는 영문과 숫자를 포함해 8자 이상이어야 합니다.');
  target.password = security.hash(after);
}

// ───────── 잔액·등급 ─────────
export const direction = row => credits.has(row.type) || (row.type === 'adjust' && row.points > 0) ? 'in' : 'out';
// available: 사용 가능 · pending: 적립 예정(보너스 대기 등) · reserved: 진행 중인 출금
// unconfirmed: 웹하드에서 넘어온 미확정 포인트 · confirming: 확정 요청 후 웹하드 승인 대기
// charged: 남은 충전 포인트(쿠폰·상품권 구매 전용) · bonus: 남은 혜택 포인트(출석·이벤트·가입·추천 — 운영 설정에 따라 쿠폰 전용)
// locked: 확정 직후 출금 대기 시간(운영 설정) 안에 있는 포인트 · withdrawable: 출금·선물 가능 = 사용 가능 − 충전 − 혜택 − 출금 대기
export const bonusTypes = new Set(['attendance', 'reward']);
// rows: 여러 회원을 한꺼번에 계산할 때 rowsByUser로 미리 나눈 그 회원의 거래 (회원마다 전체 원장을 다시 훑지 않게)
export function rowsByUser(state) {
  const map = new Map();
  for (const row of state.transactions) { const list = map.get(row.userId); if (list) list.push(row); else map.set(row.userId, [row]); }
  return { of: id => map.get(id) ?? [] };
}
export function balances(state, userId, rows = state.transactions) {
  const totals = { available: 0, pending: 0, reserved: 0, withdrawalReserved: 0, couponReserved: 0, earned: 0, spent: 0, unconfirmed: 0, confirming: 0, charged: 0, bonus: 0, locked: 0, withdrawable: 0 };
  const settings = state.settings ?? {};
  const bonusOnly = settings.rewardCashout === false; // 혜택 포인트 현금 출금 막기 (기본: 막음)
  const holdMs = Math.max(0, Number(settings.withdrawHoldHours) || 0) * 3600000;
  const now = Date.now();
  let chargeIn = 0, chargeUsed = 0, bonusIn = 0, bonusUsed = 0, recent = 0;
  for (const row of rows) {
    if (row.userId !== userId) continue;
    const amount = Math.abs(row.points);
    if (direction(row) === 'in') {
      if (row.status === 'complete') {
        totals.available += amount; totals.earned += amount;
        if (row.type === 'charge') chargeIn += amount;
        if (bonusOnly && bonusTypes.has(row.type)) bonusIn += amount;
        if (holdMs && row.type === 'exchange' && !row.reversed && now - Date.parse(row.updated ?? row.date) < holdMs) recent += amount;
      }
      if (row.status === 'pending' && row.type !== 'charge') totals.pending += amount; // 결제 진행 중인 충전은 적립 예정이 아니다
      if (row.status === 'held') totals.unconfirmed += amount;
      if (row.status === 'confirming') totals.confirming += amount;
    } else if (row.status === 'pending' || row.status === 'processing' || row.status === 'complete') {
      totals.available -= amount;
      if (row.status === 'complete') totals.spent += amount;
      else {
        totals.reserved += amount;
        if (row.type === 'withdrawal') totals.withdrawalReserved += amount;
        if (row.type === 'coupon') totals.couponReserved += amount;
      }
      // 쿠폰 구매·관리자 차감·교환 회수는 어느 포인트에서 빠졌는지(paid)를 기록해 둔다.
      if (row.paid) { chargeUsed += row.paid.charge ?? 0; bonusUsed += row.paid.bonus ?? 0; }
    }
  }
  totals.charged = Math.max(0, chargeIn - chargeUsed);
  totals.bonus = Math.max(0, Math.min(bonusIn - bonusUsed, totals.available - totals.charged));
  totals.locked = Math.max(0, Math.min(recent, totals.available - totals.charged - totals.bonus));
  totals.withdrawable = Math.max(0, totals.available - totals.charged - totals.bonus - totals.locked);
  return totals;
}
// 출금·선물 가능 포인트가 부족할 때 어떤 포인트 때문인지 알려 주는 문구
// 차감(관리자 차감·교환 회수)이 어느 포인트에서 빠지는지: 일반(출금 가능) 포인트 → 혜택 → 충전 순서.
// 기록하지 않으면 차감 뒤에도 충전 포인트가 그대로 남은 것으로 계산돼, 나중에 들어온 출금 가능 포인트까지 출금이 막힌다.
export function deductionSplit(bal, amount, bonusFirst = false) {
  const cash = Math.max(0, bal.available - bal.charged - bal.bonus);
  // bonusFirst: 이벤트 추가 적립을 되돌릴 때처럼 혜택 포인트를 먼저 뺀다
  const early = bonusFirst ? Math.min(amount, bal.bonus) : 0;
  const point = Math.min(amount - early, cash);
  const bonus = early + Math.min(amount - early - point, bal.bonus - early);
  const charge = Math.min(amount - point - bonus, bal.charged);
  return { charge, bonus, point: amount - charge - bonus }; // 잔액보다 큰 회수는 일반 포인트에서 마이너스로 남는다
}
export function cashoutBlockReason(bal, what = '출금') {
  const parts = [];
  if (bal.charged) parts.push(`충전 포인트 ${bal.charged.toLocaleString('ko-KR')} P`);
  if (bal.bonus) parts.push(`혜택 포인트 ${bal.bonus.toLocaleString('ko-KR')} P`);
  const lead = parts.length ? `${parts.join('와 ')}는 쿠폰·상품권 구매에만 쓸 수 있어요. ` : '';
  const hold = bal.locked ? `방금 확정된 ${bal.locked.toLocaleString('ko-KR')} P는 출금 대기 시간이 지나면 ${what}할 수 있어요. ` : '';
  return `${lead}${hold}${what} 가능 포인트는 ${bal.withdrawable.toLocaleString('ko-KR')} P입니다.`;
}
export function grade(state, userId, rows = state.transactions) {
  const exchanged = rows.filter(row => row.userId === userId && row.type === 'exchange' && row.status === 'complete' && !row.reversed).reduce((sum, row) => sum + row.points, 0);
  const index = grades.findLastIndex(item => exchanged >= item.min);
  const next = grades[index + 1];
  return { ...grades[index], exchanged, next, progress: next ? Math.min(100, Math.round((exchanged - grades[index].min) / (next.min - grades[index].min) * 100)) : 100 };
}
// 회원별 개별 수수료율(%): 최고 관리자가 회원 상세에서 정한다. 값이 있으면 전체 설정·등급 할인보다 먼저 적용한다.
export const feeKinds = { withdraw: '출금 수수료', gift: '선물 수수료' };
export const memberFee = (state, userId, kind) => {
  const value = userId ? account(state, userId)?.fees?.[kind] : undefined;
  return typeof value === 'number' && value >= 0 ? value : null;
};
// 출금 수수료율(%, 부가세 포함). 회원 개별 수수료가 있으면 그 값, 없으면 전체 설정(등급 할인을 켜면 등급별 할인율을 곱한다).
export function feeRateFor(state, userId) {
  const own = memberFee(state, userId, 'withdraw');
  if (own !== null) return own;
  const rate = Number(state.settings.withdrawFeeRate ?? 0);
  return state.settings.gradeFeeDiscount && userId ? Math.round(rate * grade(state, userId).feeRate * 100) / 100 : rate;
}
// 출금 금액에 대한 수수료(원 단위 반올림)
export const feeFor = (state, userId, amount) => Math.round(Math.max(0, Number(amount) || 0) * feeRateFor(state, userId) / 100);
// 선물 수수료율(%): 보내는 금액에서 떼고 나머지를 받는 분에게 적립한다. 기본 0%.
export function giftFeeRateFor(state, userId) {
  const own = memberFee(state, userId, 'gift');
  return own !== null ? own : Number(state.settings.giftFeeRate ?? 0);
}
export const giftFeeFor = (state, userId, amount) => Math.round(Math.max(0, Number(amount) || 0) * giftFeeRateFor(state, userId) / 100);
export const percent = value => (Math.round(Number(value) * 100) / 100).toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + '%';

// ───────── 원장 기록 ─────────
function record(state, details) {
  const row = { id: nextId(state), date: new Date().toISOString(), ...details };
  state.transactions.unshift(row);
  return row;
}
function credit(state, userId, type, points, memo) { return record(state, { userId, type, points, status: 'complete', memo }); }
const user = (state, id) => {
  const target = account(state, id);
  if (!target || target.role !== 'user') fail('사용자 계정만 이용할 수 있습니다.');
  if (target.status !== 'active') fail('이용이 정지된 계정입니다.');
  return target;
};
const partnerOf = (state, id) => state.partners.find(item => item.id === id);

// 휴대폰 번호 정리: 숫자만 남겨 국내 휴대폰 형식(010 등)이면 돌려준다. 알림톡은 이 번호로 보낸다.
export const mobileNumber = value => { const digits = String(value ?? '').replace(/\D/g, '').replace(/^82(?=1)/, '0'); return /^01[016789]\d{7,8}$/.test(digits) ? digits : ''; };
// 거래 알림톡 이벤트: voucher_issued(쿠폰 발행) · voucher_refunded(쿠폰 환불) · payout_paid(출금 입금) · withdrawal_rejected(출금 반려) · charge_paid(충전 완료)
export const alertEvents = { voucher_issued: '쿠폰 발행', voucher_refunded: '쿠폰 환불', payout_paid: '출금 입금 완료', withdrawal_rejected: '출금 반려', charge_paid: '충전 완료' };
export function queueTransactionAlert(state, row, event) {
  const member = account(state, row.userId);
  if (member?.notify?.alimtalk === true && mobileNumber(member.phone))
    row.alert = { event, status: 'queued', date: new Date().toISOString() };
}
export const NOTIFY_KEEP = 200;
export function notify(state, to, text, link = '', date = new Date().toISOString()) {
  // 탈퇴한 회원의 알림함은 비웠고 다시 볼 사람도 없으므로 쌓지 않는다 (탈퇴 뒤 처리된 쿠폰 환불 등).
  if ((state.accounts ?? []).find(item => item.id === to)?.status === 'deleted') return;
  state.notifications.unshift({ id: 'N-' + (state.notifSeq = (state.notifSeq ?? state.notifications.length) + 1) + '-' + Date.parse(date).toString(36), to, text, link, date, read: false });
  // 받는 사람(회원·제휴사·운영팀)별로 최근 NOTIFY_KEEP건만 보관한다. 오래된 알림부터 지운다.
  let kept = 0;
  for (const item of state.notifications) if (item.to === to) kept++;
  if (kept > NOTIFY_KEEP) {
    let seen = 0;
    state.notifications = state.notifications.filter(item => item.to !== to || ++seen <= NOTIFY_KEEP);
  }
  queueMail(state, to, text, link, date);
}
// 이메일 알림 대기열: 회원이 이메일 알림을 켜 두었으면 서버(server.mjs)가 메일 발송 서비스(MAIL_WEBHOOK_URL)로 보낸다.
// 발송 설정이 없으면 서버가 대기열을 비우고 앱 안 알림만 남는다. 브라우저 데모에서는 쓰지 않는다.
function queueMail(state, to, text, link, date) {
  const target = (state.accounts ?? []).find(item => item.id === to);
  if (!target || target.role !== 'user' || target.status !== 'active' || target.notify?.email === false || !target.email || target.email.endsWith('.invalid') || isPlaceholderEmail(target.email)) return;
  // 소유가 확인되지 않은 주소로는 알림 메일을 보내지 않는다 (남의 이메일로 가입한 경우 그 사람에게 거래 알림이 가지 않도록).
  if (target.emailVerified === false) return;
  state.mailQueue ??= [];
  state.mailQueue.push({ id: 'M-' + Date.parse(date).toString(36) + Math.random().toString(36).slice(2, 6), to: target.email, name: target.name, text, link, date });
  if (state.mailQueue.length > 500) state.mailQueue.splice(0, state.mailQueue.length - 500);
}
export function notificationsFor(state, viewer) {
  if (!viewer) return [];
  const keys = new Set([viewer.id, viewer.role === 'admin' ? 'admin' : '', viewer.role === 'partner' ? 'partner:' + viewer.partnerId : '']);
  return state.notifications.filter(item => keys.has(item.to));
}
export function readAll(state, viewer) { for (const item of notificationsFor(state, viewer)) item.read = true; }
// 제휴사 서버(API 키로 인증된 호출)를 나타내는 처리 주체. 담당자 계정이 없는 웹하드도 API만으로 자사 건을 처리할 수 있다.
// 권한은 웹하드 관리자와 같고(자사 건만), 원장·감사 기록에는 'api:<제휴사>'로 남는다.
export const apiActor = partnerId => 'api:' + partnerId;
// 호출 방식 웹하드에서 '확정 자동 승인'을 켠 경우의 처리 주체 ('auto:<제휴사>'). 권한은 웹하드 API와 같다 (고액·한도 초과는 2차 승인으로 넘어감).
export const autoActor = partnerId => 'auto:' + partnerId;
export function actorOf(state, actorId) {
  const match = /^(api|auto):(.+)$/.exec(String(actorId ?? ''));
  if (!match) return account(state, actorId);
  const partner = partnerOf(state, match[2]);
  return partner ? { id: String(actorId), role: 'partner', partnerId: partner.id, name: `${partner.name} ${match[1] === 'auto' ? '자동 승인' : 'API'}`, status: 'active', api: true } : undefined;
}
export const actorName = (state, actorId) => actorOf(state, actorId)?.name ?? String(actorId ?? '');
export function log(state, actorId, action, target, detail = '', date = new Date().toISOString()) {
  state.audit.unshift({ id: 'L-' + (state.audit.length + 1), actor: actorId, action, target, detail, date });
}

// ───────── 웹하드 연결·교환 ─────────
export const ledgerKey = (partnerId, loginId) => partnerId + ':' + String(loginId).toLowerCase();
const verifiedOwner = (state, partnerId, loginId, exceptId) => state.accounts.find(item => item.id !== exceptId && item.links?.[partnerId]?.verified && item.links[partnerId].loginId.toLowerCase() === loginId.toLowerCase());
const LINK_TTL = 10 * 60000;

// 웹하드 계정 연결 1단계: 아이디를 받으면 6자리 인증번호를 만들어 제휴사로 보낸다 (웹훅 member.link_requested 또는
// 제휴사 API GET /api/v1/link-requests). 제휴사는 그 아이디의 회원에게만(웹하드 쪽지·알림 등) 번호를 전달하고,
// 회원이 번호를 입력해야 연결이 완료된다. 남의 아이디를 입력해도 번호를 받을 수 없으므로 연결·교환할 수 없다.
export function linkPartner(state, userId, partnerId, loginId) {
  const target = user(state, userId);
  const partner = partnerOf(state, partnerId) ?? fail('제휴사를 찾을 수 없습니다.');
  if (!partner.active) fail('현재 연결할 수 없는 제휴사입니다.');
  if (partner.flow === 'call') fail(`${partner.name}은(는) 아이디와 비밀번호로 연결하는 웹하드입니다.`);
  const id = String(loginId ?? '').trim();
  if (!/^[a-z0-9_.-]{4,20}$/i.test(id)) fail('웹하드 아이디는 영문·숫자 4~20자로 입력해 주세요.');
  if (target.links[partnerId]?.verified) fail('이미 연결된 웹하드입니다.');
  if (verifiedOwner(state, partnerId, id, userId)) fail('이미 다른 회원이 연결한 웹하드 아이디입니다.');
  const today = kstDay();
  const tries = (target.linkTries ?? []).filter(item => item.day === today);
  if (tries.length >= 10) fail('오늘 인증 요청 횟수를 넘었습니다. 내일 다시 시도해 주세요.', 429);
  target.linkTries = [...tries, { day: today, partner: partnerId }];
  const code = randomDigits(6);
  const now = Date.now();
  target.links[partnerId] = { loginId: id, verified: false, requestedAt: new Date(now).toISOString(), pending: { code, expires: now + LINK_TTL, attempts: 0 } };
  queueWebhook(state, partnerId, 'member.link_requested', { member: id, code, expiresAt: new Date(now + LINK_TTL).toISOString() });
  return { loginId: id, pending: true, code, expiresAt: new Date(now + LINK_TTL).toISOString() };
}
// 웹하드 계정 연결 2단계: 회원이 받은 인증번호를 입력한다. 틀린 횟수는 실패해도 저장한다(keep).
export function confirmLink(state, userId, partnerId, code) {
  const target = user(state, userId);
  const partner = partnerOf(state, partnerId) ?? fail('제휴사를 찾을 수 없습니다.');
  const link = target.links[partnerId];
  if (!link || link.verified || !link.pending) fail('인증을 요청한 웹하드가 없습니다. 계정 연결부터 진행해 주세요.');
  if (link.pending.expires < Date.now()) fail('인증번호가 만료되었습니다. 다시 요청해 주세요.');
  if (link.pending.attempts >= 5) fail('인증번호를 5회 잘못 입력했습니다. 다시 요청해 주세요.');
  if (String(code ?? '').trim() !== link.pending.code) {
    link.pending.attempts += 1;
    fail(`인증번호가 일치하지 않습니다. (${5 - link.pending.attempts}회 남음)`, 400, { keep: true });
  }
  finishLink(state, target, partner, link.loginId);
  queueWebhook(state, partnerId, 'member.linked', { member: link.loginId });
  return { ...target.links[partnerId], balance: partnerAvailable(state, userId, partnerId) };
}
// 연결 완료 공통 처리 (인증번호 방식 · 아이디/비밀번호 방식)
function finishLink(state, target, partner, loginId, extra = {}) {
  const userId = target.id, partnerId = partner.id;
  if (verifiedOwner(state, partnerId, loginId, userId)) fail('이미 다른 회원이 연결한 웹하드 아이디입니다.');
  // 같은 아이디로 인증 대기 중이던 다른 회원의 요청은 정리한다.
  for (const other of state.accounts) if (other.id !== userId && other.links?.[partnerId] && !other.links[partnerId].verified && other.links[partnerId].loginId.toLowerCase() === loginId.toLowerCase()) delete other.links[partnerId];
  state.webhardBalances ??= {};
  const key = ledgerKey(partnerId, loginId);
  // 데모: 웹하드 잔액을 아이디별로 한 번만 만들고 계속 유지한다 (연결 해제·재연결로 잔액이 늘지 않음).
  if (state.settings.mockWebhardBalance && !(key in state.webhardBalances)) {
    const balance = 10000 + (([...loginId.toLowerCase()].reduce((sum, c) => sum + c.charCodeAt(0), 0) * 37) % 40) * 1000;
    state.webhardBalances[key] = balance - (balance % partner.divisor);
  }
  target.links[partnerId] = { loginId, linkedAt: new Date().toISOString(), verified: true, ...extra };
}
export function unlinkPartner(state, userId, partnerId) {
  const target = user(state, userId);
  if (state.transactions.some(row => row.userId === userId && row.partner === partnerId && row.status === 'pending')) fail('처리 대기 중인 교환이 있어 연결을 해제할 수 없습니다.');
  if (state.transactions.some(row => row.userId === userId && row.partner === partnerId && row.status === 'confirming')) fail('웹하드 승인을 기다리는 확정 요청이 있어 연결을 해제할 수 없습니다.');
  if (state.transactions.some(row => row.userId === userId && row.type === 'exchange' && row.partner === partnerId && row.status === 'held')) fail('웹하드에서 넘어온 미확정 포인트가 있어 연결을 해제할 수 없습니다. 포인트를 먼저 확정해 주세요.');
  if ((state.callAttempts ?? []).some(item => item.userId === userId && item.partner === partnerId && openAttempt(item))) fail('결과를 확인 중인 전환 신청이 있어 연결을 해제할 수 없습니다.');
  const link = target.links[partnerId];
  delete target.links[partnerId];
  if (link?.verified && partnerOf(state, partnerId)?.flow !== 'call') queueWebhook(state, partnerId, 'member.unlinked', { member: link.loginId });
}
// 제휴사가 회원에게 전달할 인증번호 목록 (제휴사 API·화면용)
export function linkRequests(state, partnerId, now = Date.now()) {
  return state.accounts.flatMap(item => {
    const link = item.links?.[partnerId];
    return link && !link.verified && link.pending && link.pending.expires > now && link.pending.attempts < 5
      ? [{ member: link.loginId, code: link.pending.code, requestedAt: link.requestedAt, expiresAt: new Date(link.pending.expires).toISOString() }] : [];
  });
}
// 교환 가능 잔액. 운영 모드에서는 웹하드가 승인 시 직접 확인하므로 null(알 수 없음)을 돌려준다.
export function partnerAvailable(state, userId, partnerId) {
  const link = account(state, userId)?.links?.[partnerId];
  if (!link || !link.verified) return 0;
  if (state.available && state.session?.accountId === userId && partnerId in state.available) return state.available[partnerId]; // 서버가 계산해 보낸 값
  // 호출 방식 웹하드는 마지막으로 조회한 웹하드 보유 포인트를 보여 준다 (조회한 적이 없으면 알 수 없음).
  if (!state.settings.mockWebhardBalance) return partnerOf(state, partnerId)?.flow === 'call' && Number.isSafeInteger(link.balance) ? link.balance : null;
  const base = state.webhardBalances?.[ledgerKey(partnerId, link.loginId)] ?? link.balance ?? 0;
  const member = link.loginId.toLowerCase();
  const used = state.transactions
    .filter(row => row.type === 'exchange' && row.partner === partnerId && ['pending', 'complete', 'held', 'confirming'].includes(row.status) && !row.reversed && (row.member ? row.member.toLowerCase() === member : row.userId === userId))
    .reduce((sum, row) => sum + row.source, 0);
  return Math.max(0, base - used);
}
export function exchange(state, userId, partnerId, amount) {
  user(state, userId);
  const partner = partnerOf(state, partnerId);
  if (!partner?.active) fail('현재 교환할 수 없는 제휴사입니다.');
  if (partner.flow !== 'pull') fail(`${partner.name} 포인트는 ${partner.name} 사이트에서 스마일 포인트로 전환을 신청해 주세요. 넘어온 포인트는 포인트 교환 화면에서 확정할 수 있습니다.`);
  if (!account(state, userId).links[partnerId]?.verified) fail('먼저 웹하드 계정을 연결하고 인증을 완료해 주세요.');
  amount = int(amount);
  const available = partnerAvailable(state, userId, partnerId);
  if (!(amount >= partner.min) || (available !== null && amount > available) || amount % partner.divisor || amount > 10000000) fail('교환 가능 잔액, 최소 금액과 교환 단위를 확인해 주세요.');
  const row = record(state, { userId, type: 'exchange', partner: partnerId, member: account(state, userId).links[partnerId].loginId, source: amount, points: amount / partner.divisor, rate: partner.divisor, status: 'pending' });
  notify(state, 'partner:' + partnerId, `새 교환 신청이 접수되었습니다. (${amount.toLocaleString('ko-KR')} P)`, 'app/partner/requests');
  queueWebhook(state, partnerId, 'exchange.requested', { exchangeId: row.id, member: account(state, userId).links[partnerId].loginId, amount, points: row.points, rate: row.rate });
  return row;
}

// ───────── 웹하드 포인트 전환 (웹하드 → 스마일 포인트) ─────────
// 1) 회원이 웹하드에서 전환을 신청하면 웹하드가 수수료를 뺀 포인트를 API로 보낸다 → 미확정(held)으로 적립
// 2) 회원이 [포인트 확정]을 누르면(전액 또는 일부) 웹하드에 사용 요청(웹훅 points.confirm_requested)을 보낸다 → 승인 대기(confirming)
// 3) 웹하드가 사용 승인 API를 보내면 사용 가능 포인트(complete)가 된다 → 출금·쿠폰·상품권 구매 가능. 이 금액을 웹하드로부터 정산받는다.
const heldRows = (state, userId, partnerId, status = 'held') => state.transactions
  .filter(row => row.userId === userId && row.type === 'exchange' && row.partner === partnerId && row.status === status)
  .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id, 'en', { numeric: true }));
export const unconfirmedFor = (state, userId, partnerId) => heldRows(state, userId, partnerId).reduce((sum, row) => sum + row.points, 0);
export const confirmingFor = (state, userId, partnerId) => heldRows(state, userId, partnerId, 'confirming').reduce((sum, row) => sum + row.points, 0);
// 전환 수수료(%). 호출 방식 웹하드는 최고 관리자가 % 단위로 정한 값(feeRate), 그 밖에는 교환 비율에서 계산한다.
export const feePercent = partner => partner?.flow === 'call' && typeof partner.feeRate === 'number' ? partner.feeRate
  : partner?.divisor ? Math.round((1 - 1 / partner.divisor) * 100) : 0;
// 호출 방식: 웹하드에서 차감한 포인트(source)에서 전환 수수료를 뺀, 회원에게 적립할 스마일 포인트 (소수점 아래 버림)
export const callPoints = (partner, source) => Math.floor(source * (1000 - Math.round(feePercent(partner) * 10)) / 1000);

// 웹하드가 보낸 전환 1건을 받는다. transferId(웹하드 거래번호)가 같으면 다시 적립하지 않는다(재전송·중복 호출 방지).
export function transferIn(state, partnerId, input = {}) {
  const partner = partnerOf(state, partnerId) ?? fail('제휴사를 찾을 수 없습니다.', 404);
  const transferId = String(input.transferId ?? '').trim();
  if (!/^[\w.:-]{1,64}$/.test(transferId)) fail('transferId는 영문·숫자·_.:- 1~64자로 보내 주세요.', 400, { code: 'invalid_transfer_id' });
  const existing = state.transactions.filter(row => row.type === 'exchange' && row.partner === partnerId && row.transferId === transferId);
  if (existing.length) {
    // 같은 거래번호를 다른 회원·금액으로 다시 보내면 조용히 무시하지 않고 오류로 알린다 (웹하드 장부 불일치 조기 발견).
    // 일부만 확정하면 한 전환이 여러 행으로 나뉘므로, 행 하나가 아니라 거래번호 전체 합계와 비교한다.
    const first = transferView(state, partnerId, transferId);
    const differs = (input.source !== undefined && int(Number(input.source)) !== first.source) || (input.points !== undefined && int(Number(input.points)) !== first.points)
      || (input.member !== undefined && String(input.member).trim().toLowerCase() !== String(first.member ?? '').toLowerCase());
    if (differs) fail(`이미 받은 거래번호(${transferId})인데 회원 또는 금액이 처음 요청과 다릅니다. 새 전환이면 새 거래번호로 보내 주세요.`, 409, { code: 'transfer_conflict', transfer: first });
    return { duplicate: true, transfer: first };
  }
  if (!partner.active) fail(`${partner.name} 연동이 일시 중지되어 있습니다.`, 409, { code: 'partner_inactive' });
  const member = String(input.member ?? '').trim();
  const source = int(Number(input.source));
  const points = int(Number(input.points));
  if (!(source >= 1 && source <= 100000000) || !(points >= 1 && points <= source && points <= 10000000)) fail('source(웹하드 차감 포인트)와 points(수수료를 뺀 전환 포인트)를 1 이상의 정수로, points ≤ source로 보내 주세요.', 400, { code: 'invalid_amount' });
  const owner = member && verifiedOwner(state, partnerId, member, null);
  if (!owner) fail(`스마일 포인트에 ${partner.name} 계정을 연결한 회원이 아닙니다. 회원이 먼저 계정 연결을 마쳐야 합니다.`, 404, { code: 'member_not_linked' });
  if (owner.status !== 'active') fail('이용이 정지되었거나 탈퇴한 회원입니다.', 409, { code: 'member_unavailable' });
  const rate = Math.round(source / points * 100) / 100;
  const row = record(state, { userId: owner.id, type: 'exchange', flow: 'push', partner: partnerId, member: owner.links[partnerId].loginId, transferId, source, points, rate, status: 'held',
    ...(input.memo ? { memo: clip(input.memo, 40) } : {}) });
  notify(state, owner.id, `${partner.name}에서 ${points.toLocaleString('ko-KR')} P가 넘어왔어요. [포인트 확정]을 누르면 출금·쇼핑에 사용할 수 있습니다.`, 'app/user/exchange');
  return { duplicate: false, transfer: transferView(state, partnerId, transferId), row };
}
// 웹하드 거래번호 기준 요약 (확정 요청으로 나뉜 경우 합쳐서 보여 준다)
export function transferView(state, partnerId, transferId) {
  return summarizeTransfer(transferId, state.transactions.filter(row => row.type === 'exchange' && row.partner === partnerId && row.transferId === transferId));
}
// 제휴사의 전환 전체 요약을 원장 한 번만 훑어 만든다 (거래번호마다 원장을 다시 훑으면 건수가 늘수록 제곱으로 느려져 서버가 멈춘다).
// 최근에 받은 전환부터 돌려준다.
export function transferViews(state, partnerId) {
  const groups = new Map();
  for (const row of state.transactions) {
    if (row.type !== 'exchange' || row.partner !== partnerId || !row.transferId) continue;
    const list = groups.get(row.transferId);
    if (list) list.push(row); else groups.set(row.transferId, [row]);
  }
  return [...groups].map(([transferId, rows]) => summarizeTransfer(transferId, rows));
}
function summarizeTransfer(transferId, rows) {
  if (!rows.length) return null;
  const sum = status => rows.filter(row => row.status === status).reduce((s, row) => s + row.points, 0);
  const first = rows.reduce((a, b) => (a.date <= b.date ? a : b));
  return { transferId, member: first.member ?? null, source: rows.reduce((s, r) => s + r.source, 0), points: rows.reduce((s, r) => s + r.points, 0), receivedAt: first.date,
    unconfirmed: sum('held'), confirming: sum('confirming'), confirmed: sum('complete'), canceled: sum('canceled'),
    status: sum('held') ? 'unconfirmed' : sum('confirming') ? 'confirming' : sum('complete') ? 'confirmed' : 'canceled' };
}
// 확정할 만큼만 떼어 낸다: 원래 행은 남은 미확정 포인트로 줄이고, 떼어 낸 부분을 새 행으로 만든다.
function splitRow(state, row, points) {
  const source = Math.round(row.source * points / row.points);
  const piece = { ...row, id: nextId(state), points, source, splitFrom: row.splitFrom ?? row.id };
  row.points -= points;
  row.source -= source;
  state.transactions.splice(state.transactions.indexOf(row), 0, piece);
  return piece;
}
// 회원의 포인트 확정(전액 또는 일부). 출금 신청·쿠폰/상품권 구매 전에 이 단계를 거쳐야 사용 가능 포인트가 된다.
export function requestConfirm(state, userId, partnerId, amount) {
  user(state, userId);
  const partner = partnerOf(state, partnerId) ?? fail('제휴사를 찾을 수 없습니다.');
  if (!partner.active) fail(`${partner.name} 연동 점검 중이라 지금은 확정할 수 없습니다. 잠시 뒤 다시 시도해 주세요.`);
  const held = heldRows(state, userId, partnerId);
  const total = held.reduce((sum, row) => sum + row.points, 0);
  amount = int(Number(amount));
  if (!total) fail(`${partner.name}에서 넘어온 미확정 포인트가 없습니다.`);
  if (!(amount >= 1 && amount <= total)) fail(`확정할 포인트를 1 P 이상, 미확정 포인트(${total.toLocaleString('ko-KR')} P) 이내로 입력해 주세요.`);
  const id = nextId(state, 'CF');
  const now = new Date().toISOString();
  const pieces = [];
  let left = amount;
  for (const row of held) {
    if (!left) break;
    const piece = row.points > left ? splitRow(state, row, left) : row;
    Object.assign(piece, { status: 'confirming', confirmId: id, updated: now });
    left -= piece.points;
    pieces.push(piece);
  }
  const confirmation = { id, userId, partner: partnerId, member: pieces[0].member ?? account(state, userId).links?.[partnerId]?.loginId ?? null, points: amount, source: pieces.reduce((s, r) => s + r.source, 0),
    rows: pieces.map(row => row.id), transfers: pieces.map(row => ({ transferId: row.transferId ?? row.id, points: row.points, source: row.source })), status: 'pending', date: now };
  (state.confirmations ??= []).unshift(confirmation);
  if (partner.flow === 'call') {
    // 호출 방식(포인트리 호환 규격 등)에는 '사용 승인 요청' 호출이 없다. 자동 승인을 켠 웹하드는 바로 승인하고(고액·한도 초과는 2차 승인),
    // 끈 웹하드는 담당자가 대시보드에서 승인한다. 승인 결과는 웹하드에 상태 통지(매체승인·교환완료)로 알린다.
    if (partner.autoApprove) approveConfirm(state, autoActor(partnerId), id);
    else notify(state, 'partner:' + partnerId, `포인트 사용 승인 요청 ${amount.toLocaleString('ko-KR')} P (${confirmation.member ?? ''})`, 'app/partner/confirms');
    return confirmation;
  }
  queueWebhook(state, partnerId, 'points.confirm_requested', { confirmationId: id, member: confirmation.member, points: amount, source: confirmation.source, transfers: confirmation.transfers, requestedAt: now });
  notify(state, 'partner:' + partnerId, `포인트 사용 승인 요청 ${amount.toLocaleString('ko-KR')} P (${confirmation.member ?? ''})`, 'app/partner/confirms');
  return confirmation;
}
// 미확정 포인트가 있는 모든 웹하드를 한 번에 전액 확정한다.
export function requestConfirmAll(state, userId) {
  user(state, userId);
  const list = state.partners.filter(partner => partner.active && unconfirmedFor(state, userId, partner.id) > 0);
  if (!list.length) fail('확정할 미확정 포인트가 없습니다.');
  return list.map(partner => requestConfirm(state, userId, partner.id, unconfirmedFor(state, userId, partner.id)));
}
const confirmationOf = (state, actorId, id) => {
  const actor = actorOf(state, actorId);
  const item = (state.confirmations ?? []).find(entry => entry.id === id);
  if (!item || !actor || !(actor.role === 'admin' || (actor.role === 'partner' && actor.partnerId === item.partner))) fail('확정 요청을 찾을 수 없습니다.', 404);
  return { actor, item };
};
// 아직 입금되지 않은 정산금 = 확정 승인(회수 제외)된 포인트 합계 − 입금 확인된 정산서 금액. 제휴사 신용 한도 판단에 쓴다.
export function unsettledFor(state, partnerId) {
  const approved = state.transactions.filter(row => row.type === 'exchange' && row.partner === partnerId && row.status === 'complete' && !row.reversed).reduce((sum, row) => sum + row.points, 0);
  // 정산서 금액이 아니라 실제로 입금 확인된 금액만큼만 줄인다 (일부 입금이면 나머지는 계속 미입금).
  const paid = (state.statements ?? []).filter(item => item.partner === partnerId && item.status === 'paid').reduce((sum, item) => sum + (item.paidAmount ?? item.points), 0);
  return Math.max(0, approved - paid);
}
// 웹하드 전환 흐름의 사용 승인도 교환 신청과 같은 안전장치를 거친다: 고액 · 제휴사 일일 승인 한도 · 신용 한도(미입금 정산금)
export function confirmReview(state, item) {
  const partner = partnerOf(state, item.partner);
  const reasons = [];
  if (partner?.reviewOver > 0 && item.points > partner.reviewOver) reasons.push(`고액(${partner.reviewOver.toLocaleString('ko-KR')} P 초과)`);
  if (partner?.dailyLimit > 0 && approvedToday(state, item.partner) + item.points > partner.dailyLimit) reasons.push('제휴사 일일 승인 한도 초과');
  if (partner?.creditLimit > 0 && unsettledFor(state, item.partner) + item.points > partner.creditLimit) reasons.push(`신용 한도(미입금 정산금 ${partner.creditLimit.toLocaleString('ko-KR')}원) 초과`);
  return reasons.join(' · ');
}
// 웹하드의 사용 승인: 승인 대기 포인트를 사용 가능 포인트로 바꾼다. 같은 요청을 다시 승인하면 결과만 돌려준다(멱등).
// 웹하드가 승인해도 고액·한도 초과면 최고 관리자 2차 승인 후 반영한다 (item.partnerApproved · item.review).
export function approveConfirm(state, actorId, id) {
  const { actor, item } = confirmationOf(state, actorId, id);
  if (item.status === 'approved') return item;
  if (item.status !== 'pending') fail('이미 거절된 확정 요청입니다.', 409);
  if (actor.role === 'partner') {
    if (item.partnerApproved) return item;
    const review = confirmReview(state, item);
    if (review) {
      item.partnerApproved = { by: actorId, at: new Date().toISOString() };
      item.review = review;
      notify(state, 'admin', `2차 승인 필요: ${partnerOf(state, item.partner)?.name ?? ''} 포인트 확정 ${item.points.toLocaleString('ko-KR')} P (${review})`, 'app/admin/requests');
      log(state, actorId, '포인트 확정 1차 승인', item.id, `${account(state, item.userId)?.name ?? ''} · ${item.points.toLocaleString('ko-KR')} P · ${review} → 최고 관리자 2차 승인 대기`);
      return item;
    }
  }
  const now = new Date().toISOString();
  const owner = account(state, item.userId);
  const rows = item.rows.map(rowId => state.transactions.find(row => row.id === rowId)).filter(Boolean);
  for (const row of rows) Object.assign(row, { status: 'complete', updated: now, handler: actorId });
  // 첫 교환 보너스·추천 보너스·교환 이벤트는 확정 요청 1건(여러 전환을 묶었어도) 기준으로 한 번 계산한다.
  if (rows.length) afterExchange(state, { ids: rows.map(row => row.id), userId: item.userId, partner: item.partner, points: rows.reduce((sum, row) => sum + row.points, 0) }, owner);
  Object.assign(item, { status: 'approved', updated: now, by: actorId, ...(item.partnerApproved && actor.role === 'admin' ? { reviewedBy: actorId } : {}) });
  const partner = partnerOf(state, item.partner);
  notify(state, item.userId, `${partner?.name ?? ''} 포인트 ${item.points.toLocaleString('ko-KR')} P가 확정되었어요. 이제 출금·쿠폰·상품권 구매에 사용할 수 있습니다.`, 'app/user/overview');
  log(state, actorId, item.reviewedBy ? '포인트 확정 2차 승인' : '포인트 확정 승인', item.id, `${owner?.name ?? ''} · ${partner?.name ?? ''} · ${item.points.toLocaleString('ko-KR')} P${actor.role === 'admin' ? (item.reviewedBy ? ` · ${item.review}` : ' · 운영팀 처리') : ''}`);
  if (actor.role === 'admin') queueWebhook(state, item.partner, 'points.confirm_approved', { confirmationId: item.id, member: item.member, points: item.points, by: 'admin' });
  callNotices(state, rows);
  return item;
}
// 웹하드의 사용 거절: 포인트를 다시 미확정으로 돌려 회원이 다시 확정할 수 있게 한다.
export function rejectConfirm(state, actorId, id, reason = '') {
  const { actor, item } = confirmationOf(state, actorId, id);
  if (item.status !== 'pending') fail('이미 처리된 확정 요청입니다.', 409);
  reason = clip(reason, 100);
  if (!reason && actor.role === 'admin') fail('거절 사유를 입력해 주세요.');
  reason ||= '웹하드에서 사용 승인이 거절되었습니다.';
  const now = new Date().toISOString();
  for (const rowId of item.rows) {
    const row = state.transactions.find(entry => entry.id === rowId);
    if (row?.status === 'confirming') { Object.assign(row, { status: 'held', updated: now }); delete row.confirmId; }
  }
  Object.assign(item, { status: 'rejected', updated: now, by: actorId, reason });
  const partner = partnerOf(state, item.partner);
  notify(state, item.userId, `${partner?.name ?? ''} 포인트 확정 ${item.points.toLocaleString('ko-KR')} P가 승인되지 않아 미확정으로 돌아왔어요. 사유: ${reason}`, 'app/user/exchange');
  log(state, actorId, '포인트 확정 거절', item.id, `${account(state, item.userId)?.name ?? ''} · ${partner?.name ?? ''} · ${item.points.toLocaleString('ko-KR')} P · ${reason}`);
  if (actor.role === 'admin') queueWebhook(state, item.partner, 'points.confirm_rejected', { confirmationId: item.id, member: item.member, points: item.points, by: 'admin', reason });
  return item;
}
// 웹하드의 전환 취소: 아직 확정하지 않은 미확정 포인트만 취소할 수 있다.
// 거래번호(transferId)는 웹하드마다 따로 매기므로 항상 제휴사와 함께 찾는다. 웹하드 관리자는 자사, 최고 관리자는 partnerId로 지정한다.
export function cancelTransfer(state, actorId, transferId, reason = '', partnerId = '') {
  const actor = actorOf(state, actorId);
  if (actor?.role !== 'partner' && actor?.role !== 'admin') fail('권한이 없습니다.', 403);
  const matches = state.transactions.filter(row => row.type === 'exchange' && row.transferId === String(transferId));
  let scope = actor.role === 'partner' ? actor.partnerId : String(partnerId ?? '');
  if (actor.role === 'admin' && !scope) {
    const owners = [...new Set(matches.map(row => row.partner))];
    if (owners.length > 1) fail('같은 거래번호를 쓰는 웹하드가 여러 곳입니다. 거래 상세에서 다시 취소해 주세요.', 409);
    scope = owners[0] ?? '';
  }
  const rows = matches.filter(row => row.partner === scope);
  if (!rows.length) fail('전환 건을 찾을 수 없습니다.', 404);
  const held = rows.filter(row => row.status === 'held');
  if (!held.length) fail('확정 요청 중이거나 확정된 포인트는 취소할 수 없습니다.', 409);
  // 호출 방식 웹하드에는 교환 고유키 단위로만 되돌릴 수 있다 (금액을 나눠 되돌리는 호출이 없음).
  const viaCall = rows.some(row => row.call);
  if (viaCall && rows.some(row => row.status !== 'held')) fail('일부라도 확정을 요청했거나 확정된 전환은 취소할 수 없습니다. 웹하드에는 전환 1건 전체만 되돌릴 수 있습니다.', 409);
  reason = clip(reason, 100) || '웹하드 전환 취소';
  const now = new Date().toISOString();
  for (const row of held) Object.assign(row, { status: 'canceled', updated: now, handler: actorId, reason });
  const points = held.reduce((s, r) => s + r.points, 0);
  const partner = partnerOf(state, rows[0].partner);
  notify(state, rows[0].userId, `${partner?.name ?? ''}에서 넘어온 미확정 포인트 ${points.toLocaleString('ko-KR')} P가 취소되었습니다. 사유: ${reason}`, 'app/user/exchange');
  log(state, actorId, '전환 취소', String(transferId), `${account(state, rows[0].userId)?.name ?? ''} · ${points.toLocaleString('ko-KR')} P · ${reason}`);
  if (viaCall) queueWebhook(state, rows[0].partner, 'transfer.canceled', { transferId: String(transferId), member: rows[0].member ?? null, reason });
  return transferView(state, rows[0].partner, String(transferId));
}
// ───────── 호출 방식 웹하드 (포인트리 호환 규격 등) ─────────
// 웹하드가 우리 API를 부르는 대신, 우리 서버가 웹하드의 호출 주소를 직접 부른다 (webhard.mjs의 call 어댑터).
//   1) 계정 연결  : 회원이 웹하드 아이디·비밀번호를 입력 → 포인트 조회 호출이 성공하면 연결 (비밀번호는 저장하지 않는다)
//   2) 전환 신청  : 회원이 금액·비밀번호를 입력 → 교환신청 호출(웹하드 포인트 차감) → 성공하면 수수료를 뺀 포인트를 미확정으로 적립
//   3) 포인트 확정: 자동 승인(설정) 또는 웹하드 담당자 승인 → 사용 가능. 웹하드에는 상태 통지(매체승인 → 교환완료)를 보낸다
//   4) 취소       : 확정 전 전환 1건 전체를 되돌리면 웹하드에 신청취소 통지(포인트 복원)를 보낸다
// 서버는 호출 전에 '전환 시도'(callAttempts)를 먼저 저장한다. 응답을 받지 못하면(차감 여부 불명) 적립하지 않고
// 웹하드에 취소를 자동으로 보내며, 그래도 확인되지 않으면 최고 관리자가 외부 연동 화면에서 결과를 정한다.
const CALL_ID = /^[\w.@-]{2,30}$/;
const CALL_CANCEL_DELAY = 60000; // 응답 없음 → 늦게 도착한 교환신청과 엇갈리지 않게 1분 뒤 취소를 보낸다
const openAttempt = item => item.status === 'calling' || item.status === 'unknown';
export const callAttemptLabels = { calling: '웹하드 호출 중', done: '적립 완료', refused: '웹하드 거절', unknown: '확인 필요', voided: '취소 처리' };
const callPartnerOf = (state, partnerId) => {
  const partner = partnerOf(state, partnerId) ?? fail('제휴사를 찾을 수 없습니다.');
  if (partner.flow !== 'call') fail(`${partner.name}은(는) 아이디·비밀번호 방식으로 연동된 웹하드가 아닙니다.`);
  return partner;
};
// 호출 방식 웹하드 연결 테스트 (최고 관리자): 테스트용 웹하드 아이디·비밀번호로 포인트 조회를 한 번 불러 본다.
// 여기서는 입력을 확인하고 감사 기록만 남긴다. 실제 호출과 단계별 진단은 서버(server.mjs runProbe)가 한다. 비밀번호는 저장·기록하지 않는다.
export function probeStart(state, adminId, partnerId, loginId, password) {
  const actor = account(state, adminId);
  if (actor?.role !== 'admin') fail('최고 관리자만 연결 테스트를 할 수 있습니다.', 403);
  const partner = callPartnerOf(state, partnerId);
  const id = String(loginId ?? '').trim();
  if (!CALL_ID.test(id)) fail('테스트할 웹하드 아이디를 확인해 주세요. (영문·숫자 2~30자)');
  const pass = String(password ?? '');
  if (!pass || pass.length > 100) fail('테스트할 웹하드 비밀번호를 입력해 주세요.');
  log(state, adminId, '웹하드 연결 테스트', partner.name, `테스트 아이디 ${id.slice(0, 2)}${'•'.repeat(Math.max(1, id.length - 2))}`);
  return { loginId: id, partner };
}
// 실제 호출을 할 수 없을 때(데모 · 호출 주소 미등록)의 결과: 설정 상태만 알려 준다.
export function probeOffline(partner, demo) {
  const steps = [{ name: '호출 주소', ok: !!partner.callUrl, detail: partner.callUrl ? partner.callUrl.replace(/\?.*$/, '') : '등록되지 않음', hint: partner.callUrl ? '' : '정책 수정에서 웹하드 호출 주소를 입력해 주세요.' },
    { name: '웹하드 서버 IP', ok: !!partner.ip, detail: partner.ip || '등록되지 않음', hint: partner.ip ? '' : '운영 모드에서는 등록한 IP에서 온 디코딩 호출에만 답합니다. 정책 수정에서 웹하드 서버 IP를 입력해 주세요.' },
    { name: '웹하드 호출', ok: null, detail: demo && partner.callUrl ? '데모에서는 실제 웹하드를 부르지 않습니다.' : demo ? '데모: 호출 주소를 등록한 뒤 서버를 실행하면 실제로 불러 봅니다.' : '호출 주소가 없어 부르지 못했습니다.', hint: '' }];
  return { partner: partner.id, live: false, ok: false, steps };
}
// 웹하드 비밀번호는 호출에만 쓰고 어디에도 저장하지 않는다. 형식만 확인한다.
export function callPassword(value) {
  const password = String(value ?? '');
  if (!password || password.length > 100) fail('웹하드 비밀번호를 입력해 주세요.');
  return password;
}
// 교환 고유키(ex_code): 한국 시각 14자리 + 무작위 6자리 = 숫자 20자리. 제휴사 안에서 겹치지 않게 만든다.
const kstStamp = (date = new Date()) => new Date(date.getTime() + 9 * 3600000).toISOString().replace(/\D/g, '').slice(0, 14);
function newExCode(state, partnerId) {
  for (;;) {
    const code = kstStamp() + randomDigits(6);
    if (!(state.callAttempts ?? []).some(item => item.id === code) && !state.transactions.some(row => row.partner === partnerId && row.transferId === code)) return code;
  }
}
const attemptOf = (state, partnerId, id) => (state.callAttempts ?? []).find(item => item.id === String(id) && (!partnerId || item.partner === partnerId));

// 계정 연결 1단계: 입력값을 확인한다. 이어서 서버가 웹하드에 포인트 조회를 호출하고, 성공하면 callLinkFinish로 마친다.
export function callLinkStart(state, userId, partnerId, loginId) {
  const target = user(state, userId);
  const partner = callPartnerOf(state, partnerId);
  if (!partner.active) fail('현재 연결할 수 없는 제휴사입니다.');
  const id = String(loginId ?? '').trim();
  if (!CALL_ID.test(id)) fail('웹하드 아이디를 확인해 주세요. (영문·숫자 2~30자)');
  if (target.links[partnerId]?.verified) fail('이미 연결된 웹하드입니다.');
  if (verifiedOwner(state, partnerId, id, userId)) fail('이미 다른 회원이 연결한 웹하드 아이디입니다.');
  const today = kstDay();
  const tries = (target.linkTries ?? []).filter(item => item.day === today);
  if (tries.length >= 10) fail('오늘 연결 시도 횟수를 넘었습니다. 내일 다시 시도해 주세요.', 429);
  target.linkTries = [...tries, { day: today, partner: partnerId }];
  return { loginId: id };
}
// 계정 연결 2단계: 웹하드가 아이디·비밀번호를 확인해 준 뒤 연결을 마친다. balance는 조회로 받은 웹하드 보유 포인트(없으면 null).
export function callLinkFinish(state, userId, partnerId, loginId, balance = null) {
  const target = user(state, userId);
  const partner = callPartnerOf(state, partnerId);
  if (!target.links[partnerId]?.verified) {
    const known = Number.isSafeInteger(balance) && balance >= 0;
    finishLink(state, target, partner, String(loginId), known && !state.settings.mockWebhardBalance ? { balance, balanceAt: new Date().toISOString() } : {});
  }
  return { ...target.links[partnerId], balance: partnerAvailable(state, userId, partnerId) };
}
// 조회로 받은 웹하드 보유 포인트를 기억해 화면에 보여 준다.
export function callBalanceSave(state, userId, partnerId, balance) {
  const link = account(state, userId)?.links?.[partnerId];
  if (link?.verified && Number.isSafeInteger(balance) && balance >= 0 && !state.settings.mockWebhardBalance) Object.assign(link, { balance, balanceAt: new Date().toISOString() });
  return { balance: partnerAvailable(state, userId, partnerId) };
}
// 전환 신청 1단계: 금액을 확인하고 '전환 시도'를 남긴다 (이 시점에는 적립하지 않는다).
export function callExchangeStart(state, userId, partnerId, amount) {
  const target = user(state, userId);
  const partner = callPartnerOf(state, partnerId);
  if (!partner.active) fail(`${partner.name} 연동 점검 중이라 지금은 전환할 수 없습니다. 잠시 뒤 다시 시도해 주세요.`);
  const link = target.links[partnerId];
  if (!link?.verified) fail('먼저 웹하드 계정을 연결해 주세요.');
  amount = int(Number(amount));
  if (!(amount >= partner.min) || amount > 10000000) fail(`전환할 포인트는 ${partner.min.toLocaleString('ko-KR')} P 이상, 10,000,000 P 이하로 입력해 주세요.`);
  const points = callPoints(partner, amount);
  if (!(points >= 1)) fail('수수료를 빼면 넘어올 포인트가 없습니다. 금액을 확인해 주세요.');
  if (state.settings.mockWebhardBalance && amount > partnerAvailable(state, userId, partnerId)) fail('웹하드 보유 포인트가 부족합니다.');
  if ((state.callAttempts ?? []).some(item => item.userId === userId && item.partner === partnerId && openAttempt(item))) fail('앞서 신청한 전환의 결과를 확인하고 있습니다. 확인이 끝난 뒤 다시 신청해 주세요.', 409);
  const attempt = { id: newExCode(state, partnerId), userId, partner: partnerId, member: link.loginId, source: amount, points, feeRate: feePercent(partner), status: 'calling', date: new Date().toISOString() };
  (state.callAttempts ??= []).unshift(attempt);
  // 적립까지 끝난 시도는 통지 기록을 위해 남기고, 거절·취소로 끝난 시도는 최근 300건만 남긴다.
  let closed = 0;
  state.callAttempts = state.callAttempts.filter(item => !['refused', 'voided'].includes(item.status) || ++closed <= 300);
  return attempt;
}
function creditAttempt(state, attempt, balance) {
  const result = transferIn(state, attempt.partner, { transferId: attempt.id, member: attempt.member, source: attempt.source, points: attempt.points });
  for (const row of state.transactions) if (row.type === 'exchange' && row.partner === attempt.partner && row.transferId === attempt.id) row.call = true;
  Object.assign(attempt, { status: 'done', updated: new Date().toISOString() });
  delete attempt.reason;
  if (Number.isSafeInteger(balance)) callBalanceSave(state, attempt.userId, attempt.partner, balance);
  return result.row ?? state.transactions.find(row => row.type === 'exchange' && row.partner === attempt.partner && row.transferId === attempt.id);
}
function markUnknown(state, attempt, reason, deducted = false) {
  const partner = partnerOf(state, attempt.partner);
  Object.assign(attempt, { status: 'unknown', reason: clip(reason, 100), deducted, updated: new Date().toISOString() });
  queueWebhook(state, attempt.partner, 'transfer.canceled', { transferId: attempt.id, member: attempt.member, attempt: true, reason: '응답 확인 불가' }, { after: deducted ? 0 : CALL_CANCEL_DELAY });
  notify(state, attempt.userId, `${partner?.name ?? ''} 전환 신청 ${attempt.source.toLocaleString('ko-KR')} P의 결과를 확인하고 있어요. 웹하드에서 포인트가 차감됐다면 되돌린 뒤 알려 드릴게요.`, 'app/user/exchange');
  notify(state, 'admin', `확인 필요: ${partner?.name ?? ''} 전환 신청(교환 고유키 ${attempt.id}) — ${attempt.reason}. 웹하드에 취소를 자동으로 보냅니다.`, 'app/admin/integrations');
}
// 전환 신청 2단계: 웹하드 호출 결과를 반영한다.
//   outcome: { result: 'ok', balance? } | { result: 'refused', code, message } | { result: 'unknown', error }
export function callExchangeFinish(state, exCode, outcome = {}) {
  const attempt = attemptOf(state, '', exCode) ?? fail('전환 신청을 찾을 수 없습니다.', 404);
  if (attempt.status !== 'calling') return { attempt };
  if (outcome.result === 'ok') {
    try { return { attempt, row: creditAttempt(state, attempt, outcome.balance) }; }
    catch (error) {
      // 웹하드는 이미 차감했는데 우리 쪽에서 적립할 수 없게 된 경우(그 사이 회원 정지·연동 중지 등): 웹하드에 취소를 보내 포인트를 되돌린다.
      markUnknown(state, attempt, `적립 불가: ${error.message}`, true);
      return { attempt };
    }
  }
  if (outcome.result === 'refused') {
    Object.assign(attempt, { status: 'refused', code: clip(outcome.code, 8), message: clip(outcome.message, 120), updated: new Date().toISOString() });
    return { attempt };
  }
  markUnknown(state, attempt, `웹하드 응답 없음${outcome.error ? ` (${clip(outcome.error, 40)})` : ''}`);
  return { attempt };
}
// 서버가 멈췄다 켜지는 등으로 '호출 중'에 머문 시도는 결과를 알 수 없는 것으로 넘긴다.
export function sweepCallAttempts(state, now = Date.now(), olderThan = 90000) {
  let count = 0;
  for (const attempt of state.callAttempts ?? []) if (attempt.status === 'calling' && now - new Date(attempt.date) > olderThan) { markUnknown(state, attempt, '호출 결과를 기록하지 못함 (서버 재시작 등)'); count++; }
  return count;
}
// 승인된 전환을 웹하드에 알린다: 처음 승인될 때 매체승인(S), 그 전환이 모두 확정되면 교환완료(Y). 각각 한 번만 보낸다.
function callNotices(state, rows) {
  for (const transferId of new Set(rows.filter(row => row.call && row.transferId).map(row => row.transferId))) {
    const partnerId = rows.find(row => row.transferId === transferId).partner;
    const all = state.transactions.filter(row => row.type === 'exchange' && row.partner === partnerId && row.transferId === transferId);
    const holder = attemptOf(state, partnerId, transferId) ?? all[0];
    holder.queued ??= {};
    const data = { transferId, member: all[0].member ?? null };
    if (!holder.queued.S) { queueWebhook(state, partnerId, 'transfer.approved', data); holder.queued.S = true; }
    if (!holder.queued.Y && all.every(row => row.status === 'complete')) { queueWebhook(state, partnerId, 'transfer.completed', data); holder.queued.Y = true; }
  }
}
const noticeKinds = { 'transfer.approved': ['S', '매체승인'], 'transfer.completed': ['Y', '교환완료'], 'transfer.canceled': ['C', '신청취소'] };
// 서버가 상태 통지(매체승인·교환완료·신청취소)를 보낸 결과를 알려 준다. outcome: { ok, final, code }
export function callNoticeDone(state, hook, outcome = {}) {
  const [kind, label] = noticeKinds[hook?.event] ?? [];
  if (!kind) return;
  const transferId = String(hook.data?.transferId ?? '');
  const attempt = attemptOf(state, hook.partner, transferId);
  const partner = partnerOf(state, hook.partner);
  if (outcome.ok) {
    if (attempt) attempt.notices = { ...(attempt.notices ?? {}), [kind]: new Date().toISOString() };
    if (!hook.data?.attempt || !attempt) return;
    if (attempt.status === 'unknown') {
      Object.assign(attempt, { status: 'voided', updated: new Date().toISOString() });
      notify(state, attempt.userId, `${partner?.name ?? ''} 전환 신청 ${attempt.source.toLocaleString('ko-KR')} P는 처리되지 않았어요. 웹하드 포인트는 그대로이거나 되돌려졌습니다. 다시 신청해 주세요.`, 'app/user/exchange');
    } else if (attempt.status === 'done') {
      notify(state, 'admin', `주의: ${partner?.name ?? ''} 교환 고유키 ${transferId}는 적립으로 처리했는데 웹하드에는 취소가 전달됐습니다. 웹하드와 금액을 대조해 주세요.`, 'app/admin/integrations');
    }
    return;
  }
  if (!outcome.final) return;
  const waiting = attempt?.status === 'unknown' && hook.data?.attempt;
  notify(state, 'admin', `웹하드 통지 실패: ${partner?.name ?? ''} ${label} (교환 고유키 ${transferId}${outcome.code ? ` · 결과 코드 ${outcome.code}` : ''}). ${waiting ? '웹하드에 차감 여부를 확인한 뒤 외부 연동 화면에서 결과를 정해 주세요.' : '웹하드에 반영됐는지 직접 확인해 주세요.'}`, 'app/admin/integrations');
}
// 결과를 알 수 없는 전환 시도를 최고 관리자가 웹하드에 확인한 결과로 마감한다.
//   credit: 웹하드에서 차감된 것이 확인됨 → 미확정 포인트로 적립 · void: 차감되지 않았거나 이미 되돌림 → 적립하지 않고 닫는다
export function resolveCallAttempt(state, adminId, exCode, outcome, note) {
  admin(state, adminId);
  const attempt = attemptOf(state, '', exCode);
  if (!attempt || attempt.status !== 'unknown') fail('확인이 필요한 전환 신청이 아닙니다.', 409);
  note = clip(note, 100);
  if (!note) fail('확인 근거를 입력해 주세요.');
  if (!['credit', 'void'].includes(outcome)) fail('처리 결과를 선택해 주세요.');
  const partner = partnerOf(state, attempt.partner);
  // 아직 보내지 않은 자동 취소는 멈춘다 (적립으로 마감했는데 웹하드에서는 되돌리는 일을 막는다).
  for (const hook of state.webhooks ?? []) if (hook.partner === attempt.partner && hook.event === 'transfer.canceled' && hook.data?.transferId === attempt.id && ['queued', 'retry'].includes(hook.status)) Object.assign(hook, { status: 'skipped', error: '운영팀이 결과를 정함' });
  if (outcome === 'credit') creditAttempt(state, attempt);
  else {
    Object.assign(attempt, { status: 'voided', updated: new Date().toISOString() });
    notify(state, attempt.userId, `${partner?.name ?? ''} 전환 신청 ${attempt.source.toLocaleString('ko-KR')} P는 처리되지 않았어요. 웹하드 포인트를 확인한 뒤 다시 신청해 주세요.`, 'app/user/exchange');
  }
  attempt.resolved = { by: adminId, at: new Date().toISOString(), outcome, note };
  log(state, adminId, outcome === 'credit' ? '전환 시도 적립 처리' : '전환 시도 취소 처리', attempt.id, `${account(state, attempt.userId)?.name ?? ''} · ${partner?.name ?? ''} · ${attempt.source.toLocaleString('ko-KR')} P · ${note}`);
  return attempt;
}
// 회원이 아직 확정하지 않은 전환 1건을 웹하드로 되돌린다 (호출 방식 웹하드만).
export function cancelMyTransfer(state, userId, partnerId, transferId) {
  const target = user(state, userId);
  const rows = state.transactions.filter(row => row.type === 'exchange' && row.userId === userId && row.partner === String(partnerId ?? '') && row.transferId === String(transferId ?? ''));
  if (!rows.length || !rows.some(row => row.call)) fail('되돌릴 수 있는 전환 건을 찾을 수 없습니다.', 404);
  if (rows.some(row => row.status !== 'held')) fail('확정을 요청했거나 확정된 포인트가 있어 되돌릴 수 없습니다.', 409);
  const now = new Date().toISOString();
  const reason = '회원 요청으로 웹하드에 되돌림';
  for (const row of rows) Object.assign(row, { status: 'canceled', updated: now, handler: userId, reason });
  const points = rows.reduce((sum, row) => sum + row.points, 0);
  const partner = partnerOf(state, rows[0].partner);
  queueWebhook(state, rows[0].partner, 'transfer.canceled', { transferId: String(transferId), member: rows[0].member ?? null, reason });
  notify(state, userId, `${partner?.name ?? ''} 미확정 포인트 ${points.toLocaleString('ko-KR')} P를 되돌렸어요. ${partner?.name ?? '웹하드'} 포인트로 복원됩니다.`, 'app/user/exchange');
  notify(state, 'partner:' + rows[0].partner, `회원이 전환을 되돌렸습니다: ${points.toLocaleString('ko-KR')} P (${rows[0].member ?? ''})`, 'app/partner/transactions');
  log(state, userId, '전환 되돌리기', String(transferId), `${target.name} · ${partner?.name ?? ''} · ${points.toLocaleString('ko-KR')} P`);
  return transferView(state, rows[0].partner, String(transferId));
}

// 데모: 회원이 웹하드에서 전환을 신청한 것처럼 웹하드 API 호출을 흉내 낸다. (운영 환경에서는 사용할 수 없음)
export function simulateTransfer(state, userId, partnerId, amount) {
  user(state, userId);
  const partner = partnerOf(state, partnerId);
  if (!partner?.active) fail('현재 전환할 수 없는 제휴사입니다.');
  if (!account(state, userId).links[partnerId]?.verified) fail('먼저 웹하드 계정을 연결하고 인증을 완료해 주세요.');
  amount = int(Number(amount));
  const available = partnerAvailable(state, userId, partnerId);
  if (!(amount >= partner.min) || (available !== null && amount > available) || amount % partner.divisor || amount > 10000000) fail('웹하드 보유 포인트, 최소 금액과 전환 단위를 확인해 주세요.');
  return transferIn(state, partnerId, { transferId: 'DEMO-' + Date.now().toString(36) + randomChars('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 4), member: account(state, userId).links[partnerId].loginId, source: amount, points: amount / partner.divisor }).row;
}
// 데모: 자동 승인으로 설정된 웹하드의 사용 승인을 흉내 낸다 (실제로는 웹하드 서버가 승인 API를 호출).
export const mockConfirmQueue = state => state.settings.mockWebhardBalance ? (state.confirmations ?? []).filter(item => item.status === 'pending' && !item.partnerApproved && partnerOf(state, item.partner)?.demoAutoApprove) : [];
export function runMockConfirms(state) {
  const list = mockConfirmQueue(state);
  for (const item of list) {
    const manager = state.accounts.find(entry => entry.role === 'partner' && entry.partnerId === item.partner && entry.status === 'active') ?? state.accounts.find(entry => entry.role === 'admin');
    if (manager) approveConfirm(state, manager.id, item.id);
  }
  return list.length;
}

// ───────── 포인트 충전 (신용카드 등) ─────────
// 충전 포인트는 쿠폰·상품권 구매에만 사용하고 현금 출금·선물은 할 수 없다. 구매할 때 충전 포인트부터 차감한다.
export function chargedToday(state, userId) {
  const today = kstDay();
  return state.transactions.filter(row => row.userId === userId && row.type === 'charge' && ['pending', 'complete'].includes(row.status) && kstDay(row.date) === today).reduce((sum, row) => sum + row.points, 0);
}
export function startCharge(state, userId, amount, method = 'card') {
  user(state, userId);
  const s = state.settings;
  if (!s.chargeEnabled) fail('지금은 포인트 충전을 이용할 수 없습니다.');
  if (!chargeMethods[method]) fail('결제 수단을 선택해 주세요.');
  amount = int(Number(amount));
  if (!(amount >= s.chargeMinimum && amount <= s.chargeMaximum)) fail(`충전은 1회 ${s.chargeMinimum.toLocaleString('ko-KR')} ~ ${s.chargeMaximum.toLocaleString('ko-KR')} P 사이로 할 수 있습니다.`);
  if (amount % 100) fail('충전 금액은 100 P 단위로 입력해 주세요.');
  if (chargedToday(state, userId) + amount > s.dailyChargeLimit) fail(`하루 충전 한도(${s.dailyChargeLimit.toLocaleString('ko-KR')} P)를 넘었습니다.`);
  return record(state, { userId, type: 'charge', points: amount, status: 'pending', method, memo: chargeMethods[method] + ' 충전' });
}
const pendingCharge = (state, id) => state.transactions.find(row => row.id === id && row.type === 'charge' && row.status === 'pending') ?? fail('결제 대기 중인 충전을 찾을 수 없습니다.', 404);
// PG 결제 승인 결과가 확인되면 호출한다 (데모는 모의 PG가 바로 승인).
export function completeCharge(state, id, { ref = '', provider = '', amount } = {}) {
  const row = pendingCharge(state, id);
  if (amount !== undefined && Number(amount) !== row.points) fail('결제 금액이 충전 신청 금액과 다릅니다.', 409);
  const now = new Date().toISOString();
  Object.assign(row, { status: 'complete', updated: now, pg: { ...(row.pg ?? {}), provider: String(provider).slice(0, 30), ref: String(ref).slice(0, 80), paidAt: now } });
  queueTransactionAlert(state, row, 'charge_paid');
  notify(state, row.userId, `${row.points.toLocaleString('ko-KR')} P를 충전했어요. 쿠폰·상품권 구매에 사용할 수 있습니다.`, 'app/user/charge');
  return row;
}
export function failCharge(state, id, error = '') {
  const row = pendingCharge(state, id);
  Object.assign(row, { status: 'canceled', updated: new Date().toISOString(), reason: clip(error, 100) || '결제 실패' });
  return row;
}
// PG 결제 주문번호로 충전을 찾는다. 주문번호는 추측할 수 없는 무작위 값(pg.orderId)이며, 이전 버전의 충전은 거래번호를 그대로 썼다.
export const chargeOrderId = row => row.pg?.orderId ?? row.id;
export const chargeByOrder = (state, orderId) => state.transactions.find(row => row.type === 'charge' && chargeOrderId(row) === String(orderId ?? ''));
// 회원이 결제창을 닫고 남은 '결제 대기' 충전을 직접 닫는다. 결제창에서 돌아와 승인 확인 중인 건(결제 키 있음)은 닫을 수 없다.
export function closeCharge(state, userId, id) {
  user(state, userId);
  const row = state.transactions.find(item => item.id === id && item.type === 'charge' && item.userId === userId);
  if (!row || row.status !== 'pending') fail('결제 대기 중인 충전을 찾을 수 없습니다.', 404);
  if (row.pg?.paymentKey) fail('결제 승인 결과를 확인하고 있는 충전이라 닫을 수 없습니다. 1~2분 뒤 충전 내역을 확인해 주세요.', 409);
  return failCharge(state, row.id, '회원이 결제 대기를 닫음');
}
// 결제창에서 돌아온 결제 키를 대기 중인 충전에 기록한다 (승인 결과를 모를 때 이 키로 다시 조회).
export function chargePaymentKey(state, id, paymentKey, provider = '') {
  const row = pendingCharge(state, id);
  row.pg = { ...(row.pg ?? {}), paymentKey: String(paymentKey).slice(0, 200), provider: String(provider).slice(0, 30), returnedAt: new Date().toISOString() };
  return row;
}
// 결제창을 띄우고 돌아오지 않은(결제 키 없는) 충전은 maxAge가 지나면 자동으로 닫는다.
export function expireCharges(state, maxAge = 3600000, now = Date.now()) {
  const stale = state.transactions.filter(row => row.type === 'charge' && row.status === 'pending' && !row.pg?.paymentKey && now - Date.parse(row.date) > maxAge);
  for (const row of stale) failCharge(state, row.id, '결제 미완료 (시간 초과)');
  return stale.length;
}
// 관리자 충전 취소: 아직 쓰지 않은 충전 포인트만 취소한다.
// PG 연동 시에는 서버가 원장을 먼저 취소(포인트 묶기)한 뒤 PG 취소를 요청하고, 거절되면 revertChargeCancel로 되돌린다.
export function revertChargeCancel(state, id, error = '') {
  const row = state.transactions.find(item => item.id === id && item.type === 'charge' && item.status === 'canceled') ?? fail('취소된 충전을 찾을 수 없습니다.', 404);
  const reason = row.reason;
  Object.assign(row, { status: 'complete', updated: new Date().toISOString() });
  delete row.reason;
  delete row.handler;
  if (row.pg) delete row.pg.cancel;
  log(state, 'system', '충전 취소 되돌림', row.id, `PG 취소 실패로 원장 복구 · ${clip(error, 60)} · (요청 사유: ${reason ?? ''})`);
  return row;
}
export function chargeCancelNotice(state, id) {
  const row = state.transactions.find(item => item.id === id && item.type === 'charge');
  if (row) notify(state, row.userId, `충전 ${row.points.toLocaleString('ko-KR')} P가 취소되었습니다. 결제 취소는 카드사 사정에 따라 3~7영업일이 걸릴 수 있습니다. 사유: ${row.reason ?? ''}`, 'app/user/charge');
  return row;
}
export function cancelCharge(state, adminId, id, reason, { quiet = false } = {}) {
  admin(state, adminId);
  const row = state.transactions.find(item => item.id === id && item.type === 'charge') ?? fail('충전 건을 찾을 수 없습니다.', 404);
  if (row.status !== 'complete') fail('완료된 충전만 취소할 수 있습니다.');
  reason = clip(reason, 100);
  if (!reason) fail('취소 사유를 입력해 주세요.');
  const chargeBal = balances(state, row.userId);
  if (chargeBal.charged < row.points) fail('이미 사용한 충전 포인트가 있어 전액 취소할 수 없습니다.');
  if (chargeBal.available < row.points) fail(`회원의 사용 가능 포인트(${chargeBal.available.toLocaleString('ko-KR')} P)가 충전 금액보다 적어 취소하면 잔액이 마이너스가 됩니다. 잔액을 확인한 뒤 처리해 주세요.`);
  Object.assign(row, { status: 'canceled', updated: new Date().toISOString(), handler: adminId, reason });
  if (!quiet) chargeCancelNotice(state, row.id);
  log(state, adminId, '충전 취소', row.id, `${account(state, row.userId)?.name ?? ''} · ${row.points.toLocaleString('ko-KR')} P · ${reason}`);
  return row;
}

// ───────── 웹하드 정산서 ─────────
// 정산 금액 = 기간 안에 웹하드가 사용 승인한(확정 완료) 스마일 포인트 합계 (1 P = 1원). 회수된 건은 빠진다.
// 기간이 끝나면 최고 관리자가 정산서를 발행 → 웹하드가 확인(또는 이의 제기) → 입금되면 입금 확인.
export const settleCycles = { weekly: '주 1회 (월~일)', semimonthly: '월 2회 (1~15일 · 16일~말일)', monthly: '월 1회 (1일~말일)' };
const pad2 = n => String(n).padStart(2, '0');
export const dayAdd = (day, n) => { const t = new Date(day + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export function periodOf(cycle, day) {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (cycle === 'weekly') { const from = dayAdd(day, -((new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7)); return { from, to: dayAdd(from, 6) }; }
  if (cycle === 'semimonthly') return d <= 15 ? { from: `${y}-${pad2(m)}-01`, to: `${y}-${pad2(m)}-15` } : { from: `${y}-${pad2(m)}-16`, to: `${y}-${pad2(m)}-${pad2(last)}` };
  return { from: `${y}-${pad2(m)}-01`, to: `${y}-${pad2(m)}-${pad2(last)}` };
}
// 각 교환은 정산서 한 장에만 들어간다: 발행할 때 그 정산서 번호(row.settled)를 기록하고, 정산서를 취소하면 지운다.
// (정산 주기를 바꾸면 새 주기의 기간이 이미 발행한 기간과 겹칠 수 있다. 날짜만으로 고르면 같은 교환을 두 번 청구하게 된다.)
const settledIn = (state, row) => row.settled && (state.statements ?? []).some(item => item.id === row.settled && item.status !== 'canceled') ? row.settled : null;
// statementId: 그 정산서에 들어간 교환 + 아직 어느 정산서에도 들어가지 않은 교환. 생략하면 그 기간(from)으로 발행된 정산서를 찾아 쓴다. null이면 미청구 교환만.
export function statementRows(state, partnerId, from, to, statementId) {
  if (statementId === undefined) statementId = activeStatement(state, partnerId, from, to)?.id ?? null;
  return state.transactions.filter(row => {
    if (row.type !== 'exchange' || row.partner !== partnerId || row.status !== 'complete' || row.reversed) return false;
    const billed = settledIn(state, row);
    if (billed) return billed === statementId;
    const day = kstDay(row.updated ?? row.date);
    return day >= from && day <= to;
  });
}
// 정산서에 실제로 들어간 교환 (회수된 건 제외)
const billedRows = (state, item) => state.transactions.filter(row => row.settled === item.id && row.type === 'exchange' && row.status === 'complete' && !row.reversed);
export function statementTotals(state, partnerId, from, to, statementId) {
  const rows = statementRows(state, partnerId, from, to, statementId);
  return { count: rows.length, points: rows.reduce((s, r) => s + r.points, 0), source: rows.reduce((s, r) => s + r.source, 0) };
}
// 시작일과 종료일이 모두 같은 정산서만 '그 기간의 정산서'로 본다. 시작일만 보면, 주기를 바꾼 뒤(예: 월 2회 → 월 1회)
// 1~15일 정산서 때문에 1~말일 기간이 '이미 발행됨'이 되어 16일 이후 교환을 청구할 수 없게 된다.
const activeStatement = (state, partnerId, from, to) => (state.statements ?? []).find(item => item.partner === partnerId && item.from === from && item.to === to && item.status !== 'canceled');
// 최근 정산 기간 목록 (진행 중인 기간 포함). 거래도 정산서도 없는 지난 기간은 뺀다.
// 청구하지 않은 교환이 남은 기간은 count보다 오래됐어도 보여 준다 (발행을 놓친 정산금이 화면과 '받을 돈'에서 사라지지 않게).
export function statementPeriods(state, partnerId, count = 8) {
  const partner = partnerOf(state, partnerId);
  if (!partner) return [];
  const cycle = partner.settleCycle ?? 'monthly';
  const today = kstDay();
  const list = [];
  let period = periodOf(cycle, today);
  const changed = (record, live) => !!record && ((record.gross ?? record.points) !== live.points || record.count !== live.count);
  const issued = new Set((state.statements ?? []).filter(item => item.status !== 'canceled').map(item => item.id));
  let openFrom = today; // 아직 어느 정산서에도 들어가지 않은 가장 오래된 교환의 승인일
  for (const row of state.transactions) {
    if (row.type !== 'exchange' || row.partner !== partnerId || row.status !== 'complete' || row.reversed || issued.has(row.settled)) continue;
    const at = kstDay(row.updated ?? row.date);
    if (at < openFrom) openFrom = at;
  }
  let oldest = today;
  for (let i = 0; i < count || period.to >= openFrom; i++) {
    const record = activeStatement(state, partnerId, period.from, period.to) ?? null;
    const live = statementTotals(state, partnerId, period.from, period.to, record?.id ?? null);
    const current = period.to >= today;
    if (current || live.count || (record && i < count)) { list.push({ ...period, cycle: record?.cycle ?? cycle, current, live, record, changed: changed(record, live) }); if (i < count) oldest = period.from; }
    period = periodOf(cycle, dayAdd(period.from, -1));
  }
  // 정산 주기를 바꾸면 이전 주기로 발행한 정산서의 기간이 새 주기와 맞지 않아 목록에서 빠진다.
  // 입금 전 정산서는 기간과 관계없이, 입금 끝난 정산서는 목록 기간 안이면 함께 보여 준다 (입금 확인·이의 제기를 계속할 수 있게).
  for (const record of (state.statements ?? []).filter(item => item.partner === partnerId && item.status !== 'canceled')) {
    if (list.some(item => item.record === record) || (record.status !== 'issued' && record.to < oldest)) continue;
    const live = statementTotals(state, partnerId, record.from, record.to, record.id);
    list.push({ from: record.from, to: record.to, cycle: record.cycle ?? cycle, current: false, live, record, changed: changed(record, live) });
  }
  return list.sort((a, b) => b.from.localeCompare(a.from) || b.to.localeCompare(a.to));
}
// 받을 돈: 발행했지만 입금 전 + 기간이 끝났지만 아직 발행 전 + 진행 중인 기간 누적
export function receivables(state, partnerId) {
  const ids = partnerId ? [partnerId] : state.partners.map(p => p.id);
  const out = { issued: 0, unissued: 0, current: 0, paidThisMonth: 0, carry: 0 };
  const month = kstDay().slice(0, 7);
  for (const id of ids) {
    for (const period of statementPeriods(state, id, 12)) {
      if (period.current) out.current += period.live.points;
      else if (!period.record) out.unissued += period.live.points;
    }
    out.carry += pendingAdjust(state, id);
    for (const item of (state.statements ?? []).filter(s => s.partner === id)) {
      if (item.status === 'issued') out.issued += item.points;
      if (item.status === 'paid' && kstDay(item.paidAt).slice(0, 7) === month) out.paidThisMonth += item.paidAmount ?? item.points;
    }
  }
  return out;
}
export function issueStatement(state, adminId, partnerId, from) {
  admin(state, adminId);
  const partner = partnerOf(state, partnerId) ?? fail('제휴사를 찾을 수 없습니다.');
  const cycle = partner.settleCycle ?? 'monthly';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from))) fail('정산 기간을 확인해 주세요.');
  const period = periodOf(cycle, from);
  if (period.from !== from) fail('정산 주기와 맞지 않는 기간입니다. 화면을 새로 고친 뒤 다시 시도해 주세요.');
  if (period.to >= kstDay()) fail('정산 기간이 끝난 뒤에 발행할 수 있습니다.');
  if (activeStatement(state, partnerId, period.from, period.to)) fail('이미 발행한 정산서가 있습니다.');
  const rows = statementRows(state, partnerId, period.from, period.to, null); // 다른 정산서에 들어가지 않은 교환만
  const totals = { count: rows.length, points: rows.reduce((s, r) => s + r.points, 0), source: rows.reduce((s, r) => s + r.source, 0) };
  if (!totals.count) fail('이 기간에 정산할 거래가 없습니다.');
  state.statements ??= [];
  const base = `ST-${partnerId}-${period.from.replaceAll('-', '')}`;
  const id = state.statements.some(s => s.id === base) ? `${base}-${state.statements.filter(s => s.id.startsWith(base)).length + 1}` : base;
  const now = new Date().toISOString();
  // 입금 기한은 정산서를 발행한 날부터 센다. (기간 종료일부터 세면 늦게 발행한 정산서가 발행하자마자 '입금 기한 지남'이 된다)
  const due = dayAdd(kstDay(), partner.settleDue ?? 10);
  // 이전에 입금 끝난 정산서에서 회수된 교환이 있으면 이번 정산 금액에서 차감한다 (정산 금액보다 크면 남은 금액은 다음으로 넘김).
  const deductions = applyAdjust(state, partnerId, id, totals.points);
  const deduct = deductions.reduce((sum, item) => sum + item.points, 0);
  const points = totals.points - deduct;
  const record = { id, partner: partnerId, cycle, ...period, ...totals, gross: totals.points, deduct, points, ...(deduct ? { deductions: deductions.map(item => ({ exchangeId: item.exchangeId, statementId: item.statementId, points: item.points })) } : {}), status: 'issued', issuedAt: now, issuedBy: adminId, due, tagged: true };
  state.statements.unshift(record);
  for (const row of rows) row.settled = id;
  const note = deduct ? ` (승인 ${totals.points.toLocaleString('ko-KR')}원 − 회수 차감 ${deduct.toLocaleString('ko-KR')}원)` : '';
  notify(state, 'partner:' + partnerId, `${period.from} ~ ${period.to} 정산서가 발행되었습니다. 정산 금액 ${points.toLocaleString('ko-KR')}원${note} · 입금 기한 ${due}`, 'app/partner/statements');
  queueWebhook(state, partnerId, 'settlement.issued', { statementId: id, from: period.from, to: period.to, count: totals.count, amount: points, gross: totals.points, deduct, source: totals.source, due });
  log(state, adminId, '정산서 발행', partner.name, `${period.from}~${period.to} · ${totals.count}건 · ${points.toLocaleString('ko-KR')}원${note} · 기한 ${due}`);
  return record;
}
// ───────── 정산 조정: 발행된 정산서에 포함된 교환이 회수된 경우 ─────────
// 아직 차감하지 않은 조정 금액 합계
export const pendingAdjust = (state, partnerId) => (state.settleAdjust ?? []).filter(item => item.partner === partnerId && !item.applied).reduce((sum, item) => sum + item.points, 0);
// 대기 중인 조정을 먼저 생긴 순서로 room(정산 금액) 안에서 차감한다. 일부만 들어가면 나눠서 남은 금액은 다음 정산서로 넘긴다.
function applyAdjust(state, partnerId, statementId, room) {
  state.settleAdjust ??= [];
  const used = [];
  for (const item of state.settleAdjust.filter(entry => entry.partner === partnerId && !entry.applied)) {
    if (room <= 0) break;
    const take = Math.min(item.points, room);
    if (take < item.points) state.settleAdjust.push({ ...item, id: item.id + '-' + (state.settleAdjust.length + 1), points: item.points - take });
    Object.assign(item, { points: take, applied: statementId });
    room -= take;
    used.push(item);
  }
  return used;
}
// 교환 회수 시 호출: 입금 전 정산서는 금액을 다시 계산하고, 입금 끝난 정산서라면 다음 정산서에서 차감하도록 기록한다.
function settleReversal(state, row, actorId) {
  const day = kstDay(row.updated ?? row.date);
  const billed = settledIn(state, row);
  const item = billed ? statementOf(state, billed) : (state.statements ?? []).find(entry => entry.partner === row.partner && entry.status !== 'canceled' && !entry.tagged && entry.from <= day && day <= entry.to);
  if (!item) return null;
  state.settleAdjust ??= [];
  const name = partnerOf(state, row.partner)?.name ?? row.partner;
  const at = new Date().toISOString();
  const amount = row.points.toLocaleString('ko-KR');
  if (item.status === 'issued') {
    const before = item.points;
    const own = item.tagged ? billedRows(state, item) : statementRows(state, row.partner, item.from, item.to, item.id);
    const totals = { count: own.length, points: own.reduce((s, r) => s + r.points, 0), source: own.reduce((s, r) => s + r.source, 0) };
    let deduct = item.deduct ?? 0;
    if (deduct > totals.points) {
      // 차감할 금액이 새 정산 금액보다 크면 넘치는 만큼 다음 정산서로 돌려보낸다.
      state.settleAdjust.push({ id: `ADJ-${item.id}-back-${state.settleAdjust.length + 1}`, partner: row.partner, exchangeId: '', statementId: item.id, points: deduct - totals.points, at, by: actorId, note: '차감 이월' });
      deduct = totals.points;
    }
    Object.assign(item, { count: totals.count, source: totals.source, gross: totals.points, deduct, points: totals.points - deduct });
    item.adjustments = [...(item.adjustments ?? []), { at, by: actorId, exchangeId: row.id, points: -row.points }];
    delete item.ack; // 금액이 바뀌었으니 웹하드가 다시 확인한다
    notify(state, 'partner:' + row.partner, `${item.from} ~ ${item.to} 정산서에 포함된 교환 ${amount}원이 회수되어 정산 금액이 ${before.toLocaleString('ko-KR')}원 → ${item.points.toLocaleString('ko-KR')}원으로 조정되었습니다.`, 'app/partner/statements');
    queueWebhook(state, row.partner, 'settlement.adjusted', { statementId: item.id, before, amount: item.points, exchangeId: row.id, reason: 'exchange.reversed' });
    log(state, actorId, '정산서 금액 조정', name, `${item.from}~${item.to} · ${before.toLocaleString('ko-KR')}원 → ${item.points.toLocaleString('ko-KR')}원 (교환 ${row.id} 회수)`);
    return { statement: item.id, mode: 'recalculated' };
  }
  state.settleAdjust.push({ id: 'ADJ-' + row.id, partner: row.partner, exchangeId: row.id, statementId: item.id, points: row.points, at, by: actorId });
  notify(state, 'partner:' + row.partner, `입금 완료된 ${item.from} ~ ${item.to} 정산서에 포함된 교환 ${amount}원이 회수되었습니다. 다음 정산서에서 차감됩니다.`, 'app/partner/statements');
  notify(state, 'admin', `${name} 입금 완료 정산서(${item.from}~${item.to})에 포함된 교환 ${amount}원이 회수되어 다음 정산서에서 차감합니다.`, 'app/admin/statements');
  log(state, actorId, '정산 차감 예정', name, `${item.from}~${item.to} 정산서 · 교환 ${row.id} ${amount}원`);
  return { statement: item.id, mode: 'carried' };
}
const statementOf = (state, id) => (state.statements ?? []).find(item => item.id === id) ?? fail('정산서를 찾을 수 없습니다.', 404);
export function markStatementPaid(state, adminId, id, { amount, memo = '' } = {}) {
  admin(state, adminId);
  const item = statementOf(state, id);
  if (item.status !== 'issued') fail('발행 상태인 정산서만 입금 확인할 수 있습니다.');
  amount = amount === undefined || amount === '' ? item.points : int(Number(amount));
  if (!(amount >= 0 && amount <= 1000000000)) fail('입금 금액을 확인해 주세요.');
  memo = clip(memo, 100);
  if (amount !== item.points && !memo) fail('정산 금액과 입금 금액이 다르면 메모를 남겨 주세요.');
  Object.assign(item, { status: 'paid', paidAt: new Date().toISOString(), paidBy: adminId, paidAmount: amount, ...(memo ? { memo } : {}) });
  const partner = partnerOf(state, item.partner);
  notify(state, 'partner:' + item.partner, `${item.from} ~ ${item.to} 정산금 ${amount.toLocaleString('ko-KR')}원 입금이 확인되었습니다.`, 'app/partner/statements');
  // 웹하드 회계 시스템이 입금 확인을 자동으로 맞출 수 있게 발행·조정·취소와 같이 웹훅으로도 알린다.
  queueWebhook(state, item.partner, 'settlement.paid', { statementId: item.id, from: item.from, to: item.to, amount: item.points, paidAmount: amount, paidAt: item.paidAt });
  log(state, adminId, '정산 입금 확인', partner?.name ?? item.partner, `${item.from}~${item.to} · ${amount.toLocaleString('ko-KR')}원${amount !== item.points ? ` (정산 ${item.points.toLocaleString('ko-KR')}원 · ${memo})` : ''}`);
  return item;
}
export function cancelStatement(state, adminId, id, reason) {
  admin(state, adminId);
  const item = statementOf(state, id);
  if (item.status !== 'issued') fail('입금 전(발행) 정산서만 취소할 수 있습니다.');
  reason = clip(reason, 100);
  if (!reason) fail('취소 사유를 입력해 주세요.');
  Object.assign(item, { status: 'canceled', canceledAt: new Date().toISOString(), canceledBy: adminId, reason });
  for (const entry of state.settleAdjust ?? []) if (entry.applied === item.id) delete entry.applied; // 차감했던 조정은 다음 정산서로 돌아간다
  for (const row of state.transactions) if (row.settled === item.id) delete row.settled; // 들어 있던 교환은 다시 청구할 수 있게 된다
  notify(state, 'partner:' + item.partner, `${item.from} ~ ${item.to} 정산서가 취소되었습니다. 사유: ${reason}`, 'app/partner/statements');
  queueWebhook(state, item.partner, 'settlement.canceled', { statementId: item.id, reason });
  log(state, adminId, '정산서 취소', partnerOf(state, item.partner)?.name ?? item.partner, `${item.from}~${item.to} · ${reason}`);
  return item;
}
const partnerStatement = (state, actorId, id) => {
  const actor = actorOf(state, actorId); // 웹하드 담당자 또는 API 키로 인증한 웹하드 서버
  const item = (state.statements ?? []).find(entry => entry.id === id);
  if (!item || actor?.role !== 'partner' || actor.partnerId !== item.partner) fail('정산서를 찾을 수 없습니다.', 404);
  if (!['issued', 'paid'].includes(item.status)) fail('취소된 정산서입니다.');
  return { actor, item };
};
export function ackStatement(state, actorId, id) {
  const { actor, item } = partnerStatement(state, actorId, id);
  item.ack = { at: new Date().toISOString(), by: actorId };
  delete item.dispute;
  log(state, actorId, '정산서 확인', item.id, `${item.from}~${item.to} · ${item.points.toLocaleString('ko-KR')}원`);
  notify(state, 'admin', actor.api ? `${actor.name}로 ${item.from}~${item.to} 정산서를 확인했습니다.` : `${partnerOf(state, item.partner)?.name ?? ''} ${actor.name}님이 ${item.from}~${item.to} 정산서를 확인했습니다.`, 'app/admin/statements');
  return item;
}
export function disputeStatement(state, actorId, id, message) {
  const { actor, item } = partnerStatement(state, actorId, id);
  message = clip(message, 300);
  if (!message) fail('이의 내용을 입력해 주세요.');
  item.dispute = { at: new Date().toISOString(), by: actorId, message };
  delete item.ack;
  log(state, actorId, '정산서 이의 제기', item.id, message);
  notify(state, 'admin', `${partnerOf(state, item.partner)?.name ?? ''} ${item.from}~${item.to} 정산서 이의 제기: ${message}`, 'app/admin/statements');
  return item;
}

// ───────── 회원 관리 메모 (최고 관리자만 열람) ─────────
export function addMemo(state, adminId, userId, text) {
  admin(state, adminId);
  const me = account(state, adminId);
  const target = account(state, userId);
  if (!target || target.role !== 'user') fail('회원을 찾을 수 없습니다.');
  text = clip(text, 300);
  if (!text) fail('메모 내용을 입력해 주세요.');
  const memo = { id: 'M-' + Date.now().toString(36) + randomChars('abcdefghjkmnpqrstuvwxyz23456789', 3), userId, by: adminId, byName: me.name, text, at: new Date().toISOString() };
  (state.memos ??= []).unshift(memo);
  log(state, adminId, '회원 메모', target.name, text.slice(0, 40));
  return memo;
}
export function deleteMemo(state, adminId, id) {
  admin(state, adminId);
  const index = (state.memos ?? []).findIndex(item => item.id === id);
  if (index < 0) fail('메모를 찾을 수 없습니다.');
  const [memo] = state.memos.splice(index, 1);
  log(state, adminId, '회원 메모 삭제', account(state, memo.userId)?.name ?? '', memo.text.slice(0, 40));
}

// ───────── 확정 요청 보조 기능 ─────────
// 웹하드가 웹훅을 놓쳤을 때: 사용 요청(points.confirm_requested)을 다시 보낸다.
export function resendConfirm(state, actorId, id) {
  const { item } = confirmationOf(state, actorId, id);
  if (item.status !== 'pending') fail('승인 대기 중인 요청만 다시 보낼 수 있습니다.');
  if (partnerOf(state, item.partner)?.flow === 'call') fail('이 웹하드는 사용 요청을 보내지 않는 연동 방식입니다. 이 화면에서 직접 승인하거나 거절해 주세요.');
  const now = new Date().toISOString();
  queueWebhook(state, item.partner, 'points.confirm_requested', { confirmationId: item.id, member: item.member, points: item.points, source: item.source, transfers: item.transfers, requestedAt: item.date, resend: (item.resent ?? 0) + 1 });
  Object.assign(item, { resent: (item.resent ?? 0) + 1, resentAt: now });
  log(state, actorId, '확정 요청 재전송', item.id, `${partnerOf(state, item.partner)?.name ?? ''} · ${item.points.toLocaleString('ko-KR')} P · ${item.resent}회째`);
  return item;
}
// 여러 확정 요청을 한 번에 승인 (웹하드 관리자·최고 관리자)
export function approveConfirms(state, actorId, ids = []) {
  const list = [...new Set(Array.isArray(ids) ? ids : [])].slice(0, 200);
  if (!list.length) fail('승인할 요청을 선택해 주세요.');
  let done = 0, review = 0;
  for (const id of list) {
    const { item } = confirmationOf(state, actorId, id);
    if (item.status !== 'pending') continue;
    approveConfirm(state, actorId, id);
    if (item.status === 'approved') done++;
    else if (item.partnerApproved) review++;
  }
  return { done, review };
}

// ───────── 계좌·출금 ─────────
// 출금 계좌 등록 1단계(1원 인증): 계좌로 1원을 보내며 입금자명에 4자리 숫자를 넣고, 회원이 그 숫자를 입력하면 인증된다.
// 서버는 BANK_VERIFY_URL(지급대행·펌뱅킹 업체)이 있으면 그곳으로 송금을 요청하고, 없으면 최고 관리자가 확인 후 승인한다.
const BANK_TTL = 30 * 60000;
export function setBank(state, userId, { bank, number, holder }) {
  const target = user(state, userId);
  const digits = String(number ?? '').replace(/\D/g, '');
  if (!banks.includes(bank)) fail('은행을 목록에서 선택해 주세요.');
  if (digits.length < 10 || digits.length > 16) fail('계좌번호는 숫자 10~16자리로 입력해 주세요.');
  // 처음 등록할 때는 예금주(실명)를 직접 입력받는다. 1원 인증이 끝나면 회원 이름이 예금주 이름으로 확정된다
  // (카카오 등 소셜 가입 회원은 닉네임으로 가입되기 때문). 이미 인증된 계좌가 있으면 확정된 이름과 같아야 한다.
  const owner = String(holder ?? '').trim().replace(/\s+/g, ' ');
  if (target.bank?.verified) {
    if (owner !== target.name) fail(`예금주가 회원 이름(${target.name})과 일치해야 합니다. 이름이 바뀌었다면 고객센터로 문의해 주세요.`);
  } else if (!/^[가-힣A-Za-z][가-힣A-Za-z .]{0,18}[가-힣A-Za-z.]$/.test(owner)) fail('예금주는 통장에 적힌 실명(한글·영문 2~20자)으로 입력해 주세요.');
  if (state.transactions.some(row => row.userId === userId && row.type === 'withdrawal' && ['pending', 'processing'].includes(row.status))) fail('처리 중인 출금이 있어 계좌를 바꿀 수 없습니다.');
  if (state.accounts.some(item => item.id !== userId && item.bank?.bank === bank && item.bank?.number === digits)) fail('다른 계정에 등록된 계좌입니다. 고객센터로 문의해 주세요.');
  const today = kstDay();
  const tries = (target.bankTries ?? []).filter(day => day === today);
  if (tries.length >= 5) fail('오늘 계좌 인증 요청 횟수를 넘었습니다. 내일 다시 시도해 주세요.', 429);
  target.bankTries = [...tries, today];
  const code = randomDigits(4);
  target.bankRequest = { bank, number: digits, holder: owner, code, expires: Date.now() + BANK_TTL, attempts: 0, requestedAt: new Date().toISOString() };
  return { requested: true, bank, masked: '••••' + digits.slice(-4), holder: owner, rename: owner !== target.name, code, expiresAt: new Date(target.bankRequest.expires).toISOString() };
}
function finishBank(state, target) {
  const request = target.bankRequest;
  // 인증을 기다리는 사이 이전 계좌로 신청한 출금이 있으면, 그 출금이 끝난 뒤에 계좌를 바꾼다.
  // (먼저 바꾸면 거래에는 이전 계좌로 적혀 있는데 실제 이체는 새 계좌로 나간다)
  if (target.bank?.verified && state.transactions.some(row => row.userId === target.id && row.type === 'withdrawal' && ['pending', 'processing'].includes(row.status))) fail('이전 계좌로 신청한 출금이 처리 중입니다. 출금이 끝나거나 취소된 뒤 계좌를 바꿀 수 있습니다.', 409);
  if (state.accounts.some(item => item.id !== target.id && item.bank?.bank === request.bank && item.bank?.number === request.number)) fail('다른 계정에 등록된 계좌입니다. 고객센터로 문의해 주세요.');
  // 예금주 실명으로 회원 이름을 확정한다 (소셜 닉네임 → 실명). 이후에는 계좌가 있어 이름을 바꿀 수 없다.
  if (request.holder && request.holder !== target.name) {
    log(state, target.id, '회원 이름 확정', target.id, `${target.name} → ${request.holder} (출금 계좌 예금주)`);
    target.name = request.holder;
  }
  target.bank = { bank: request.bank, number: request.number, holder: request.holder || target.name, verified: true, verifiedAt: new Date().toISOString() };
  delete target.bankRequest;
  return target.bank;
}
export function confirmBank(state, userId, code) {
  const target = user(state, userId);
  const request = target.bankRequest ?? fail('인증 중인 계좌가 없습니다. 계좌를 다시 등록해 주세요.');
  if (request.expires < Date.now()) fail('인증 시간이 지났습니다. 계좌를 다시 등록해 주세요.');
  if (request.attempts >= 5) fail('인증번호를 5회 잘못 입력했습니다. 계좌를 다시 등록해 주세요.');
  if (String(code ?? '').trim() !== request.code) {
    request.attempts += 1;
    fail(`입금자명의 숫자 4자리가 일치하지 않습니다. (${5 - request.attempts}회 남음)`, 400, { keep: true });
  }
  return finishBank(state, target);
}
export function cancelBankRequest(state, userId) { delete user(state, userId).bankRequest; }
export function approveBank(state, adminId, userId) {
  admin(state, adminId);
  const target = account(state, userId);
  if (!target?.bankRequest) fail('인증 대기 중인 계좌가 없습니다.');
  const bank = finishBank(state, target);
  notify(state, target.id, `출금 계좌(${bank.bank} ••••${bank.number.slice(-4)}) 인증이 완료되었습니다.`, 'app/user/withdrawal');
  log(state, adminId, '계좌 인증 승인', target.id, `${target.name} · ${bank.bank} ••••${bank.number.slice(-4)}`);
  return { bank: bank.bank };
}
// 지급 담당 관리자가 출금 건의 실제 계좌번호를 확인한다 (화면 데이터에는 끝 4자리만 내려간다). 열람은 감사 기록에 남는다.
export function payoutAccount(state, adminId, id) {
  admin(state, adminId);
  const row = state.transactions.find(item => item.id === id && item.type === 'withdrawal') ?? fail('출금 건을 찾을 수 없습니다.');
  const owner = account(state, row.userId);
  if (!owner?.bank) fail('회원의 출금 계좌 정보가 없습니다.');
  log(state, adminId, '지급 계좌 열람', row.id, `${owner.name} · ${owner.bank.bank}`);
  return { bank: owner.bank.bank, number: owner.bank.number, holder: owner.bank.holder };
}
export function withdrawnToday(state, userId) {
  const today = kstDay();
  return state.transactions.filter(row => row.userId === userId && row.type === 'withdrawal' && ['pending', 'processing', 'complete'].includes(row.status) && kstDay(row.date) === today).reduce((sum, row) => sum + row.points, 0);
}
export function withdraw(state, userId, amount) {
  const target = user(state, userId);
  if (!target.bank?.verified) fail('본인 명의 출금 계좌를 먼저 등록해 주세요.');
  amount = int(Number(amount));
  const bal = balances(state, userId);
  const fee = feeFor(state, userId, amount);
  if (!(amount >= state.settings.withdrawalMinimum)) fail(`최소 ${state.settings.withdrawalMinimum.toLocaleString('ko-KR')} P부터 출금할 수 있습니다.`);
  if (amount > bal.available) fail('사용 가능 포인트가 부족합니다.');
  // 신용카드 등으로 충전한 포인트는 현금으로 출금할 수 없다.
  if (amount > bal.withdrawable) fail(cashoutBlockReason(bal, '출금'));
  if (amount <= fee) fail('출금액은 수수료보다 커야 합니다.');
  if (withdrawnToday(state, userId) + amount > state.settings.dailyWithdrawLimit) fail('일일 출금 한도를 초과했습니다.');
  const row = record(state, { userId, type: 'withdrawal', points: amount, fee, feeRate: feeRateFor(state, userId), status: 'pending', bank: target.bank.bank + ' ••••' + target.bank.number.slice(-4) });
  // 지급대행 연동 + 자동 승인 한도 이내면 심사 없이 바로 이체를 요청한다.
  const auto = state.settings.payoutMode === 'api' && state.settings.payoutAutoLimit > 0 && amount <= state.settings.payoutAutoLimit;
  if (auto) startPayout(row, 'auto');
  notify(state, 'admin', `${target.name}님 출금 신청 ${amount.toLocaleString('ko-KR')} P${auto ? ' (자동 승인 · 이체 요청)' : ''}`, 'app/admin/payouts');
  return row;
}

// ───────── 지급대행(펌뱅킹) 이체 ─────────
// 흐름: 신청(pending) → 승인 → 이체 중(processing, payout.queued → sent) → 입금 완료(complete) 또는 이체 실패(payout.failed)
// 실제 송금은 서버(server.mjs)의 지급대행 어댑터(payout.mjs)가 수행하고 결과를 payoutSent / payoutResult로 기록한다.
function startPayout(row, by) {
  const now = new Date().toISOString();
  row.status = 'processing';
  row.updated = now;
  row.handler = by;
  row.payout = { status: 'queued', attempts: 0, requestedAt: now };
}
export const payoutQueue = state => state.transactions.filter(row => row.type === 'withdrawal' && row.status === 'processing' && row.payout?.status === 'queued');
// 지급대행사에 보낼 이체 요청. transferId(거래번호)를 멱등 키로 써서 같은 출금이 두 번 송금되지 않게 한다.
export function payoutRequest(state, row) {
  const bank = account(state, row.userId)?.bank;
  if (!bank?.verified) return null;
  return { transferId: payoutTransferId(row), bank: bank.bank, bankCode: bankCodes[bank.bank] ?? '', accountNumber: bank.number, holder: bank.holder, amount: row.points - (row.fee ?? 0), memo: '스마일포인트' };
}
// 지급대행사에 보내는 거래번호. 처음에는 출금 거래번호 그대로 쓰고, 지급대행사가 '실패'로 확정한 이체를 다시 보낼 때만
// 뒤에 -R2, -R3…을 붙인다 (같은 번호를 다시 보내면 지급대행사가 이전 실패 결과를 그대로 돌려주거나 중복으로 거절하기 때문).
export const payoutTransferId = row => row.payout?.transferId ?? row.id;
// 결과 통지·조회에 온 거래번호로 출금을 찾는다. current: 지금 진행 중인 시도의 번호인지 (이전 시도의 늦은 통지 구분).
export function payoutByTransfer(state, transferId) {
  const id = String(transferId ?? '');
  const row = state.transactions.find(item => item.type === 'withdrawal' && (item.id === id || item.id === id.replace(/-R\d+$/, '')));
  return row ? { row, current: payoutTransferId(row) === id } : null;
}
const payoutRow = (state, id) => state.transactions.find(item => item.id === id && item.type === 'withdrawal' && item.status === 'processing' && item.payout) ?? fail('이체 중인 출금을 찾을 수 없습니다.', 404);
// 지급대행사가 요청을 접수함 (최종 결과는 웹훅 또는 상태 조회로 받는다)
export function payoutSent(state, id, { ref = '', provider = '' } = {}) {
  const row = payoutRow(state, id);
  if (row.payout.status === 'queued') payoutSending(state, id, provider);
  Object.assign(row.payout, { status: 'sent', ref: String(ref).slice(0, 80), provider: String(provider).slice(0, 30) });
  return row;
}
export function payoutSending(state, id, provider) {
  const row = payoutRow(state, id);
  Object.assign(row.payout, { status: 'sending', ref: '', provider: String(provider).slice(0, 30), sentAt: new Date().toISOString(), attempts: (row.payout.attempts ?? 0) + 1 });
  delete row.payout.error;
  return row;
}
// 이체 최종 결과. ok면 지급 완료, 아니면 이체 실패로 남기고 관리자가 재시도·수동 지급·반려 중 고른다.
export function payoutResult(state, id, { ok, ref, provider, error } = {}) {
  const row = payoutRow(state, id);
  const owner = account(state, row.userId);
  const now = new Date().toISOString();
  const amount = row.points.toLocaleString('ko-KR');
  if (row.payout.status === 'queued') row.payout.attempts = (row.payout.attempts ?? 0) + 1;
  if (ref) row.payout.ref = String(ref).slice(0, 80);
  if (provider) row.payout.provider = String(provider).slice(0, 30);
  if (ok) {
    row.status = 'complete';
    row.updated = now;
    Object.assign(row.payout, { status: 'paid', paidAt: now });
    delete row.payout.error;
    queueTransactionAlert(state, row, 'payout_paid');
    notify(state, row.userId, `출금 ${amount} P(실수령 ${(row.points - (row.fee ?? 0)).toLocaleString('ko-KR')}원)가 ${row.bank ?? '등록 계좌'}로 입금되었습니다.`, 'app/user/withdrawal');
    log(state, row.handler === 'auto' ? '자동 승인' : row.handler, '출금 지급', row.id, `${owner?.name} · ${amount} P · ${row.payout.provider || '지급대행'}${row.payout.ref ? ' ' + row.payout.ref : ''}`);
  } else {
    Object.assign(row.payout, { status: 'failed', confirmedUnpaid: true, failedAt: now, error: String(error || '이체 실패').slice(0, 100) });
    notify(state, 'admin', `이체 실패: ${owner?.name} · ${amount} P · ${row.payout.error}`, 'app/admin/payouts');
  }
  return row;
}
// 지급 결과를 알 수 없게 된 출금(응답 없음·시간 초과·조회 불가)을 '확인 중'으로 두고 운영팀에 한 번 알린다.
export function payoutChecking(state, id, reason = '') {
  const row = payoutRow(state, id);
  row.payout.status = 'checking';
  if (reason) row.payout.checkReason = String(reason).slice(0, 100);
  if (!row.payout.checkNotified) {
    row.payout.checkNotified = true;
    notify(state, 'admin', `지급 결과 확인 필요: ${account(state, row.userId)?.name ?? ''} · ${row.points.toLocaleString('ko-KR')} P · ${row.id}${reason ? ` (${String(reason).slice(0, 40)})` : ''} — 자동으로 다시 보내지 않았습니다.`, 'app/admin/payouts');
  }
  return row;
}
// 지급대행사 조회가 계속 안 될 때, 관리자가 지급대행사 관리 화면·통장 내역으로 직접 확인한 결과를 기록한다.
// outcome: paid(송금 확인 → 지급 완료) | unpaid(미송금 확인 → 이체 실패로 바꿔 재시도·수동 지급·반려 중 선택)
export function resolvePayout(state, adminId, id, outcome, note) {
  admin(state, adminId);
  const row = payoutRow(state, id);
  if (row.payout.status !== 'checking') fail('지급 결과 확인 중인 출금만 직접 확인 결과를 기록할 수 있습니다.');
  const memo = String(note ?? '').trim().slice(0, 100);
  if (memo.length < 2) fail('확인 근거를 입력해 주세요. (예: 지급대행사 관리 화면에서 미송금 확인)');
  if (outcome === 'paid') {
    Object.assign(row.payout, { status: 'sent', method: 'confirmed' });
    payoutResult(state, id, { ok: true, provider: row.payout.provider });
    log(state, adminId, '지급 결과 직접 확인', row.id, `송금 확인 → 지급 완료 · ${memo}`);
  } else if (outcome === 'unpaid') {
    const now = new Date().toISOString();
    Object.assign(row.payout, { status: 'failed', confirmedUnpaid: true, failedAt: now, error: `관리자 확인: 미송금 · ${memo}`.slice(0, 100) });
    log(state, adminId, '지급 결과 직접 확인', row.id, `미송금 확인 → 이체 실패로 전환 · ${memo}`);
  } else fail('확인 결과를 선택해 주세요.');
  return row;
}
const failedPayout = (state, id) => {
  const row = payoutRow(state, id);
  if (row.payout.status !== 'failed') fail('이체 실패 상태인 출금만 처리할 수 있습니다.');
  return row;
};
// check: 서버가 재시도 직전에 지급대행사에서 조회한 결과 { state: paid | failed | accepted | unknown, ref, error }.
// 이미 송금됐으면 완료로, 처리 중이면 결과 대기로 바꾸고 다시 보내지 않는다. 조회가 안 되면 재시도를 막는다.
export function retryPayout(state, adminId, id, check = null) {
  admin(state, adminId);
  const row = payoutRow(state, id);
  if (row.payout.status === 'checking' && !check) fail('지급 결과를 먼저 확인해 주세요.', 409);
  if (!['failed', 'checking'].includes(row.payout.status)) fail('결과 확인 중이거나 실패한 출금만 처리할 수 있습니다.');
  if (check?.state === 'unknown') fail(`지급대행사에서 이체 여부를 확인하지 못해 재시도를 멈췄습니다. 잠시 뒤 다시 시도하거나 지급대행사 관리 화면에서 확인해 주세요. (${String(check.error ?? '').slice(0, 60)})`, 503);
  if (check?.state === 'paid') {
    Object.assign(row.payout, { status: 'sent' });
    payoutResult(state, id, { ok: true, ref: check.ref, provider: row.payout.provider });
    log(state, adminId, '이체 재시도 전 조회', row.id, '지급대행사 확인 결과 이미 송금 완료 → 재전송 없이 완료 처리');
    return { ...row, retryOutcome: 'already_paid' };
  }
  if (check?.state === 'accepted') {
    Object.assign(row.payout, { status: 'sent', sentAt: new Date().toISOString(), ...(check.ref ? { ref: String(check.ref).slice(0, 80) } : {}) });
    delete row.payout.error;
    log(state, adminId, '이체 재시도 전 조회', row.id, '지급대행사에서 처리 중 → 재전송 없이 결과 대기');
    return { ...row, retryOutcome: 'in_progress' };
  }
  negativeGuard(state, row);
  // 지급대행사에 '실패'로 남은 이체는 새 번호로 다시 보낸다. 지급대행사에 기록이 없으면(none) 같은 번호로 보내 멱등 키가 이중 송금을 막게 한다.
  const renew = check?.state === 'failed';
  Object.assign(row.payout, { status: 'queued', requestedAt: new Date().toISOString(), ...(renew ? { transferId: `${row.id}-R${(row.payout.attempts ?? 1) + 1}` } : {}) });
  delete row.payout.error;
  log(state, adminId, '이체 재시도', row.id, `${account(state, row.userId)?.name ?? ''}${check ? ` · 지급대행사 조회: ${renew ? '실패 확인 → 새 거래번호 ' + row.payout.transferId : '미송금 확인'}` : ''}`);
  return { ...row, retryOutcome: 'requeued' };
}
// 이체가 실패한 출금을 반려하고 포인트를 돌려준다.
export function refundPayout(state, adminId, id, reason) {
  admin(state, adminId);
  const row = failedPayout(state, id);
  if (!String(reason ?? '').trim()) fail('반려 사유를 입력해 주세요.');
  Object.assign(row, { status: 'rejected', updated: new Date().toISOString(), handler: adminId, reason: String(reason).trim().slice(0, 100) });
  queueTransactionAlert(state, row, 'withdrawal_rejected');
  notify(state, row.userId, `출금 ${row.points.toLocaleString('ko-KR')} P 신청이 반려되어 포인트가 복원되었습니다. 사유: ${row.reason}`, 'app/user/withdrawal');
  log(state, adminId, '반려', row.id, `${account(state, row.userId)?.name} · ${row.points.toLocaleString('ko-KR')} P · 이체 실패 후 반려 · ${row.reason}`);
  return row;
}
// 관리자가 은행에서 직접 송금한 뒤 지급 완료로 마감한다.
export function completePayoutManually(state, adminId, id) {
  admin(state, adminId);
  const row = failedPayout(state, id);
  const now = new Date().toISOString();
  Object.assign(row, { status: 'complete', updated: now, handler: adminId });
  Object.assign(row.payout, { status: 'paid', method: 'manual', paidAt: now });
  queueTransactionAlert(state, row, 'payout_paid');
  notify(state, row.userId, `출금 ${row.points.toLocaleString('ko-KR')} P가 ${row.bank ?? '등록 계좌'}로 지급되었습니다.`, 'app/user/withdrawal');
  log(state, adminId, '출금 지급', row.id, `${account(state, row.userId)?.name} · ${row.points.toLocaleString('ko-KR')} P · 수동 지급`);
  return row;
}
// 모의 지급대행: 지급대행 API 키가 없는 데모 환경에서 이체 흐름을 그대로 보여 준다.
// 계좌번호가 0000으로 끝나면 이체 실패를 재현한다.
export function runMockPayouts(state) {
  const rows = payoutQueue(state);
  for (const row of rows) {
    const request = payoutRequest(state, row);
    if (!request) payoutResult(state, row.id, { ok: false, provider: '모의 지급대행', error: '출금 계좌를 확인할 수 없음' });
    else if (request.accountNumber.endsWith('0000')) payoutResult(state, row.id, { ok: false, provider: '모의 지급대행', error: '수취 계좌 오류 (모의)' });
    else payoutResult(state, row.id, { ok: true, provider: '모의 지급대행', ref: 'MOCK-' + row.id });
  }
  return rows.length;
}

// ───────── 쇼핑·쿠폰 ─────────
export function order(state, userId, productId, quantity = 1, supplierSku = null) {
  user(state, userId);
  const product = state.products.find(item => item.id === productId);
  quantity = int(quantity);
  if (!product?.active) fail('판매 중인 상품이 아닙니다.');
  if (!(quantity >= 1 && quantity <= 5)) fail('수량은 1~5개로 선택해 주세요.');
  if (product.stock < quantity) fail('재고가 부족합니다.');
  const bal = balances(state, userId);
  if (product.cost * quantity > bal.available) fail('사용 가능 포인트가 부족합니다.');
  product.stock -= quantity;
  const rows = [];
  // 충전 포인트 → 혜택 포인트 → 일반 포인트 순서로 사용한다 (출금 가능한 포인트를 최대한 남긴다).
  let chargeLeft = bal.charged, bonusLeft = bal.bonus;
  for (let i = 0; i < quantity; i++) {
    const fromCharge = Math.min(chargeLeft, product.cost);
    chargeLeft -= fromCharge;
    const fromBonus = Math.min(bonusLeft, product.cost - fromCharge);
    bonusLeft -= fromBonus;
    rows.push(record(state, { userId, type: 'coupon', product: productId, points: product.cost, status: supplierSku ? 'pending' : 'complete',
      ...(supplierSku ? { fulfillment: { operation: 'issue', sku: supplierSku, results: {} } } : {}),
      paid: { charge: fromCharge, bonus: fromBonus, point: product.cost - fromCharge - fromBonus }, supply: product.supplyPrice ?? null,
      coupon: { code: supplierSku ? '' : randomDigits(12), expires: supplierSku ? '' : new Date(Date.now() + 90 * day).toISOString(), used: false, revealed: false } }));
  }
  return rows;
}
export function usableCoupon(row, now = Date.now()) {
  return row.type === 'coupon' && row.status === 'complete' && !row.coupon?.used && Date.parse(row.coupon?.expires) > now;
}
// 쿠폰 만료 임박 알림: 쓰지 않은 쿠폰의 유효기간이 7일 이내·1일 이내로 남으면 회원에게 한 번씩 알린다 (서버가 1시간마다 확인).
// 같은 회원의 쿠폰이 여러 장이면 한 번에 묶어 알린다. 알린 단계는 쿠폰에 남겨 다시 알리지 않는다.
export function couponExpiryReminders(state, now = Date.now()) {
  const groups = new Map();
  for (const row of state.transactions) {
    if (!usableCoupon(row, now)) continue;
    const left = Date.parse(row.coupon.expires) - now;
    const stage = left <= day ? 1 : left <= 7 * day ? 7 : 0;
    if (!stage || (row.coupon.reminded && row.coupon.reminded <= stage)) continue;
    row.coupon.reminded = stage;
    const key = row.userId + ':' + stage;
    if (!groups.has(key)) groups.set(key, { userId: row.userId, stage, rows: [] });
    groups.get(key).rows.push(row);
  }
  let sent = 0;
  for (const { userId, stage, rows } of groups.values()) {
    if (account(state, userId)?.status !== 'active') continue;
    const first = rows.reduce((a, b) => (Date.parse(a.coupon.expires) <= Date.parse(b.coupon.expires) ? a : b));
    const name = state.products.find(item => item.id === first.product)?.name ?? '쿠폰';
    const until = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric' }).format(new Date(first.coupon.expires));
    notify(state, userId, `${name}${rows.length > 1 ? ` 외 ${rows.length - 1}장` : ''} 쿠폰의 유효기간이 ${stage === 1 ? '하루도 남지 않았어요' : '7일 이내로 남았어요'} (${until}까지). 기간이 지나면 쓸 수 없으니 잊지 말고 사용해 주세요.`, 'app/user/coupons');
    sent++;
  }
  return sent;
}
export function setCouponUsed(state, userId, id, used = true) {
  const row = state.transactions.find(item => item.id === id && item.userId === userId && item.type === 'coupon' && item.status === 'complete') ?? fail('쿠폰을 찾을 수 없습니다.');
  if (row.fulfillment && !row.coupon.revealed) fail('먼저 쿠폰 번호를 확인해 주세요.');
  row.coupon.used = !!used;
  if (used) row.coupon.revealed ||= new Date().toISOString();
  return row;
}
// 쿠폰 번호는 회원이 '번호 보기'를 누를 때 처음 공개한다. 번호를 본 쿠폰은 회원이 직접 취소·환불할 수 없다
// (매장에서 쓰고 취소해 포인트를 돌려받는 악용 방지). 실제 사용 여부는 쿠폰 공급사 API 연동 시 공급사가 확인한다.
export function revealCoupon(state, userId, id) {
  const row = state.transactions.find(item => item.id === id && item.userId === userId && item.type === 'coupon' && item.status === 'complete') ?? fail('쿠폰을 찾을 수 없습니다.');
  if (!row.coupon.revealed && Date.parse(row.coupon.expires) <= Date.now()) fail('유효기간이 지난 쿠폰입니다.');
  if (!row.coupon.revealed) row.coupon.revealed = new Date().toISOString();
  return { id: row.id, code: row.coupon.code, expires: row.coupon.expires };
}

// ───────── 출석·선물 ─────────
export function streak(state, userId, now = new Date()) {
  const days = new Set(state.attendance[userId] ?? []);
  let count = 0;
  let cursor = now.getTime();
  if (!days.has(kstDay(cursor))) cursor -= day;
  while (days.has(kstDay(cursor))) { count++; cursor -= day; }
  return count;
}
export function attend(state, userId, now = new Date()) {
  user(state, userId);
  const today = kstDay(now);
  const list = state.attendance[userId] ??= [];
  if (list.includes(today)) fail('오늘은 이미 출석했어요. 내일 다시 만나요!');
  list.push(today);
  const count = streak(state, userId, now);
  // 적립 포인트를 0으로 설정했으면 출석만 기록한다 (0 P 거래를 남기면 원장 점검에서 오류로 잡힌다).
  const rows = [];
  if (state.settings.attendancePoints > 0) rows.push(credit(state, userId, 'attendance', state.settings.attendancePoints, '출석체크'));
  if (count % 7 === 0 && state.settings.attendanceBonus > 0) rows.push(credit(state, userId, 'reward', state.settings.attendanceBonus, `${count}일 연속 출석 보너스`));
  return { count, points: rows.reduce((sum, row) => sum + row.points, 0) };
}
export function giftedToday(state, userId) {
  const today = kstDay();
  return state.transactions.filter(row => row.userId === userId && row.type === 'gift_out' && row.status === 'complete' && kstDay(row.date) === today).reduce((sum, row) => sum + row.points, 0);
}
export function gift(state, userId, email, amount, message = '') {
  const sender = user(state, userId);
  const receiver = byEmail(state, email);
  amount = int(amount);
  // 보내는 쪽 조건(교환 이력·금액·한도)을 먼저 확인하고, 받는 분 확인은 맨 마지막에 한다.
  // (받는 분부터 확인하면 금액 오류 문구가 달라져, 포인트를 쓰지 않고도 이메일 가입 여부를 알아낼 수 있다)
  if (!state.transactions.some(row => row.userId === userId && row.type === 'exchange' && row.status === 'complete')) fail('포인트 교환을 1회 이상 완료(확정)한 뒤 선물할 수 있습니다.');
  const giftBal = balances(state, userId);
  if (!(amount >= state.settings.giftMinimum) || amount > giftBal.available) fail(`선물은 ${state.settings.giftMinimum.toLocaleString('ko-KR')} P 이상, 사용 가능 포인트 이내로 보낼 수 있습니다.`);
  if (amount > giftBal.withdrawable) fail(cashoutBlockReason(giftBal, '선물'));
  if (giftedToday(state, userId) + amount > (state.settings.dailyGiftLimit ?? 100000)) fail('오늘 선물 한도를 넘었습니다.');
  // 받는 분이 없거나 받을 수 없는 계정이면 같은 문구로 안내한다 (가입 여부 노출 방지).
  if (!receiver || receiver.role !== 'user' || receiver.status !== 'active' || receiver.id === userId) fail('선물할 수 없는 이메일입니다. 받는 분의 가입 이메일을 확인해 주세요.');
  const memo = String(message).trim().slice(0, 40);
  // 선물 수수료(기본 0%): 보내는 금액에서 떼고 나머지를 받는 분에게 적립한다.
  const fee = giftFeeFor(state, userId, amount);
  if (fee >= amount) fail('선물 금액은 수수료보다 커야 합니다.');
  const row = record(state, { userId, type: 'gift_out', points: amount, status: 'complete', counterpart: receiver.id, memo, ...(fee ? { fee, feeRate: giftFeeRateFor(state, userId) } : {}) });
  record(state, { userId: receiver.id, type: 'gift_in', points: amount - fee, status: 'complete', counterpart: userId, memo });
  notify(state, receiver.id, `${sender.name}님이 ${(amount - fee).toLocaleString('ko-KR')} P를 선물했어요.${memo ? ' “' + memo + '”' : ''}`, 'app/user/activity');
  return row;
}

// ───────── 처리 권한·상태 변경 ─────────
export function visibleTransactions(state, viewer) {
  if (!viewer) return [];
  if (viewer.role === 'user') return state.transactions.filter(row => row.userId === viewer.id);
  if (viewer.role === 'partner') return state.transactions.filter(row => row.type === 'exchange' && row.partner === viewer.partnerId);
  return state.transactions;
}
export function canUpdate(row, viewer, status) {
  if (!row || !viewer || row.status !== 'pending') return false;
  // 회원은 교환·출금 신청만, 제휴사가 승인하기 전까지 취소할 수 있다.
  if (viewer.role === 'user') return status === 'canceled' && row.userId === viewer.id && ['exchange', 'withdrawal'].includes(row.type) && !row.partnerApproved;
  if (!['complete', 'rejected'].includes(status)) return false;
  if (viewer.role === 'admin') return ['exchange', 'withdrawal'].includes(row.type);
  return viewer.role === 'partner' && row.type === 'exchange' && row.partner === viewer.partnerId && !row.partnerApproved;
}
// 회수 등으로 잔액이 마이너스가 된 회원의 출금은 지급하지 않는다 (출금액은 신청 때 이미 잔액에서 빠져 있다).
export function negativeGuard(state, row) {
  const available = balances(state, row.userId).available;
  if (available < 0) fail(`교환 회수 등으로 이 회원의 잔액이 ${available.toLocaleString('ko-KR')} P(마이너스)입니다. 지급하지 말고 반려하거나, 잔액을 확인한 뒤 처리해 주세요.`, 409, { code: 'negative_balance' });
}
// 제휴사 승인 금액이 고액(reviewOver 초과)이거나 제휴사 일일 승인 한도(dailyLimit)·신용 한도(creditLimit)를 넘으면 바로 적립하지 않고 최고 관리자 2차 승인으로 넘긴다.
export function approvedToday(state, partnerId, today = kstDay()) {
  return state.transactions.filter(row => row.type === 'exchange' && row.partner === partnerId && row.status === 'complete' && kstDay(row.updated ?? row.date) === today).reduce((sum, row) => sum + row.points, 0);
}
function needsReview(state, row) {
  const partner = partnerOf(state, row.partner);
  const reasons = [];
  if (partner?.reviewOver > 0 && row.points > partner.reviewOver) reasons.push(`고액(${partner.reviewOver.toLocaleString('ko-KR')} P 초과)`);
  if (partner?.dailyLimit > 0 && approvedToday(state, row.partner) + row.points > partner.dailyLimit) reasons.push('제휴사 일일 승인 한도 초과');
  if (partner?.creditLimit > 0 && unsettledFor(state, row.partner) + row.points > partner.creditLimit) reasons.push(`신용 한도(미입금 정산금 ${partner.creditLimit.toLocaleString('ko-KR')}원) 초과`);
  return reasons.join(' · ');
}
export function update(state, actorId, id, status, reason = '') {
  const viewer = actorOf(state, actorId);
  const row = state.transactions.find(item => item.id === id);
  if (!canUpdate(row, viewer, status)) fail('이 거래는 해당 상태로 변경할 수 없습니다.');
  if (status === 'rejected' && !String(reason).trim()) fail('반려 사유를 입력해 주세요.');
  if (status === 'complete' && row.type === 'withdrawal') negativeGuard(state, row);
  const owner = account(state, row.userId);
  const amount = row.points.toLocaleString('ko-KR');
  if (status === 'complete' && row.type === 'exchange' && viewer.role === 'partner') {
    const review = needsReview(state, row);
    if (review) {
      row.partnerApproved = { by: actorId, at: new Date().toISOString() };
      row.review = review;
      notify(state, 'admin', `2차 승인 필요: ${partnerOf(state, row.partner)?.name} 교환 ${amount} P (${review})`, 'app/admin/requests');
      log(state, actorId, '교환 1차 승인', row.id, `${owner?.name} · ${amount} P · ${review} → 최고 관리자 2차 승인 대기`);
      return row;
    }
  }
  if (status === 'complete' && row.type === 'withdrawal' && state.settings.payoutMode === 'api') {
    // 지급대행 연동: 승인하면 이체를 요청하고, 입금이 확인되면 완료된다.
    startPayout(row, actorId);
    notify(state, row.userId, `출금 ${amount} P가 승인되어 계좌 이체를 요청했습니다. 입금되면 다시 알려 드릴게요.`, 'app/user/withdrawal');
    log(state, actorId, '출금 승인', row.id, `${owner?.name} · ${amount} P · 지급대행 이체 요청`);
    return row;
  }
  row.status = status;
  row.updated = new Date().toISOString();
  row.handler = actorId;
  if (reason) row.reason = clip(reason, 100);
  if (status === 'complete' && row.type === 'withdrawal') {
    row.payout = { status: 'paid', method: 'manual', paidAt: row.updated };
    queueTransactionAlert(state, row, 'payout_paid'); // 수동 지급도 지급대행과 같이 입금 완료 알림톡을 보낸다
  }
  if (status === 'canceled' && row.type === 'exchange') queueWebhook(state, row.partner, 'exchange.canceled', { exchangeId: row.id });
  // 최고 관리자가 교환을 처리하면 제휴사가 장부를 맞출 수 있도록 알린다.
  if (viewer.role === 'admin' && row.type === 'exchange') queueWebhook(state, row.partner, status === 'complete' ? 'exchange.completed' : 'exchange.rejected', { exchangeId: row.id, member: row.member ?? null, amount: row.source, points: row.points, by: 'admin', ...(row.reason ? { reason: row.reason } : {}) });
  if (status === 'complete' && row.type === 'exchange') afterExchange(state, row, owner);
  if (status === 'rejected' && row.type === 'withdrawal') queueTransactionAlert(state, row, 'withdrawal_rejected');
  if (status !== 'canceled') {
    const label = row.type === 'exchange' ? `${partnerOf(state, row.partner)?.name} 교환 ${amount} P` : `출금 ${amount} P`;
    notify(state, row.userId, status === 'complete' ? `${label}${row.type === 'exchange' ? '가 적립되었습니다.' : '가 지급되었습니다.'}` : `${label} 신청이 반려되었습니다. 사유: ${row.reason}`, 'app/user/activity');
    log(state, actorId, status === 'complete' ? (row.type === 'exchange' ? (row.partnerApproved ? '교환 2차 승인' : '교환 승인') : '출금 지급') : '반려', row.id, `${owner?.name} · ${amount} P${row.reason ? ' · ' + row.reason : ''}`);
  }
  return row;
}
export function bulkUpdate(state, actorId, ids, status, reason = '') {
  let done = 0;
  for (const id of ids) { update(state, actorId, id, status, reason); done++; }
  return done;
}
// 완료된 교환 회수: 제휴사 쪽 판매 취소·부정 적립 등으로 포인트를 되돌린다. 원장은 지우지 않고 '교환 회수' 차감 기록을 남긴다.
// 최고 관리자는 언제든, 웹하드 관리자는 자사 교환을 완료 후 30일 안에 회수할 수 있다. 이미 쓴 포인트라면 잔액이 마이너스가 될 수 있다.
export function reverseExchange(state, actorId, id, reason) {
  const actor = actorOf(state, actorId);
  const row = state.transactions.find(item => item.id === id && item.type === 'exchange');
  if (!row || !actor || !(actor.role === 'admin' || (actor.role === 'partner' && actor.partnerId === row.partner))) fail('교환 건을 찾을 수 없습니다.', 404);
  if (row.status !== 'complete') fail('완료된 교환만 회수할 수 있습니다.');
  if (row.reversed) fail('이미 회수한 교환입니다.');
  if (actor.role === 'partner' && Date.now() - new Date(row.updated ?? row.date) > 30 * day) fail('완료 후 30일이 지난 교환은 운영팀에 회수를 요청해 주세요.');
  reason = clip(reason, 100);
  if (!reason) fail('회수 사유를 입력해 주세요.');
  const before = balances(state, row.userId);
  row.reversed = { at: new Date().toISOString(), by: actorId, reason };
  // 회수는 원래 교환으로 받은 일반 포인트에서 먼저 뺀다 (이미 써서 모자라면 혜택·충전 포인트, 그래도 모자라면 마이너스).
  record(state, { userId: row.userId, type: 'reversal', points: row.points, status: 'complete', ref: row.id, partner: row.partner, memo: reason, handler: actorId, paid: deductionSplit(before, row.points) });
  notify(state, row.userId, `${partnerOf(state, row.partner)?.name} 교환 ${row.points.toLocaleString('ko-KR')} P가 회수되었습니다. 사유: ${reason}`, 'app/user/activity');
  log(state, actorId, '교환 회수', row.id, `${account(state, row.userId)?.name} · ${row.points.toLocaleString('ko-KR')} P · ${reason}`);
  // 웹하드에는 회수 통지가 먼저, 그로 인한 정산서 조정 통지가 뒤에 가도록 이 순서로 쌓는다.
  if (actor.role === 'admin') queueWebhook(state, row.partner, 'exchange.reversed', { exchangeId: row.id, member: row.member ?? null, amount: row.source, points: row.points, reason });
  settleReversal(state, row, actorId);
  clawEventBonus(state, row, actorId);
  clawReferralBonus(state, row, actorId);
  // 회수로 잔액이 마이너스가 됐는데 진행 중인 출금이 있으면 운영팀이 바로 알 수 있게 한다.
  const left = balances(state, row.userId).available;
  const open = state.transactions.filter(item => item.userId === row.userId && item.type === 'withdrawal' && ['pending', 'processing'].includes(item.status));
  if (left < 0 && open.length) notify(state, 'admin', `주의: ${account(state, row.userId)?.name ?? ''}님 잔액이 회수로 ${left.toLocaleString('ko-KR')} P가 되었습니다. 진행 중인 출금 ${open.length}건(${open.reduce((s, item) => s + item.points, 0).toLocaleString('ko-KR')} P)을 확인해 주세요.`, 'app/admin/payouts');
  return row;
}

// ───────── 최고 관리자 ─────────
const admin = (state, id) => account(state, id)?.role === 'admin' || fail('최고 관리자 권한이 필요합니다.');
export function adjust(state, adminId, userId, amount, reason) {
  admin(state, adminId);
  amount = int(amount);
  if (!amount || Math.abs(amount) > 1000000) fail('조정 포인트는 0이 아닌 ±1,000,000 이내로 입력해 주세요.');
  if (!String(reason ?? '').trim()) fail('조정 사유를 입력해 주세요.');
  if (account(state, userId)?.role !== 'user') fail('회원을 찾을 수 없습니다.');
  if (account(state, userId).status === 'deleted') fail('탈퇴한 회원의 포인트는 조정할 수 없습니다.');
  const before = balances(state, userId);
  if (amount < 0 && before.available + amount < 0) fail('차감 후 잔액이 0보다 작아집니다.');
  const row = record(state, { userId, type: 'adjust', points: amount, status: 'complete', memo: String(reason).trim().slice(0, 60), handler: adminId, ...(amount < 0 ? { paid: deductionSplit(before, -amount) } : {}) });
  notify(state, userId, `관리자 포인트 ${amount > 0 ? '지급' : '차감'}: ${Math.abs(amount).toLocaleString('ko-KR')} P (${row.memo})`, 'app/user/activity');
  log(state, adminId, '포인트 조정', userId, `${amount > 0 ? '+' : ''}${amount.toLocaleString('ko-KR')} P · ${row.memo}`);
  return row;
}
// 회원별 개별 수수료율: 값을 넣으면 그 회원에게 전체 설정 대신 적용하고, 비우면 전체 설정을 따른다.
export function setMemberFees(state, adminId, userId, input = {}) {
  admin(state, adminId);
  const target = account(state, userId);
  if (!target || target.role !== 'user' || target.status === 'deleted') fail('회원을 찾을 수 없습니다.');
  const fees = { ...(target.fees ?? {}) };
  const changes = [], applied = [];
  for (const [kind, label] of Object.entries(feeKinds)) {
    if (input[kind] === undefined) continue;
    const before = typeof fees[kind] === 'number' ? fees[kind] : null;
    let after = null;
    if (input[kind] !== '' && input[kind] !== null) {
      const rate = Number(input[kind]);
      if (!Number.isFinite(rate) || rate < 0 || rate > 30) fail(`${label}율은 0~30% 사이로 입력해 주세요. 비우면 전체 설정을 따릅니다.`);
      after = Math.round(rate * 100) / 100;
    }
    if (before === after) continue;
    if (after === null) delete fees[kind]; else fees[kind] = after;
    changes.push(`${label} ${before === null ? '전체 설정' : percent(before)} → ${after === null ? '전체 설정' : percent(after)}`);
    applied.push(kind);
  }
  if (!changes.length) return target;
  if (Object.keys(fees).length) target.fees = fees; else delete target.fees;
  log(state, adminId, '회원 개별 수수료', userId, `${target.name} · ${changes.join(' · ')}`);
  // 회원에게는 바뀐 뒤 실제로 적용되는 수수료율을 알려 준다.
  const now = { withdraw: () => feeRateFor(state, userId), gift: () => giftFeeRateFor(state, userId) };
  notify(state, userId, `수수료 안내: ${applied.map(kind => `${feeKinds[kind]} ${percent(now[kind]())}`).join(' · ')}가 적용됩니다.`, 'app/user/withdrawal');
  return target;
}
export function setMemberStatus(state, adminId, userId, status) {
  admin(state, adminId);
  const target = account(state, userId);
  if (!target || target.role !== 'user' || target.status === 'deleted' || !['active', 'suspended'].includes(status)) fail('회원 상태를 바꿀 수 없습니다.');
  target.status = status;
  log(state, adminId, status === 'active' ? '이용 정지 해제' : '이용 정지', userId, target.name);
}
export function updatePartner(state, adminId, partnerId, { divisor, min, active, dailyLimit, reviewOver, creditLimit, ip, flow, demoAutoApprove, settleCycle, settleDue, signedRequests, webhook, adapter, instantReply, callUrl, autoApprove, feeRate }) {
  admin(state, adminId);
  const partner = partnerOf(state, partnerId) ?? fail('제휴사를 찾을 수 없습니다.');
  divisor = int(Number(divisor)); min = int(Number(min));
  dailyLimit = dailyLimit === undefined ? partner.dailyLimit : int(Number(dailyLimit));
  reviewOver = reviewOver === undefined ? partner.reviewOver : int(Number(reviewOver));
  if (!(divisor >= 1 && divisor <= 20)) fail('교환 비율은 1~20 사이로 입력해 주세요.');
  // 호출 방식은 교환 비율 대신 전환 수수료율(%)로 계산하므로 최소 금액이 비율의 배수일 필요가 없다.
  const nextFlow = ['push', 'pull', 'call'].includes(flow) ? flow : partner.flow;
  // 호출 방식으로 넘겨받은 전환이 아직 끝나지 않았는데 방식을 바꾸면, 그 전환의 취소·완료를 웹하드에 알릴 길이 없어진다.
  if (partner.flow === 'call' && nextFlow !== 'call') {
    const open = (state.callAttempts ?? []).some(item => item.partner === partnerId && openAttempt(item));
    const moving = state.transactions.some(row => row.type === 'exchange' && row.partner === partnerId && row.call && ['held', 'confirming'].includes(row.status));
    if (open || moving) fail('확정 전이거나 결과를 확인 중인 전환이 있어 연동 방식을 바꿀 수 없습니다. 미확정 포인트가 모두 확정·취소된 뒤 바꿔 주세요.');
  }
  if (nextFlow === 'call' ? !(min >= 1 && min <= 10000000) : (!(min >= divisor) || min % divisor || min > 10000000)) fail(nextFlow === 'call' ? '최소 신청 금액은 1 P 이상으로 입력해 주세요.' : '최소 금액은 교환 비율의 배수여야 합니다.');
  creditLimit = creditLimit === undefined || creditLimit === '' ? (partner.creditLimit ?? 0) : int(Number(creditLimit));
  if (!(dailyLimit >= 0 && dailyLimit <= 1e9) || !(reviewOver >= 0 && reviewOver <= 1e9) || !(creditLimit >= 0 && creditLimit <= 1e10)) fail('일일 승인 한도, 2차 승인 기준, 신용 한도는 0 이상의 정수로 입력해 주세요. (0은 제한 없음)');
  const before = `${partner.divisor}:1 · 최소 ${partner.min}`;
  Object.assign(partner, { divisor, min, active: !!active, dailyLimit, reviewOver, creditLimit });
  if (ip !== undefined) partner.ip = parseIpList(ip);
  if (['push', 'pull', 'call'].includes(flow)) partner.flow = flow;
  if (demoAutoApprove !== undefined) partner.demoAutoApprove = !!demoAutoApprove;
  // 호출 방식(포인트리 호환 규격 등): 웹하드 호출 주소 · 전환 수수료율(%) · 포인트 확정 자동 승인
  if (callUrl !== undefined && String(callUrl ?? '').trim() !== (partner.callUrl ?? '')) {
    partner.callUrl = String(callUrl ?? '').trim() ? callUrlOf(callUrl) : '';
    log(state, adminId, '웹하드 호출 주소 변경', partner.name, partner.callUrl || '(삭제)');
  }
  if (feeRate !== undefined && feeRate !== '' && feeRate !== null) {
    const rate = Number(feeRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 95) fail('전환 수수료율은 0~95% 사이로 입력해 주세요.');
    partner.feeRate = Math.round(rate * 10) / 10;
  }
  if (autoApprove !== undefined) partner.autoApprove = !!autoApprove;
  if (partner.flow === 'call' && partner.active && !partner.callUrl && !state.settings.mockWebhardBalance) fail('웹하드 호출 주소를 입력해야 교환 서비스를 운영할 수 있습니다.');
  if (signedRequests !== undefined) partner.signedRequests = !!signedRequests; // API 요청 서명 필수 (서명 키 = 웹훅 서명 키)
  // 웹훅 응답으로 바로 승인·거절 받기: 웹하드가 사용 요청 웹훅에 결과를 바로 돌려주는 방식으로 연동할 때만 켠다.
  if (instantReply !== undefined && !!instantReply !== !!partner.instantReply) {
    partner.instantReply = !!instantReply;
    log(state, adminId, '웹훅 즉시 응답', partner.name, partner.instantReply ? '켬' : '끔');
  }
  // 연동 규격(webhard.mjs 어댑터): 표준 규격이 아닌 업체만 바꾼다. 서버에 있는 어댑터인지는 server.mjs가 확인한다.
  if (adapter !== undefined && String(adapter || 'standard') !== (partner.adapter ?? 'standard')) {
    if (!/^[a-z0-9][a-z0-9_-]{1,29}$/.test(String(adapter || 'standard'))) fail('연동 규격을 확인해 주세요.');
    partner.adapter = String(adapter || 'standard');
    log(state, adminId, '연동 규격 변경', partner.name, partner.adapter);
  }
  // 웹훅 주소: 웹하드 담당자가 대시보드에 로그인하지 않는 업체는 운영팀이 받아서 등록한다. 빈 값이면 지운다.
  if (webhook !== undefined && String(webhook ?? '').trim() !== (partner.webhook ?? '')) {
    partner.webhook = String(webhook ?? '').trim() ? webhookUrl(webhook) : '';
    log(state, adminId, '웹훅 변경', partner.name, partner.webhook || '(삭제)');
  }
  if (settleCycle !== undefined) {
    if (!settleCycles[settleCycle]) fail('정산 주기를 선택해 주세요.');
    if (settleCycle !== (partner.settleCycle ?? 'monthly') && (state.statements ?? []).some(item => item.partner === partnerId && item.status === 'issued')) fail('입금 전 정산서가 있으면 정산 주기를 바꿀 수 없습니다. 입금 확인 또는 취소 후 바꿔 주세요.');
    partner.settleCycle = settleCycle;
  }
  if (settleDue !== undefined && settleDue !== '') {
    const due = int(Number(settleDue));
    if (!(due >= 0 && due <= 60)) fail('입금 기한은 정산서 발행일로부터 0~60일 사이로 입력해 주세요.');
    partner.settleDue = due;
  }
  log(state, adminId, '제휴사 정책 변경', partner.name, `${before} → ${divisor}:1 · 최소 ${min} · 일일 한도 ${dailyLimit || '없음'} · 2차 승인 ${reviewOver ? reviewOver + ' P 초과' : '없음'} · 신용 한도 ${creditLimit ? creditLimit + '원' : '없음'} · ${partner.flow === 'call' ? `웹하드 호출 방식 · 전환 수수료 ${percent(feePercent(partner))} · 확정 ${partner.autoApprove ? '자동 승인' : '담당자 승인'}` : partner.flow === 'pull' ? '스마일 신청 방식' : '웹하드 전환 방식'} · 요청 서명 ${partner.signedRequests ? '필수' : '선택'} · 허용 IP ${partner.ip ? partner.ip.split(',').length + '개' : '없음'} · ${active ? '운영' : '중지'}`);
}
// 제휴사 API 허용 IP: 쉼표·공백으로 여러 개 (최대 10개). 저장은 쉼표로 이어 붙인 문자열.
export function parseIpList(text) {
  const list = [...new Set(String(text ?? '').split(/[\s,]+/).map(item => item.trim()).filter(Boolean))];
  if (list.length > 10) fail('허용 IP는 10개까지 등록할 수 있습니다.');
  for (const item of list) if (!/^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]{2,39})$/i.test(item) || (item.includes('.') && item.split('.').some(n => Number(n) > 255))) fail(`허용 IP 형식이 올바르지 않습니다: ${item}`);
  return list.join(',');
}
export const ipAllowed = (partner, address) => {
  const list = String(partner?.ip ?? '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
  const plain = String(address ?? '').toLowerCase().replace(/^::ffff:/, '');
  return !list.length || list.includes(plain);
};
// 공급사 상품 코드(SKU): 쿠폰 공급사 커넥터가 발행을 요청할 때 쓰는 코드. 비우면 미연결(운영 모드에서 판매되지 않음).
const skuOf = value => {
  if (value === undefined || value === null) return undefined;
  const sku = String(value).trim();
  if (sku && !/^[\w.:\/-]{1,128}$/.test(sku)) fail('공급사 상품 코드는 영문·숫자·_.:/- 128자 이내로 입력해 주세요.');
  return sku;
};
const supplyOf = (value, cost) => {
  if (value === undefined || value === '' || value === null) return undefined;
  const supply = int(Number(value));
  if (!(supply >= 0 && supply <= cost)) fail('공급가는 0 이상, 판매 포인트 이하로 입력해 주세요.');
  return supply;
};
export function updateProduct(state, adminId, productId, { cost, stock, active, supplyPrice, sku }) {
  admin(state, adminId);
  const product = state.products.find(item => item.id === productId) ?? fail('상품을 찾을 수 없습니다.');
  cost = int(cost); stock = int(stock);
  if (!(cost >= 100 && cost <= 10000000) || !(stock >= 0 && stock <= 1000000)) fail('판매 포인트와 재고를 확인해 주세요.');
  const supply = supplyOf(supplyPrice, cost) ?? Math.min(product.supplyPrice ?? defaultSupply(cost), cost);
  const code = skuOf(sku);
  Object.assign(product, { cost, stock, active: !!active, supplyPrice: supply, ...(code !== undefined ? { sku: code } : {}) });
  log(state, adminId, '상품 수정', product.name, `${cost.toLocaleString('ko-KR')} P · 공급가 ${supply.toLocaleString('ko-KR')}원 · 재고 ${stock} · ${active ? '판매' : '중지'}${code !== undefined ? ` · 공급사 코드 ${code || '없음'}` : ''}`);
}
// 운영 설정과 분리해 테마를 바꾸는 동안 거래 정책은 그대로 둔다.
export function setAppearance(state, adminId, input) {
  admin(state, adminId);
  const next = appearance(input);
  if (next.theme !== input?.theme || next.motion !== input?.motion) fail('홈페이지 테마와 애니메이션 강도를 확인해 주세요.');
  const previous = appearance(state.settings.appearance);
  if (previous.theme === next.theme && previous.motion === next.motion) return previous;
  const name = id => {
    const item = findTheme(id);
    return (item.kind === 'classic' ? '일반형 ' : '건물형 ') + item.name;
  };
  const effects = { off: '끄기', low: '약', medium: '중', high: '강' };
  state.settings.appearance = next;
  log(state, adminId, '홈페이지 디자인 변경', name(next.theme), `${name(previous.theme)} → ${name(next.theme)} · 애니메이션 ${effects[previous.motion]} → ${effects[next.motion]}`);
  return next;
}
export function updateSettings(state, adminId, input) {
  admin(state, adminId);
  const next = { ...state.settings };
  if (input.withdrawHoldHours !== undefined && input.withdrawHoldHours !== '') {
    const hours = int(Number(input.withdrawHoldHours));
    if (!(hours >= 0 && hours <= 720)) fail('출금 대기 시간은 0~720시간 사이의 정수로 입력해 주세요.');
    next.withdrawHoldHours = hours;
  }
  if (input.rewardCashout !== undefined) next.rewardCashout = !!input.rewardCashout;
  if (input.requireStaffTotp !== undefined) next.requireStaffTotp = !!input.requireStaffTotp;
  for (const key of ['fee', 'withdrawalMinimum', 'dailyWithdrawLimit', 'attendancePoints', 'attendanceBonus', 'signupBonus', 'referralBonus', 'bonusMinExchange', 'referralMonthlyCap', 'giftMinimum', 'dailyGiftLimit', 'payoutAutoLimit', 'chargeMinimum', 'chargeMaximum', 'dailyChargeLimit']) {
    if (input[key] === undefined || input[key] === '') continue;
    const value = int(Number(input[key]));
    if (!(value >= 0 && value <= 100000000)) fail('설정값은 0 이상 1억 이하의 정수여야 합니다.');
    next[key] = value;
  }
  if (input.withdrawFeeRate !== undefined && input.withdrawFeeRate !== '') {
    const rate = Number(input.withdrawFeeRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 30) fail('출금 수수료율은 0~30% 사이로 입력해 주세요.');
    next.withdrawFeeRate = Math.round(rate * 100) / 100;
  }
  if (input.giftFeeRate !== undefined && input.giftFeeRate !== '') {
    const rate = Number(input.giftFeeRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 30) fail('선물 수수료율은 0~30% 사이로 입력해 주세요.');
    next.giftFeeRate = Math.round(rate * 100) / 100;
  }
  if (!(next.withdrawalMinimum >= 1)) fail('최소 출금 금액은 1 P 이상이어야 합니다.');
  if (Math.round(next.withdrawalMinimum * next.withdrawFeeRate / 100) >= next.withdrawalMinimum) fail('최소 출금액은 수수료보다 커야 합니다.');
  if (next.dailyGiftLimit < next.giftMinimum) fail('하루 선물 한도는 최소 선물 금액 이상이어야 합니다.');
  if (!(next.chargeMinimum >= 100) || next.chargeMaximum < next.chargeMinimum || next.dailyChargeLimit < next.chargeMaximum) fail('충전 금액은 최소 100 P 이상, 최소 ≤ 1회 최대 ≤ 하루 한도 순서로 입력해 주세요.');
  if (input.maintenance !== undefined) next.maintenance = !!input.maintenance;
  if (input.gradeFeeDiscount !== undefined) next.gradeFeeDiscount = !!input.gradeFeeDiscount;
  if (input.chargeEnabled !== undefined) next.chargeEnabled = !!input.chargeEnabled;
  if (['manual', 'api'].includes(input.payoutMode)) next.payoutMode = input.payoutMode;
  // 사업자 정보(화면 하단·약관에 게시)와 약관 시행일
  if (input.business && typeof input.business === 'object') {
    const b = {};
    for (const [key, max] of Object.entries(businessFields)) b[key] = clip(input.business[key], max);
    if (b.bizNo && !/^\d{3}-?\d{2}-?\d{5}$/.test(b.bizNo)) fail('사업자등록번호는 000-00-00000 형식으로 입력해 주세요.');
    if (b.email && !emailPattern.test(b.email)) fail('고객 문의 이메일 형식을 확인해 주세요.');
    next.business = b;
  }
  if (input.legal && typeof input.legal === 'object') {
    const effective = String(input.legal.effective ?? '').trim();
    if (effective && !realDay(effective)) fail('약관 시행일을 선택해 주세요.');
    const final = !!input.legal.final;
    if (final && (!effective || !next.business?.company || !next.business?.bizNo || !next.business?.privacyOfficer)) fail('약관을 확정하려면 시행일, 상호, 사업자등록번호, 개인정보 보호책임자를 먼저 입력해 주세요.');
    next.legal = { effective, final };
  }
  state.settings = next;
  log(state, adminId, '설정 변경', '운영 설정', `출금 수수료 ${percent(next.withdrawFeeRate)}(부가세 포함)${next.gradeFeeDiscount ? ' · 등급 할인' : ''}${next.giftFeeRate ? ` · 선물 수수료 ${percent(next.giftFeeRate)}` : ''} · 최소 출금 ${next.withdrawalMinimum.toLocaleString('ko-KR')} P · 충전 ${next.chargeEnabled ? `${next.chargeMinimum.toLocaleString('ko-KR')}~${next.chargeMaximum.toLocaleString('ko-KR')} P` : '중지'} · 출석 ${next.attendancePoints} P · 선물 한도 ${next.dailyGiftLimit.toLocaleString('ko-KR')} P · 지급 ${next.payoutMode === 'api' ? '지급대행 API' + (next.payoutAutoLimit ? ` (자동 승인 ${next.payoutAutoLimit.toLocaleString('ko-KR')} P 이하)` : '') : '수동'}${next.maintenance ? ' · 점검 모드' : ''}`);
}
// 사업자 정보 항목과 최대 길이
export const businessFields = { company: 40, ceo: 20, bizNo: 12, mailOrderNo: 40, address: 100, email: 60, phone: 20, privacyOfficer: 60, hosting: 40 };
export function addAnnouncement(state, adminId, { title, body, pinned }) {
  admin(state, adminId);
  title = String(title ?? '').trim(); body = String(body ?? '').trim();
  if (!title || title.length > 60 || !body || body.length > 500) fail('제목(60자)과 내용(500자)을 입력해 주세요.');
  const item = { id: timeId('n', state.announcements), title, body, pinned: !!pinned, visible: true, date: kstDay() };
  state.announcements.unshift(item);
  log(state, adminId, '공지 등록', item.id, title);
  return item;
}
export function toggleAnnouncement(state, adminId, id) {
  admin(state, adminId);
  const item = state.announcements.find(entry => entry.id === id) ?? fail('공지를 찾을 수 없습니다.');
  item.visible = !item.visible;
  log(state, adminId, item.visible ? '공지 노출' : '공지 숨김', id, item.title);
}

// ───────── 고객센터 ─────────
export function openTicket(state, userId, { category, transaction, message }) {
  const target = user(state, userId);
  message = String(message ?? '').trim();
  if (!message || message.length > 500) fail('문의 내용을 1~500자로 입력해 주세요.');
  const linked = state.transactions.find(row => row.id === String(transaction ?? '') && row.userId === userId);
  const open = state.tickets.filter(item => item.userId === userId && item.status === 'open').length;
  if (open >= 10) fail('답변을 기다리는 문의가 많습니다. 답변을 받은 뒤 다시 문의해 주세요.');
  const item = { id: 'T-' + (state.tickets.length + 1) + '-' + Date.now().toString(36), userId, category: ticketCategories.includes(category) ? category : '기타', transaction: linked?.id ?? '', message, reply: '', status: 'open', date: new Date().toISOString() };
  state.tickets.unshift(item);
  notify(state, 'admin', `새 1:1 문의: ${target.name} · ${item.category}`, 'app/admin/support');
  return item;
}
export function replyTicket(state, adminId, id, reply) {
  admin(state, adminId);
  const item = state.tickets.find(entry => entry.id === id);
  reply = String(reply ?? '').trim();
  if (!item || item.reply) fail('이미 답변했거나 찾을 수 없는 문의입니다.');
  if (!reply || reply.length > 500) fail('답변을 1~500자로 입력해 주세요.');
  Object.assign(item, { reply, status: 'answered', repliedAt: new Date().toISOString() });
  notify(state, item.userId, `1:1 문의에 답변이 등록되었습니다. (${item.category})`, 'app/user/support');
  log(state, adminId, '문의 답변', item.id, item.category);
}

// ───────── 웹하드 관리자 연동 ─────────
export function regenerateKey(state, actorId) {
  const viewer = account(state, actorId);
  const partner = viewer?.role === 'partner' ? partnerOf(state, viewer.partnerId) : fail('웹하드 관리자만 키를 재발급할 수 있습니다.');
  partner.apiKey = newApiKey();
  partner.webhookSecret = newWebhookSecret();
  log(state, actorId, 'API 키 재발급', partner.name, '이전 API 키·웹훅 서명 키 즉시 폐기');
  return partner.apiKey;
}
// 웹훅 주소 검증: https, 계정 정보 없음, 내부망·로컬 주소 금지. 정리된 주소를 돌려준다.
export function webhookUrl(url) {
  let parsed;
  if (String(url ?? '').length > 300) fail('웹훅 주소는 300자 이내로 입력해 주세요.');
  try { parsed = new URL(String(url ?? '').trim()); } catch { fail('올바른 URL을 입력해 주세요.'); }
  if (parsed.protocol !== 'https:') fail('웹훅 주소는 https:// 로 시작해야 합니다.');
  if (parsed.username || parsed.password) fail('웹훅 주소에 계정 정보를 넣을 수 없습니다.');
  if (isPrivateHost(parsed.hostname)) fail('내부망·로컬 주소는 웹훅으로 등록할 수 없습니다.');
  return parsed.href;
}
// 호출 방식 웹하드의 호출 주소. 오래된 연동은 http만 받는 곳이 있어 http도 허용하되(화면에서 경고), 내부망 주소는 막는다.
export function callUrlOf(url) {
  let parsed;
  if (String(url ?? '').length > 300) fail('호출 주소는 300자 이내로 입력해 주세요.');
  try { parsed = new URL(String(url ?? '').trim()); } catch { fail('올바른 호출 주소(URL)를 입력해 주세요.'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) fail('호출 주소는 http:// 또는 https:// 로 시작해야 합니다.');
  if (parsed.username || parsed.password) fail('호출 주소에 계정 정보를 넣을 수 없습니다.');
  if (parsed.hash) fail('호출 주소에 # 뒤 내용은 넣을 수 없습니다.');
  if (isPrivateHost(parsed.hostname)) fail('내부망·로컬 주소는 호출 주소로 등록할 수 없습니다.');
  return parsed.href;
}
export function setWebhook(state, actorId, url) {
  const viewer = account(state, actorId);
  const partner = viewer?.role === 'partner' ? partnerOf(state, viewer.partnerId) : fail('웹하드 관리자만 변경할 수 있습니다.');
  partner.webhook = webhookUrl(url);
  log(state, actorId, '웹훅 변경', partner.name, partner.webhook);
}
// 최고 관리자의 API 키 발급: 웹하드 담당자가 대시보드에 로그인하지 않는 업체에 운영팀이 키를 전달할 때 쓴다.
// 이전 API 키·웹훅 서명 키는 즉시 폐기되고, 새 키는 이 응답에서 한 번만 볼 수 있다 (화면 데이터에는 가려진 값만 들어간다).
export function issuePartnerKey(state, adminId, partnerId) {
  admin(state, adminId);
  const partner = partnerOf(state, partnerId) ?? fail('제휴사를 찾을 수 없습니다.');
  partner.apiKey = newApiKey();
  partner.webhookSecret = newWebhookSecret();
  log(state, adminId, 'API 키 발급', partner.name, '최고 관리자 발급 · 이전 API 키·웹훅 서명 키 즉시 폐기');
  notify(state, 'partner:' + partner.id, '운영팀이 API 키와 웹훅 서명 키를 새로 발급했습니다. 이전 키는 더 이상 쓸 수 없습니다.', 'app/partner/integration');
  return { partnerId: partner.id, name: partner.name, key: partner.apiKey, secret: partner.webhookSecret };
}

// ───────── 통계 ─────────
export function series(rows, days, pick, now = new Date()) {
  const keys = Array.from({ length: days }, (_, i) => kstDay(now.getTime() - (days - 1 - i) * day));
  const sums = Object.fromEntries(keys.map(key => [key, 0]));
  for (const row of rows) {
    const key = kstDay(row.date);
    if (key in sums) sums[key] += pick(row);
  }
  return keys.map(key => ({ key, label: key.slice(5).replace('-', '.'), value: sums[key] }));
}
// 최근 N개월 월별 합계 (한국 시간 기준)
export function monthly(rows, months, pick, now = new Date()) {
  const [year, month] = kstDay(now).split('-').map(Number);
  const keys = Array.from({ length: months }, (_, i) => new Date(Date.UTC(year, month - 1 - (months - 1 - i), 1)).toISOString().slice(0, 7));
  const sums = Object.fromEntries(keys.map(key => [key, 0]));
  for (const row of rows) {
    const key = kstDay(row.date).slice(0, 7);
    if (key in sums) sums[key] += pick(row);
  }
  return keys.map(key => ({ key, label: Number(key.slice(5)) + '월', value: sums[key] }));
}

// ───────── 프로필 이미지 ─────────
// 동물 캐릭터는 가입할 때 무작위로 1종이 정해지고 바꿀 수 없다. 직접 올린 사진이 있으면 사진이 우선 표시된다.
export function setPhoto(state, id, photo) {
  const target = account(state, id);
  photo = String(photo ?? '');
  if (photo && (!/^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(photo) || photo.length > 400000)) fail('사진 형식 또는 크기를 확인해 주세요.');
  target.photo = photo;
  return target;
}

// ───────── 관리자: 운영진·제휴사·상품 생성 ─────────
export function createStaff(state, adminId, { role, partnerId, name, email, password }) {
  admin(state, adminId);
  if (!['partner', 'admin'].includes(role)) fail('역할을 선택해 주세요.');
  if (role === 'partner' && !partnerOf(state, partnerId)) fail('담당 제휴사를 선택해 주세요.');
  name = String(name ?? '').trim(); email = String(email ?? '').trim();
  if (name.length < 2 || name.length > 20) fail('이름은 2~20자로 입력해 주세요.');
  if (!emailPattern.test(email)) fail('올바른 이메일 주소를 입력해 주세요.');
  if (byEmail(state, email)) fail('이미 사용 중인 이메일입니다.');
  const pw = String(password ?? '');
  if (pw.length < 8 || !/[a-z]/i.test(pw) || !/\d/.test(pw)) fail('초기 비밀번호는 영문과 숫자를 포함해 8자 이상이어야 합니다.');
  const created = { id: timeId(role === 'admin' ? 'a' : 'p', state.accounts), role, ...(role === 'partner' ? { partnerId } : {}), name, email, phone: '', provider: 'email', status: 'active', createdAt: new Date().toISOString(), password: security.hash(pw), avatar: Math.floor(Math.random() * animals.length), photo: '' };
  state.accounts.push(created);
  log(state, adminId, '운영진 계정 생성', email, `${role === 'admin' ? '최고 관리자' : partnerOf(state, partnerId).name + ' 담당자'} · ${name}`);
  return created;
}
export function setStaffStatus(state, adminId, id, status) {
  admin(state, adminId);
  const target = account(state, id);
  if (!target || target.role === 'user' || !['active', 'suspended'].includes(status)) fail('운영진 계정을 찾을 수 없습니다.');
  if (target.id === adminId) fail('본인 계정은 정지할 수 없습니다.');
  if (status === 'suspended' && target.role === 'admin' && state.accounts.filter(a => a.role === 'admin' && a.status === 'active').length < 2) fail('활성 최고 관리자가 최소 1명 필요합니다.');
  target.status = status;
  log(state, adminId, status === 'active' ? '운영진 활성화' : '운영진 정지', target.email, target.name);
}
export function resetPassword(state, adminId, id) {
  admin(state, adminId);
  const target = account(state, id) ?? fail('계정을 찾을 수 없습니다.');
  if (!target.password) fail('소셜 로그인 계정은 비밀번호가 없습니다.');
  const temp = 'Sp' + randomChars('abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', 10) + randomDigits(2);
  target.password = security.hash(temp);
  // 분실 대응: 비밀번호를 초기화하면 2단계 인증도 해제되어 다시 설정해야 한다.
  const hadTotp = !!target.totp?.enabled;
  delete target.totp;
  log(state, adminId, '비밀번호 초기화', target.email, target.name + (hadTotp ? ' · 2단계 인증 해제' : ''));
  notify(state, target.id, '관리자가 비밀번호를 초기화했습니다. 로그인 후 비밀번호를 변경해 주세요.', `app/${target.role}/profile`);
  return temp;
}
export function createPartner(state, adminId, { name, type, divisor, min, approval }) {
  admin(state, adminId);
  name = String(name ?? '').trim();
  divisor = int(Number(divisor)); min = int(Number(min));
  if (name.length < 2 || name.length > 20) fail('제휴사 이름은 2~20자로 입력해 주세요.');
  if (state.partners.some(p => p.name === name)) fail('이미 등록된 제휴사입니다.');
  if (!(divisor >= 1 && divisor <= 20) || !(min >= divisor && min <= 10000000) || min % divisor) fail('교환 비율과 최소 금액(비율의 배수)을 확인해 주세요.');
  const colors = ['green', 'blue', 'peach', 'violet'];
  const id = timeId('w', state.partners);
  const partner = { id, name, initials: name[0], color: colors[state.partners.length % colors.length], type: String(type || '판매 적립').slice(0, 20), divisor, min, approval: String(approval || '평균 1일').slice(0, 20), active: false,
    apiKey: newApiKey(), webhookSecret: newWebhookSecret(), webhook: '', ip: '', dailyLimit: 1000000, reviewOver: 100000, creditLimit: 0, flow: 'push', demoAutoApprove: false, settleCycle: 'monthly', settleDue: 10 };
  state.partners.push(partner);
  log(state, adminId, '제휴사 등록', name, `${divisor}:1 · 최소 ${min} · 등록 직후 일시 중지 상태`);
  return partner;
}
export function createProduct(state, adminId, { name, brand, category, cost, stock, supplyPrice, sku }) {
  admin(state, adminId);
  name = String(name ?? '').trim(); brand = String(brand ?? '').trim();
  cost = int(Number(cost)); stock = int(Number(stock));
  if (!name || name.length > 40 || !brand || brand.length > 20) fail('상품명(40자)과 브랜드(20자)를 입력해 주세요.');
  if (!['카페', '외식', '편의점', '디저트', '문화', '상품권'].includes(category)) fail('분류를 선택해 주세요.');
  if (!(cost >= 100 && cost <= 10000000) || !(stock >= 0 && stock <= 1000000)) fail('판매 포인트와 재고를 확인해 주세요.');
  const product = { id: timeId('g', state.products), name, brand, category, cost, stock, active: true, supplyPrice: supplyOf(supplyPrice, cost) ?? defaultSupply(cost), sku: skuOf(sku) ?? '' };
  state.products.push(product);
  log(state, adminId, '상품 등록', name, `${cost.toLocaleString('ko-KR')} P · 공급가 ${product.supplyPrice.toLocaleString('ko-KR')}원 · 재고 ${stock}`);
  return product;
}

// ───────── 연동 기록 ─────────
export function apiLog(state, entry) {
  state.apiLogs ??= [];
  state.apiLogs.unshift({ id: 'A-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), date: new Date().toISOString(), ...entry });
  state.apiLogs.length = Math.min(state.apiLogs.length, 500);
}

// ───────── 공개 통계 · 역할별 스냅샷 ─────────
export function publicStats(state) {
  return {
    exchanged: state.transactions.filter(row => row.type === 'exchange' && row.status === 'complete' && !row.reversed).reduce((sum, row) => sum + row.points, 0),
    members: state.accounts.filter(item => item.role === 'user' && item.status !== 'deleted').length,
  };
}
// 방문자·회원·다른 제휴사에게는 화면에 필요한 정보만 보낸다. 심사 기준·한도·정산 조건 같은 내부 정책은 최고 관리자와 해당 제휴사 담당자만 본다.
const publicPartner = ({ apiKey, webhookSecret, webhook, ip, dailyLimit, reviewOver, creditLimit, signedRequests, demoAutoApprove, settleCycle, settleDue, adapter, instantReply, callUrl, autoApprove, ...rest }) => rest;
// 최고 관리자 화면에도 API 키 전체는 내려보내지 않는다 (앞부분만 표시).
const adminPartner = ({ apiKey, webhookSecret, ...rest }) => ({ ...rest, apiKeyHint: String(apiKey ?? '').slice(0, 12) });
export const maskName = name => {
  const chars = [...String(name ?? '')];
  if (chars.length <= 1) return chars.join('') + '*';
  if (chars.length === 2) return chars[0] + '*';
  return chars[0] + '*'.repeat(chars.length - 2) + chars[chars.length - 1];
};
// 제휴사 담당자에게는 자사와 거래한 회원의 마스킹 이름과 캐릭터만 보여 준다.
const partnerBrief = a => ({ id: a.id, role: a.role, name: maskName(a.name), avatar: a.avatar, photo: '' });
const brief = a => ({ id: a.id, role: a.role, name: a.name, avatar: a.avatar, photo: a.photo });
// 비밀번호 해시, OTP 비밀키, 인증번호 같은 비밀값은 어떤 화면에도 보내지 않는다.
export function privateAccount(a, { maskBank = false } = {}) {
  const { password, totp, bankRequest, linkTries, bankTries, ...rest } = a;
  const out = { ...rest, password: password ? 'set' : '', totp: !!totp?.enabled };
  if (bankRequest) out.bankRequest = { bank: bankRequest.bank, masked: '••••' + bankRequest.number.slice(-4), holder: bankRequest.holder, expires: bankRequest.expires, attempts: bankRequest.attempts, requestedAt: bankRequest.requestedAt, ...(bankRequest.delayed ? { delayed: true } : {}) };
  if (rest.links) out.links = Object.fromEntries(Object.entries(rest.links).map(([id, link]) => {
    const { pending, ...linkRest } = link;
    return [id, pending ? { ...linkRest, pending: { expires: pending.expires, attempts: pending.attempts } } : linkRest];
  }));
  if (maskBank && rest.bank) out.bank = { ...rest.bank, number: '••••' + String(rest.bank.number).slice(-4) };
  return out;
}
const hideCode = row => row.type === 'coupon' && row.coupon && !row.coupon.revealed ? { ...row, coupon: { ...row.coupon, code: '' } } : row;
// 회원에게 보내는 거래에서는 운영 내부 정보를 뺀다: 쿠폰 공급가(마진), 처리한 운영진 번호, 지급대행사·PG 거래번호와 오류 문구, 공급사 상품 코드, 알림톡 대기 상태.
// 화면에 필요한 것만 남긴다 — 자동 승인 여부, 이체 단계·입금 시각, 결제 승인 확인 중 여부, 쿠폰 발행·취소 진행 상태.
export const memberConfirm = ({ review, partnerApproved, by, reviewedBy, ...item }) => ({ ...item, ...(partnerApproved ? { partnerApproved: true } : {}) });
export function memberRow(row) {
  if (!row || typeof row !== 'object' || !row.type) return row;
  const { supply, alert, handler, payout, pg, fulfillment, settled, review, partnerApproved, ...rest } = hideCode(row);
  if (partnerApproved) rest.partnerApproved = true; // 2차 승인 사유(review)에는 제휴사별 심사 기준 금액이 들어 있어 보내지 않는다
  if (handler === 'auto') rest.handler = 'auto';
  if (payout) rest.payout = { status: payout.status, ...(payout.method ? { method: payout.method } : {}), ...(payout.paidAt ? { paidAt: payout.paidAt } : {}) };
  if (pg) rest.pg = pg.paymentKey ? { paymentKey: 'set' } : {};
  if (fulfillment) rest.fulfillment = { operation: fulfillment.operation, ...(fulfillment.review ? { review: fulfillment.review } : {}), results: { ...(fulfillment.results?.cancel ? { cancel: fulfillment.results.cancel } : {}) } };
  return rest;
}
const hideHookCode = hook => hook.data?.code ? { ...hook, data: { ...hook.data, code: '••••••' } } : hook;

// 로그인하지 않은 방문자에게 보내는 운영 설정 (메인·이용 안내·FAQ에 쓰는 값만)
const publicSettingKeys = ['appearance', 'business', 'legal', 'withdrawFeeRate', 'giftFeeRate', 'withdrawalMinimum', 'gradeFeeDiscount', 'dailyWithdrawLimit', 'attendancePoints', 'attendanceBonus', 'signupBonus', 'referralBonus', 'bonusMinExchange', 'referralMonthlyCap', 'giftMinimum', 'dailyGiftLimit', 'maintenance', 'chargeEnabled', 'chargeMinimum', 'chargeMaximum', 'dailyChargeLimit', 'rewardCashout'];
// 운영진만 쓰는 설정 (지급 자동 승인 한도 등)
const staffSettingKeys = new Set(['payoutAutoLimit', 'mockWebhardBalance', 'requireStaffTotp']);
function settingsFor(state, viewer) {
  const all = state.settings ?? {};
  if (!viewer) return Object.fromEntries(publicSettingKeys.filter(key => key in all).map(key => [key, all[key]]));
  if (viewer.role === 'admin') return all;
  // 회원 화면에는 자동 이체 안내에 필요한 지급 방식·자동 승인 한도까지 보낸다.
  return Object.fromEntries(Object.entries(all).filter(([key]) => !staffSettingKeys.has(key) || (viewer.role === 'partner' && key === 'requireStaffTotp') || (viewer.role === 'user' && key === 'payoutAutoLimit')));
}
// 쿠폰 공급가(마진)는 최고 관리자에게만 보낸다.
const publicProduct = ({ supplyPrice, sku, ...rest }) => rest; // 공급가·공급사 상품 코드는 최고 관리자에게만 보낸다
// 운영 모드에서 판매할 수 있는 상품 → 공급사 상품 코드. 관리자 화면에서 넣은 코드가 우선이고, 없으면 .env(VOUCHER_PRODUCT_MAP) 값을 쓴다.
export function supplierSkus(state, fallback = {}) {
  const map = Object.create(null);
  for (const product of state.products ?? []) {
    const sku = product.sku || (Object.hasOwn(fallback, product.id) ? fallback[product.id] : '');
    if (sku) map[product.id] = sku;
  }
  return map;
}

// 서버가 브라우저로 보내는 데이터. 역할에 따라 볼 수 있는 범위만 담는다.
// options.demo가 false(운영 모드)면 2단계 인증을 켜지 않은 웹하드 관리자에게 API 키·웹훅 서명 키를 보내지 않는다.
export function snapshot(state, viewer, options = {}) {
  const demo = options.demo ?? true;
  const base = {
    version: 2, seq: state.seq, settings: settingsFor(state, viewer), products: viewer?.role === 'admin' ? state.products : state.products.map(publicProduct),
    announcements: state.announcements.filter(item => viewer?.role === 'admin' || item.visible),
    stats: publicStats(state), session: viewer ? { accountId: viewer.id } : null,
    partners: state.partners.map(publicPartner), accounts: [], transactions: [], tickets: [], notifications: [], audit: [], attendance: {}, apiLogs: [], webhooks: [],
    events: viewer?.role === 'admin' ? (state.events ?? []) : activeEvents(state), settlements: {}, confirmations: [], statements: [], memos: [], callAttempts: [],
  };
  if (!viewer) return base;
  const mine = notificationsFor(state, viewer);
  if (viewer.role === 'admin') {
    const { resets, verifies, mailQueue, webhardBalances, ...rest } = state;
    return { ...base, ...rest, settings: base.settings, products: base.products, partners: state.partners.map(adminPartner), accounts: state.accounts.map(a => privateAccount(a, { maskBank: true })), webhooks: (state.webhooks ?? []).map(hideHookCode),
      transactions: state.transactions.map(hideCode), // 회원이 아직 열어 보지 않은 쿠폰 번호는 운영진에게도 보내지 않는다
      notifications: mine, session: base.session, stats: base.stats, events: base.events };
  }
  if (viewer.role === 'partner') {
    const rows = state.transactions.filter(row => row.type === 'exchange' && row.partner === viewer.partnerId);
    const ids = new Set(rows.map(row => row.userId));
    const keyLocked = !demo && state.settings?.requireStaffTotp !== false && !viewer.totp?.enabled;
    const own = p => keyLocked ? { ...p, apiKey: '', webhookSecret: '', apiKeyHint: String(p.apiKey ?? '').slice(0, 12), keyLocked: true } : p;
    return { ...base, partners: state.partners.map(p => p.id === viewer.partnerId ? own(p) : publicPartner(p)),
      accounts: [privateAccount(viewer), ...state.accounts.filter(a => ids.has(a.id)).map(partnerBrief)], transactions: rows, notifications: mine,
      apiLogs: (state.apiLogs ?? []).filter(item => item.partner === viewer.partnerId).slice(0, 100), webhooks: (state.webhooks ?? []).filter(item => item.partner === viewer.partnerId).slice(0, 50),
      linkRequests: linkRequests(state, viewer.partnerId), confirmations: (state.confirmations ?? []).filter(item => item.partner === viewer.partnerId),
      callAttempts: (state.callAttempts ?? []).filter(item => item.partner === viewer.partnerId).slice(0, 100).map(({ resolved, ...item }) => item),
      statements: (state.statements ?? []).filter(item => item.partner === viewer.partnerId && item.status !== 'canceled'),
      settleAdjust: (state.settleAdjust ?? []).filter(item => item.partner === viewer.partnerId),
      settlements: Object.fromEntries(Object.entries(state.settlements ?? {}).filter(([key]) => key.startsWith(viewer.partnerId + ':'))) };
  }
  const rows = state.transactions.filter(row => row.userId === viewer.id);
  const others = new Set(rows.map(row => row.counterpart).filter(Boolean));
  return { ...base, accounts: [privateAccount(viewer), ...state.accounts.filter(a => others.has(a.id)).map(brief)], transactions: rows.map(memberRow),
    tickets: state.tickets.filter(item => item.userId === viewer.id), notifications: mine, confirmations: (state.confirmations ?? []).filter(item => item.userId === viewer.id).map(memberConfirm), attendance: { [viewer.id]: state.attendance[viewer.id] ?? [] },
    // 결과를 확인 중인 내 전환 신청만 (화면에 '확인 중' 안내를 띄운다)
    callAttempts: (state.callAttempts ?? []).filter(item => item.userId === viewer.id && openAttempt(item)).map(({ id, partner, source, points, status, date }) => ({ id, partner, source, points, status, date })),
    available: Object.fromEntries(Object.keys(viewer.links ?? {}).map(id => [id, partnerAvailable(state, viewer.id, id)])) };
}

// 웹훅은 대기열에 쌓고, 실서버(server.mjs)가 비동기로 전송해 결과를 기록한다.
export function queueWebhook(state, partnerId, event, data, { after = 0 } = {}) {
  // 호출 방식 웹하드(포인트리 호환 규격 등)에는 웹훅을 받는 주소가 없다. 그 규격에 있는 상태 통지(매체승인·교환완료·신청취소)만 보낸다.
  if (partnerOf(state, partnerId)?.flow === 'call' && !event.startsWith('transfer.')) return;
  state.webhooks ??= [];
  // after(밀리초)를 주면 그만큼 뒤에 처음 보낸다 (재시도 대기와 같은 방식으로 기다린다).
  state.webhooks.unshift({ id: 'W-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), partner: partnerId, event, data, ...(after > 0 ? { status: 'retry', next: Date.now() + after } : { status: 'queued' }), attempts: 0, date: new Date().toISOString() });
  // 처리가 끝난 기록은 최근 300건만 남기고, 아직 전송하지 못한(대기·재시도) 웹훅은 먼저 지우지 않는다.
  // (전송을 꺼 둔 데모 환경에서 끝없이 쌓이지 않도록 대기 건도 최근 2,000건까지만 보관)
  if (state.webhooks.length > 300) {
    let done = 0, waiting = 0;
    state.webhooks = state.webhooks.filter(hook => ['queued', 'retry'].includes(hook.status) ? ++waiting <= 2000 : ++done <= 300);
  }
}

function uniqueReferral(state) {
  for (;;) {
    const code = 'SP' + randomChars('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 6);
    if (!state.accounts.some(item => item.referral === code)) return code;
  }
}

// 교환 승인 후: 추천인 보너스(첫 교환 완료 시) · 진행 중인 교환 이벤트 적립
// 교환 누적(완료·회수 제외) 포인트
export const exchangedTotal = (state, userId) => state.transactions.filter(item => item.userId === userId && item.type === 'exchange' && item.status === 'complete' && !item.reversed).reduce((sum, item) => sum + item.points, 0);
// 이번 달(한국 시간) 추천인에게 지급된 추천 보너스 건수
export function referralsThisMonth(state, referrerId, now = new Date()) {
  const month = kstDay(now).slice(0, 7);
  // 피추천인의 교환이 회수돼 되돌린 보너스(clawed)는 한도에 세지 않는다
  return state.transactions.filter(item => item.userId === referrerId && item.type === 'reward' && !item.clawed && (item.bonus === 'referral' || /추천 보너스/.test(item.memo ?? '')) && kstDay(item.date).slice(0, 7) === month).length;
}
function afterExchange(state, row, owner) {
  if (!owner) return;
  // 가입·추천 보너스(적립 예정)는 교환 누적이 기준 금액 이상이 되면 지급한다. 소액 교환만 하는 다계정 가입으로 보너스를 받아 가는 것을 막는다.
  const need = Math.max(0, state.settings.bonusMinExchange ?? 0);
  if (exchangedTotal(state, owner.id) >= need) {
    for (const held of state.transactions.filter(item => item.userId === owner.id && item.hold === 'first-exchange' && item.status === 'pending')) {
      held.status = 'complete';
      held.updated = new Date().toISOString();
      delete held.hold;
      notify(state, owner.id, `${held.memo} ${held.points.toLocaleString('ko-KR')} P가 지급되었습니다.`, 'app/user/activity');
    }
    if (owner.referredBy && !owner.referralPaid) {
      const referrer = account(state, owner.referredBy);
      owner.referralPaid = true;
      if (referrer?.status === 'active' && state.settings.referralBonus > 0) {
        const cap = Math.max(0, state.settings.referralMonthlyCap ?? 0);
        if (cap && referralsThisMonth(state, referrer.id) >= cap) {
          owner.referralPaid = 'capped';
          notify(state, referrer.id, `${owner.name}님이 교환을 완료했지만 이번 달 추천 보너스 한도(${cap}명)를 넘어 보너스가 지급되지 않았습니다.`, 'app/user/gift');
        } else {
          // referee: 보너스를 받게 한 피추천인 — 그 회원의 교환이 모두 회수되면 보너스도 되돌린다
          record(state, { userId: referrer.id, type: 'reward', points: state.settings.referralBonus, status: 'complete', memo: `${owner.name}님 추천 보너스 (교환 완료)`, bonus: 'referral', referee: owner.id });
          notify(state, referrer.id, `${owner.name}님이 교환을 완료해 추천 보너스 ${state.settings.referralBonus} P가 적립되었습니다.`, 'app/user/activity');
        }
      }
    }
  }
  const today = kstDay();
  const ids = new Set(row.ids ?? [row.id]);
  for (const event of activeEvents(state).filter(item => item.partner === row.partner)) {
    if (event.until && today > event.until) continue;
    if (event.firstOnly) {
      // 첫 교환 이벤트: 이 이벤트 보너스를 이미 받았거나, 이벤트 시작 전에 이 웹하드 교환을 완료한 회원은 제외한다.
      // (시작일이 없는 예전 이벤트는 이전 방식대로 이번 건 외의 완료 교환이 있으면 제외)
      if (state.transactions.some(other => other.userId === row.userId && other.type === 'reward' && (other.event === event.id || (!other.event && other.memo === event.title)))) continue;
      const earlier = state.transactions.some(other => !ids.has(other.id) && other.userId === row.userId && other.type === 'exchange' && other.partner === row.partner && other.status === 'complete' && !other.reversed
        && (!event.from || kstDay(other.updated ?? other.date) < event.from));
      if (earlier) continue;
    }
    const bonus = Math.floor(row.points * event.rate / 100);
    if (bonus > 0) {
      // refs: 이 추가 적립의 근거가 된 교환 — 교환이 회수되면 그만큼 추가 적립도 회수한다
      record(state, { userId: row.userId, type: 'reward', points: bonus, status: 'complete', memo: event.title, event: event.id, rate: event.rate, refs: [...ids] });
      notify(state, row.userId, `${event.title}: ${bonus.toLocaleString('ko-KR')} P가 추가 적립되었습니다.`, 'app/user/activity');
    }
  }
}
// 회수된 교환으로 받은 이벤트 추가 적립을 되돌린다. 확정 요청 여러 건을 묶어 받은 추가 적립은 회수된 교환 몫만큼,
// 근거 교환이 모두 회수되면 남은 전액을 되돌린다. (근거를 기록하지 않은 예전 적립은 대상이 아니다)
function clawEventBonus(state, row, actorId) {
  for (const reward of state.transactions.filter(item => item.type === 'reward' && item.event && item.refs?.includes(row.id) && item.status === 'complete')) {
    const clawed = state.transactions.filter(item => item.type === 'reversal' && item.ref === reward.id).reduce((sum, item) => sum + item.points, 0);
    const remaining = reward.points - clawed;
    if (remaining <= 0) continue;
    const allReversed = reward.refs.every(id => state.transactions.find(item => item.id === id)?.reversed);
    const amount = allReversed ? remaining : Math.min(remaining, Math.floor(row.points * (reward.rate ?? 0) / 100));
    if (amount <= 0) continue;
    record(state, { userId: reward.userId, type: 'reversal', points: amount, status: 'complete', ref: reward.id, partner: row.partner, memo: `${reward.memo} 추가 적립 회수 (${row.id} 회수)`, handler: actorId, paid: deductionSplit(balances(state, reward.userId), amount, true) });
    notify(state, reward.userId, `교환 회수로 ${reward.memo} 추가 적립 ${amount.toLocaleString('ko-KR')} P도 함께 회수되었습니다.`, 'app/user/activity');
  }
}
// 추천 보너스는 '피추천인이 교환을 완료했다'는 조건으로 지급한다. 회수로 그 조건이 깨지면
// (완료된 교환이 하나도 남지 않거나, 교환 누적이 보너스 기준 금액 아래로 내려가면) 추천인의 보너스를 되돌리고,
// 피추천인이 나중에 다시 정상 교환을 완료하면 다시 지급할 수 있게 한다. (피추천인을 기록하지 않은 예전 보너스는 대상이 아니다)
function clawReferralBonus(state, row, actorId) {
  const owner = account(state, row.userId);
  if (!owner?.referredBy || owner.referralPaid !== true) return;
  const need = Math.max(0, state.settings.bonusMinExchange ?? 0);
  const stillQualified = state.transactions.some(item => item.userId === owner.id && item.type === 'exchange' && item.status === 'complete' && !item.reversed) && exchangedTotal(state, owner.id) >= need;
  if (stillQualified) return;
  const reward = state.transactions.find(item => item.type === 'reward' && item.bonus === 'referral' && item.referee === owner.id && item.status === 'complete' && !item.clawed);
  if (!reward) return;
  owner.referralPaid = false;
  reward.clawed = true;
  const referrer = account(state, reward.userId);
  if (!referrer || referrer.status === 'deleted') return; // 탈퇴한 추천인의 포인트는 이미 소멸했다
  record(state, { userId: reward.userId, type: 'reversal', points: reward.points, status: 'complete', ref: reward.id, memo: `추천 보너스 회수 (${owner.name}님 교환 회수)`, handler: actorId, paid: deductionSplit(balances(state, reward.userId), reward.points, true) });
  notify(state, reward.userId, `${owner.name}님의 교환이 회수되어 추천 보너스 ${reward.points.toLocaleString('ko-KR')} P가 회수되었습니다. ${owner.name}님이 다시 교환을 완료하면 다시 지급됩니다.`, 'app/user/activity');
}
export const activeEvents = state => (state.events ?? []).filter(item => item.active && (!item.until || kstDay() <= item.until));

// 내부망·로컬 주소 판별 (웹훅이 서버 내부를 호출하지 못하게 함). 서버는 전송 직전 DNS 결과도 다시 검사한다.
export function isPrivateHost(host) {
  host = String(host ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || /\.(localhost|local|internal|lan|home|corp)$/.test(host) || !host.includes('.') && !host.includes(':')) return true;
  return isPrivateIp(host);
}
function privateV4(a, b) {
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}
// IPv6 주소를 16비트 8칸으로 펼친다. (끝에 IPv4 표기가 붙은 형태 포함) 형식이 틀리면 null
function expandV6(ip) {
  let text = ip.split('%')[0];
  const tail = text.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (tail) {
    const n = tail.slice(1).map(Number);
    if (n.some(x => x > 255)) return null;
    text = text.slice(0, -tail[0].length) + ((n[0] << 8) | n[1]).toString(16) + ':' + ((n[2] << 8) | n[3]).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const parts = [...head, ...Array(Math.max(0, fill)).fill('0'), ...rest];
  if (parts.length !== 8 || parts.some(p => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  return parts.map(p => parseInt(p, 16));
}
export function isPrivateIp(ip) {
  ip = String(ip ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) return privateV4(Number(v4[1]), Number(v4[2]));
  if (!ip.includes(':')) return false;
  const h = expandV6(ip);
  if (!h) return true; // 해석할 수 없는 주소는 막는다
  const embedded = (hi, lo) => privateV4(hi >> 8, hi & 255) || (hi === 0 && lo === 0);
  if (h.every(x => x === 0) || (h.slice(0, 7).every(x => x === 0) && h[7] === 1)) return true; // :: , ::1
  if (h.slice(0, 5).every(x => x === 0) && (h[5] === 0xffff || h[5] === 0)) return embedded(h[6], h[7]) || h[5] === 0; // IPv4 매핑·호환 주소
  if (h[0] === 0x64 && h[1] === 0xff9b) return true; // NAT64 (내부 IPv4로 변환될 수 있음)
  if (h[0] === 0x2002) return embedded(h[1], h[2]); // 6to4
  if (h[0] === 0x2001 && h[1] === 0) return true; // Teredo
  if (h[0] === 0x2001 && h[1] === 0xdb8) return true; // 문서용
  if (h[0] === 0x100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // 폐기용
  return (h[0] & 0xfe00) === 0xfc00 || (h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xff00) === 0xff00; // 사설·링크로컬·멀티캐스트
}

// ───────── 비밀번호 재설정 ─────────
export function requestReset(state, email, now = Date.now()) {
  const target = byEmail(state, email);
  state.resets = (state.resets ?? []).filter(item => item.expires > now);
  if (!target || !target.password || target.status !== 'active') return null; // 존재 여부는 알리지 않는다.
  if (state.resets.filter(item => item.accountId === target.id).length >= 3) return null;
  const token = security.token();
  state.resets.push({ hash: security.tokenHash(token), accountId: target.id, expires: now + 30 * 60000 });
  return { token, account: target };
}
// 재설정 화면을 열 때 링크가 아직 쓸 수 있는지 미리 확인한다 (사용·만료된 링크면 입력 폼 대신 안내).
export function resetTokenValid(state, token, now = Date.now()) {
  const hash = security.tokenHash(String(token ?? ''));
  return { valid: (state.resets ?? []).some(item => item.hash === hash && item.expires > now) };
}
export function resetWithToken(state, token, password, now = Date.now()) {
  const hash = security.tokenHash(String(token ?? ''));
  const entry = (state.resets ?? []).find(item => item.hash === hash && item.expires > now);
  if (!entry) fail('링크가 만료되었거나 올바르지 않습니다. 비밀번호 찾기를 다시 진행해 주세요.');
  const target = account(state, entry.accountId);
  password = String(password ?? '');
  if (password.length < 8 || !/[a-z]/i.test(password) || !/\d/.test(password)) fail('새 비밀번호는 영문과 숫자를 포함해 8자 이상이어야 합니다.');
  target.password = security.hash(password);
  state.resets = state.resets.filter(item => item.accountId !== target.id);
  log(state, target.id, '비밀번호 재설정', target.email, '재설정 링크 사용');
  return target;
}

// ───────── 이메일 인증 ─────────
// 이메일로 가입한 회원은 인증 메일의 링크를 눌러야 출금·선물을 할 수 있다 (서버에 메일 발송이 설정된 경우). 기존 회원은 인증된 것으로 보고, 소셜 회원은 socialLogin에서 정한다(제공자 인증 이메일·임시 주소 → 인증됨).
export const emailVerified = item => item?.emailVerified !== false;
export function requestEmailVerify(state, userId, now = Date.now()) {
  const target = user(state, userId);
  if (emailVerified(target)) fail('이미 인증된 이메일입니다.');
  state.verifies = (state.verifies ?? []).filter(item => item.expires > now && item.accountId !== target.id);
  const token = security.token();
  state.verifies.push({ hash: security.tokenHash(token), accountId: target.id, email: target.email, expires: now + 24 * 3600000 });
  return { token, account: target };
}
export function verifyEmail(state, token, now = Date.now()) {
  const hash = security.tokenHash(String(token ?? ''));
  const entry = (state.verifies ?? []).find(item => item.hash === hash && item.expires > now);
  if (!entry) fail('인증 링크가 만료되었거나 올바르지 않습니다. 내 지갑에서 인증 메일을 다시 받아 주세요.');
  const target = account(state, entry.accountId);
  if (!target || target.status !== 'active' || target.email !== entry.email) fail('인증할 수 없는 계정입니다.');
  target.emailVerified = true;
  target.emailVerifiedAt = new Date(now).toISOString();
  state.verifies = state.verifies.filter(item => item.accountId !== target.id);
  notify(state, target.id, '이메일 인증이 완료되었습니다. 이제 출금과 선물을 이용할 수 있어요.', 'app/user/overview');
  log(state, target.id, '이메일 인증', target.email, '인증 링크 사용');
  return { id: target.id, email: target.email };
}

// ───────── 쿠폰 취소·환불 ─────────
export function cancelCoupon(state, actorId, id, reason = '') {
  const actor = account(state, actorId);
  const row = state.transactions.find(item => item.id === id && item.type === 'coupon');
  if (!row || !actor) fail('쿠폰을 찾을 수 없습니다.');
  const isAdmin = actor.role === 'admin';
  if (!isAdmin && row.userId !== actorId) fail('쿠폰을 찾을 수 없습니다.');
  // 공급사 발행 대기 중인 주문: 회원은 결과를 기다리고, 관리자는 공급사에 취소를 요청할 수 있다 (발행됐으면 취소, 미발행이면 환불).
  if (row.status === 'pending' && row.fulfillment) {
    if (row.fulfillment.operation === 'cancel') fail('이미 공급사에 취소를 요청한 쿠폰입니다. 결과가 나오면 알려 드릴게요.');
    if (!isAdmin) fail('공급사에서 발행 중인 쿠폰입니다. 발행이 끝난 뒤 쿠폰함에서 취소할 수 있어요.');
    if (!String(reason).trim()) fail('취소 사유를 입력해 주세요.');
    Object.assign(row.fulfillment, { operation: 'cancel', abandonedIssue: true, requestedAt: new Date().toISOString() });
    delete row.fulfillment.staleNotice;
    delete row.fulfillment.review;
    row.handler = actorId;
    row.reason = String(reason).trim().slice(0, 100);
    log(state, actorId, '쿠폰 발행 대기 취소 요청', row.id, `${row.points} P · ${row.reason}`);
    return { id: row.id, points: row.points, status: row.status };
  }
  if (row.status !== 'complete') fail('이미 취소된 쿠폰입니다.');
  if (row.coupon?.used) fail('사용한 쿠폰은 취소할 수 없습니다.');
  if (!isAdmin && row.coupon?.revealed) fail('쿠폰 번호를 확인한 쿠폰은 직접 취소할 수 없습니다. 사용하지 않았다면 고객센터로 문의해 주세요.');
  if (!isAdmin && Date.now() - new Date(row.date) > 7 * 86400000) fail('구매 후 7일이 지나 취소할 수 없습니다. 고객센터로 문의해 주세요.');
  if (isAdmin && !String(reason).trim()) fail('취소 사유를 입력해 주세요.');
  if (row.fulfillment) {
    row.fulfillment.requestedAt = new Date().toISOString();
    delete row.fulfillment.staleNotice;
    if (row.fulfillment.results.cancel) fail('공급사가 취소를 거절한 주문입니다. 고객센터로 문의해 주세요.');
    row.fulfillment.operation = 'cancel';
    row.status = 'pending';
    row.handler = actorId;
    row.reason = String(reason).trim().slice(0, 100);
    return { id: row.id, points: row.points, status: row.status };
  }
  row.status = 'canceled';
  row.updated = new Date().toISOString();
  row.handler = actorId;
  if (reason) row.reason = String(reason).trim().slice(0, 100);
  const product = state.products.find(item => item.id === row.product);
  if (product) product.stock += 1;
  if (isAdmin) {
    notify(state, row.userId, `쿠폰 구매가 취소되어 ${row.points.toLocaleString('ko-KR')} P가 환불되었습니다. 사유: ${row.reason}`, 'app/user/coupons');
    log(state, actorId, '쿠폰 취소', row.id, `${product?.name ?? ''} · ${row.points} P · ${row.reason}`);
  }
  return row;
}

// 공급사 결과가 오지 않는 쿠폰 주문(커넥터 장애·연결 해제·공급사 주문 누락·만료된 번호 등)을, 운영팀이 공급사 관리 화면에서 직접 확인한 결과로 마감한다.
// outcome: issued(발행 확인 → 번호·유효기간 입력, 회원에게 전달) | refund(미발행·취소 확인 → 포인트 환불). 나중에 커넥터가 다른 결과를 보내면 409로 거절된다.
export function resolveCoupon(state, adminId, id, { outcome, code, expires, note } = {}) {
  admin(state, adminId);
  const row = state.transactions.find(item => item.id === id && item.type === 'coupon' && item.status === 'pending' && item.fulfillment) ?? fail('공급사 결과를 기다리는 쿠폰 주문을 찾을 수 없습니다.', 404);
  const f = row.fulfillment;
  const memo = clip(note, 100);
  if (memo.length < 2) fail('확인 근거를 입력해 주세요. (예: 공급사 관리 화면에서 12/2 발행 확인)');
  const now = new Date().toISOString();
  const product = state.products.find(item => item.id === row.product);
  if (outcome === 'issued') {
    code = String(code ?? '').trim();
    const until = Date.parse(String(expires ?? '').length === 10 ? expires + 'T23:59:59+09:00' : expires);
    if (!/^[A-Za-z0-9-]{4,128}$/.test(code)) fail('쿠폰 번호를 영문·숫자·- 4~128자로 입력해 주세요.');
    if (!(until > Date.now())) fail('유효기간이 지나지 않은 날짜를 입력해 주세요. 이미 만료된 번호라면 환불로 처리해 주세요.');
    Object.assign(row.coupon, { code, expires: new Date(until).toISOString() });
    f.results[f.operation] = f.operation === 'cancel' ? 'not_canceled' : 'issued';
    if (f.operation === 'cancel') f.results.issue ??= 'issued';
    row.status = 'complete';
    queueTransactionAlert(state, row, 'voucher_issued');
    notify(state, row.userId, `${product?.name ?? '쿠폰'} 쿠폰·상품권이 발행되었습니다. 쿠폰함에서 번호를 확인해 주세요.`, 'app/user/coupons');
  } else if (outcome === 'refund') {
    f.results[f.operation] = f.operation === 'cancel' ? 'canceled' : 'not_issued';
    row.coupon.code = '';
    row.status = 'canceled';
    if (product) product.stock++;
    queueTransactionAlert(state, row, 'voucher_refunded');
    notify(state, row.userId, `${product?.name ?? '쿠폰'} 주문이 발행되지 않아 ${row.points.toLocaleString('ko-KR')} P를 돌려드렸습니다.`, 'app/user/coupons');
  } else fail('확인 결과를 선택해 주세요.');
  row.updated = now;
  f.manual = { by: adminId, at: now, outcome, note: memo };
  delete f.review;
  delete f.staleNotice;
  log(state, adminId, '쿠폰 결과 직접 확인', row.id, `${product?.name ?? ''} · ${row.points.toLocaleString('ko-KR')} P · ${outcome === 'issued' ? '발행 확인 → 번호 전달' : '미발행 확인 → 환불'} · ${memo}`);
  return { id: row.id, status: row.status };
}

// ───────── 원장 점검 ─────────
// 운영 데이터가 업무 규칙대로 맞물려 있는지 확인한다 (무작위 업무 시뮬레이션 tools/fuzz.mjs와 같은 검사).
// 서버가 하루 한 번 실행해 문제가 있으면 운영팀에 알리고, 최고 관리자가 외부 연동 화면에서 직접 실행할 수도 있다.
// 돌려주는 값: [{ code, title, ref, detail }] — 비어 있으면 정상
export function ledgerCheck(state) {
  const problems = [];
  const bad = (code, title, ref, detail = '') => { if (problems.length < 200) problems.push({ code, title, ref: String(ref ?? ''), detail: typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 200) }); };
  const byId = new Map();
  const clawedBy = new Map();
  for (const row of state.transactions) {
    if (byId.has(row.id)) bad('duplicate_id', '거래번호 중복', row.id);
    byId.set(row.id, row);
    if (row.type === 'reversal' && row.ref) clawedBy.set(row.ref, (clawedBy.get(row.ref) ?? 0) + row.points);
  }
  const pendingConfirms = new Set(state.confirmations.filter(item => item.status === 'pending').map(item => item.id));
  for (const row of state.transactions) {
    if (!Number.isSafeInteger(row.points) || (row.type !== 'adjust' && row.points <= 0)) bad('bad_points', '포인트 값 이상', row.id, { type: row.type, points: row.points });
    if (row.type === 'withdrawal') {
      if (row.status === 'processing' && !row.payout) bad('payout_missing', '이체 중인데 지급 정보 없음', row.id);
      if (row.status === 'complete' && row.payout && row.payout.status !== 'paid') bad('payout_status', '출금 완료인데 지급 상태가 다름', row.id, row.payout.status);
      if (row.status === 'processing' && row.payout?.status === 'paid') bad('payout_status', '입금 완료인데 출금이 이체 중', row.id);
      if (!(row.fee >= 0 && row.fee < row.points)) bad('fee', '출금 수수료 이상', row.id, { fee: row.fee, points: row.points });
    }
    if (row.type === 'coupon') {
      if (row.status === 'complete' && row.fulfillment && !row.coupon?.code) bad('coupon_code', '발행 완료 쿠폰에 번호 없음', row.id);
      if (row.paid && (row.paid.charge + row.paid.bonus + row.paid.point !== row.points || Object.values(row.paid).some(value => value < 0))) bad('coupon_paid', '쿠폰 결제 구성 합계 불일치', row.id, row.paid);
    }
    if (row.type === 'exchange' && row.status === 'confirming' && !pendingConfirms.has(row.confirmId)) bad('confirm_orphan', '승인 대기 전환인데 대기 중인 확정 요청 없음', row.id);
    if (row.type === 'reward' && row.bonus === 'referral' && row.referee) {
      const clawed = clawedBy.get(row.id) ?? 0;
      const referrer = state.accounts.find(item => item.id === row.userId);
      if (clawed > row.points) bad('referral_claw', '추천 보너스보다 많이 회수', row.id, { points: row.points, clawed });
      if (row.clawed && clawed !== row.points && referrer?.status !== 'deleted') bad('referral_claw', '회수 표시된 추천 보너스가 덜 회수됨', row.id, { points: row.points, clawed });
      if (!row.clawed && clawed) bad('referral_claw', '회수 표시 없이 추천 보너스가 회수됨', row.id);
    }
    if (row.type === 'reward' && row.event && row.refs) {
      const clawed = clawedBy.get(row.id) ?? 0;
      if (clawed > row.points) bad('event_claw', '이벤트 추가 적립보다 많이 회수', row.id, { points: row.points, clawed });
      if (row.refs.every(id => byId.get(id)?.reversed) && clawed !== row.points) bad('event_claw', '근거 교환이 모두 회수됐는데 추가 적립이 남음', row.id, { points: row.points, clawed });
    }
  }
  const reversedUsers = new Set(state.transactions.filter(row => row.type === 'reversal').map(row => row.userId));
  const owned = rowsByUser(state);
  for (const member of state.accounts.filter(item => item.role === 'user')) {
    const b = balances(state, member.id, owned.of(member.id));
    if (Object.values(b).some(value => !Number.isFinite(value))) { bad('balance', '잔액 계산 오류', member.id); continue; }
    if (b.available < 0 && !reversedUsers.has(member.id)) bad('balance', '회수 없이 잔액 마이너스', member.id, b.available);
    if (b.withdrawable < 0 || b.withdrawable > Math.max(0, b.available)) bad('balance', '출금 가능 포인트가 잔액 범위를 벗어남', member.id, b);
    if (member.status === 'deleted') {
      const open = state.transactions.filter(row => row.userId === member.id && ['pending', 'processing', 'held', 'confirming'].includes(row.status) && !(row.type === 'reward' && row.hold) && !(row.type === 'coupon' && row.fulfillment?.operation === 'cancel'));
      if (open.length) bad('deleted_open', '탈퇴 회원에게 진행 중인 거래가 남음', member.id, open.map(row => row.id).join(', '));
      if (member.bank || member.phone || member.password) bad('deleted_private', '탈퇴 회원 개인정보가 남음', member.id);
    }
  }
  for (const item of state.confirmations) {
    const rows = item.rows.map(id => byId.get(id));
    const expect = { pending: 'confirming', approved: 'complete' }[item.status];
    if (!expect) continue;
    if (rows.reduce((sum, row) => sum + (row?.points ?? 0), 0) !== item.points) bad('confirm_sum', '확정 요청 금액과 전환 합계 불일치', item.id);
    if (rows.some(row => row?.status !== expect)) bad('confirm_status', '확정 요청 상태와 전환 상태 불일치', item.id, rows.map(row => row?.status ?? '없음').join(','));
  }
  for (const product of state.products) if (product.stock < 0) bad('stock', '재고 마이너스', product.id, product.stock);
  const active = (state.statements ?? []).filter(item => item.status !== 'canceled');
  const activeIds = new Set(active.map(item => item.id));
  const billed = new Map();
  for (const row of state.transactions) if (row.settled) { const list = billed.get(row.settled); if (list) list.push(row); else billed.set(row.settled, [row]); }
  for (const item of state.statements ?? []) {
    if (item.points !== item.gross - (item.deduct ?? 0) || item.points < 0) bad('statement_math', '정산서 금액 계산 불일치', item.id);
    const rows = billed.get(item.id) ?? [];
    if (item.status === 'canceled' && rows.length) bad('statement_canceled', '취소된 정산서에 교환이 남아 있음', item.id, rows.length + '건');
    if (item.status === 'issued' && item.tagged) {
      const own = rows.filter(row => row.status === 'complete' && !row.reversed);
      if (own.reduce((sum, row) => sum + row.points, 0) !== item.gross || own.length !== item.count) bad('statement_rows', '발행 정산서와 들어간 교환 합계 불일치', item.id);
    }
  }
  for (const row of state.transactions) {
    if (row.type !== 'exchange' || row.status !== 'complete' || row.reversed) continue;
    if (row.settled && !activeIds.has(row.settled)) bad('statement_ref', '없는 정산서를 가리키는 교환', row.id, row.settled);
    if (!row.settled) {
      const day = kstDay(row.updated ?? row.date);
      const covering = active.find(item => item.partner === row.partner && item.tagged && item.from <= day && day <= item.to);
      if (covering) bad('statement_missing', '발행된 정산 기간의 교환이 정산서에 없음', row.id, covering.id);
    }
  }
  for (const item of state.settleAdjust ?? []) if (!(item.points > 0)) bad('settle_adjust', '정산 조정 금액 이상', item.id ?? item.exchangeId);
  // 선물 수수료: 보낸 금액보다 작아야 하고, 받은 쪽 금액과 합이 맞아야 한다 (보낸 직후에 받은 기록이 이어진다).
  for (const row of state.transactions) {
    if (row.type !== 'gift_out' || row.fee === undefined) continue;
    if (!(row.fee > 0 && row.fee < row.points)) bad('gift_fee', '선물 수수료 이상', row.id, { fee: row.fee, points: row.points });
  }
  // 호출 방식 웹하드: 전환 시도와 원장이 짝이 맞는지, 웹하드에 보낼 통지가 빠지지 않았는지
  const callRows = new Map();
  for (const row of state.transactions) {
    if (row.type !== 'exchange' || !row.call) continue;
    const key = row.partner + ':' + row.transferId;
    const list = callRows.get(key); if (list) list.push(row); else callRows.set(key, [row]);
  }
  const attemptKeys = new Set();
  for (const attempt of state.callAttempts ?? []) {
    const key = attempt.partner + ':' + attempt.id;
    attemptKeys.add(key);
    const rows = callRows.get(key) ?? [];
    const age = Date.now() - new Date(attempt.updated ?? attempt.date);
    if (attempt.status === 'done') {
      if (!rows.length) { bad('call_attempt', '적립 완료로 표시된 전환 신청에 원장 기록이 없음', attempt.id); continue; }
      if (rows.reduce((sum, row) => sum + row.source, 0) !== attempt.source || rows.reduce((sum, row) => sum + row.points, 0) !== attempt.points) bad('call_attempt', '전환 신청 금액과 원장 합계 불일치', attempt.id, { source: attempt.source, points: attempt.points });
      const done = rows.filter(row => row.status === 'complete').length;
      if (done && !attempt.queued?.S) bad('call_notice', '확정된 전환인데 웹하드 매체승인 통지가 없음', attempt.id);
      if (done === rows.length && !attempt.queued?.Y) bad('call_notice', '모두 확정된 전환인데 웹하드 교환완료 통지가 없음', attempt.id);
      if (rows.some(row => row.status === 'canceled') && rows.some(row => row.status !== 'canceled')) bad('call_attempt', '전환 1건이 일부만 취소됨 (웹하드는 전체만 되돌릴 수 있음)', attempt.id);
    } else {
      if (rows.length) bad('call_attempt', '적립되지 않은 전환 신청에 원장 기록이 있음', attempt.id, attempt.status);
      if (attempt.status === 'calling' && age > 10 * 60000) bad('call_stuck', '웹하드 호출 중 상태가 10분 넘게 이어짐', attempt.id);
      if (attempt.status === 'unknown' && age > day) bad('call_stuck', '결과를 모르는 전환 신청이 하루 넘게 남아 있음 (웹하드에 확인 필요)', attempt.id);
    }
  }
  for (const key of callRows.keys()) if (!attemptKeys.has(key)) bad('call_attempt', '호출 방식 전환인데 전환 신청 기록이 없음', key);
  return problems;
}
// 원장 점검을 실행하고 결과를 남긴다 (화면·알림용). 결과가 바뀔 때만 운영팀에 알린다.
export function runLedgerCheck(state, actorId = 'system') {
  const problems = ledgerCheck(state);
  const previous = state.ledgerCheck?.problems?.length ?? 0;
  state.ledgerCheck = { at: new Date().toISOString(), by: actorId, problems: problems.slice(0, 50), count: problems.length };
  if (problems.length && problems.length !== previous) notify(state, 'admin', `원장 점검에서 확인이 필요한 항목 ${problems.length}건이 나왔습니다. 외부 연동 화면의 원장 점검에서 확인해 주세요.`, 'app/admin/integrations');
  if (actorId !== 'system') log(state, actorId, '원장 점검', problems.length ? `확인 필요 ${problems.length}건` : '이상 없음', '');
  return state.ledgerCheck;
}

// [지금 백업 올리기] 결과를 감사 기록에 남긴다. 업로드는 서버(server.mjs)가 먼저 하고 결과를 넘겨준다.
export function recordBackupRun(state, adminId, run) {
  admin(state, adminId);
  if (!run) fail('외부 백업 저장소가 설정되지 않았습니다. 서버의 .env에 BACKUP_S3_* 설정을 넣어 주세요.', 503);
  log(state, adminId, '외부 백업 실행', run.ok ? '성공' : '실패', run.ok ? `${run.key} · ${Math.round(run.bytes / 1024)}KB` : run.error ?? '');
  if (!run.ok) fail(`외부 백업에 실패했습니다: ${run.error}`, 502, { keep: true });
  return { ok: true, key: run.key, bytes: run.bytes, at: run.at };
}

// ───────── 정산 대사 ─────────
// 제휴사가 자기 장부의 일자별 합계를 확인(입력)하면 우리 원장과 비교한다.
export function settlementOurs(state, partnerId, date) {
  const rows = state.transactions.filter(row => row.type === 'exchange' && row.partner === partnerId && row.status === 'complete' && !row.reversed && kstDay(row.updated ?? row.date) === date);
  return { count: rows.length, amount: rows.reduce((sum, row) => sum + row.source, 0), points: rows.reduce((sum, row) => sum + row.points, 0) };
}
export function settlementStatus(state, partnerId, date) {
  const ours = settlementOurs(state, partnerId, date);
  const theirs = state.settlements?.[partnerId + ':' + date] ?? null;
  const status = !theirs ? (ours.count ? 'unconfirmed' : 'empty') : theirs.count === ours.count && theirs.amount === ours.amount ? 'match' : 'mismatch';
  return { ours, theirs, status, diff: theirs ? theirs.amount - ours.amount : 0 };
}
// 달력에 실제로 있는 날짜(YYYY-MM-DD)인지 (2026-02-31 같은 값이 원장·설정에 들어가지 않게)
export function realDay(value) {
  const text = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const at = new Date(text + 'T00:00:00Z');
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
}
export function confirmSettlement(state, partnerId, date, { count, amount }, by = 'partner-api') {
  if (!partnerOf(state, partnerId)) fail('제휴사를 찾을 수 없습니다.');
  if (!realDay(date) || date > kstDay()) fail('대사 일자를 확인해 주세요.');
  count = int(Number(count)); amount = int(Number(amount));
  if (!(count >= 0) || !(amount >= 0)) fail('건수와 금액을 확인해 주세요.');
  state.settlements ??= {};
  state.settlements[partnerId + ':' + date] = { count, amount, by, at: new Date().toISOString() };
  const result = settlementStatus(state, partnerId, date);
  if (result.status === 'mismatch') notify(state, 'admin', `${partnerOf(state, partnerId).name} ${date} 정산 불일치 (차이 ${result.diff.toLocaleString('ko-KR')} P)`, 'app/admin/settlement');
  return result;
}

// ───────── 교환 이벤트 ─────────
export function setEventActive(state, adminId, id, active) {
  admin(state, adminId);
  const event = (state.events ?? []).find(item => item.id === id) ?? fail('이벤트를 찾을 수 없습니다.');
  event.active = !!active;
  log(state, adminId, active ? '이벤트 시작' : '이벤트 중지', event.title, '');
}
export function createEvent(state, adminId, { partner, rate, until, title, firstOnly }) {
  admin(state, adminId);
  if (!partnerOf(state, partner)) fail('제휴사를 선택해 주세요.');
  rate = int(Number(rate));
  if (!(rate >= 1 && rate <= 50)) fail('추가 적립률은 1~50% 사이로 입력해 주세요.');
  if (!realDay(until) || until < kstDay()) fail('종료일을 오늘 이후로 선택해 주세요.');
  title = String(title ?? '').trim() || `${partnerOf(state, partner).name} 교환 ${rate}% 추가 적립`;
  const event = { id: timeId('e', state.events), partner, rate, from: kstDay(), until, title: title.slice(0, 40), firstOnly: !!firstOnly, active: true };
  (state.events ??= []).unshift(event);
  log(state, adminId, '이벤트 등록', event.title, `${rate}% · ~${until}${firstOnly ? ' · 첫 교환만' : ''}`);
  return event;
}

// ───────── 2단계 인증 (OTP) ─────────
// 비밀키 생성·코드 확인은 서버(server.mjs)가 security.totpSecret / security.totpCheck로 제공한다.
export function setupTotp(state, id) {
  const target = account(state, id);
  if (!target || target.role === 'user' || !target.password) fail('운영진 이메일 계정만 2단계 인증을 설정할 수 있습니다.');
  if (!security.totpSecret) fail('2단계 인증은 서버를 실행한 환경에서만 설정할 수 있습니다.');
  if (target.totp?.enabled) fail('이미 2단계 인증을 사용 중입니다.');
  const secret = security.totpSecret();
  target.totp = { secret, enabled: false };
  return { secret, uri: `otpauth://totp/${encodeURIComponent('SmilePoint:' + target.email)}?secret=${secret}&issuer=SmilePoint&digits=6&period=30` };
}
export function enableTotp(state, id, code) {
  const target = account(state, id);
  if (!target?.totp?.secret || target.totp.enabled) fail('2단계 인증 설정을 다시 시작해 주세요.');
  const step = security.totpCheck?.(target.totp.secret, String(code ?? '').trim(), null);
  if (step === null || step === undefined) fail('인증 코드가 올바르지 않습니다. 휴대폰 시간이 맞는지 확인해 주세요.');
  Object.assign(target.totp, { enabled: true, last: step, enabledAt: new Date().toISOString() });
  log(state, id, '2단계 인증 사용', target.email, '');
}
export function disableTotp(state, id, code) {
  const target = account(state, id);
  if (!target?.totp?.enabled) fail('2단계 인증을 사용하고 있지 않습니다.');
  const step = security.totpCheck?.(target.totp.secret, String(code ?? '').trim(), target.totp.last);
  if (step === null || step === undefined) fail('인증 코드가 올바르지 않습니다.');
  delete target.totp;
  log(state, id, '2단계 인증 해제', target.email, '');
}

// ───────── 회원 탈퇴 ─────────
// 거래 원장은 관련 법령(전자상거래법 등)에 따라 보관해야 하므로 지우지 않고, 회원 개인정보만 즉시 파기(익명화)한다.
export function deleteAccount(state, userId, { password, confirm } = {}) {
  const target = user(state, userId);
  if (target.password ? !security.verify(String(password ?? ''), target.password) : String(confirm ?? '').trim() !== '탈퇴') fail(target.password ? '비밀번호가 일치하지 않습니다.' : "확인을 위해 '탈퇴'를 입력해 주세요.");
  if (state.transactions.some(row => row.userId === userId && ['pending', 'processing'].includes(row.status) && ['exchange', 'withdrawal', 'coupon'].includes(row.type))) fail('처리 중인 교환·출금·쿠폰 주문이 있어 탈퇴할 수 없습니다. 처리가 끝난 뒤 다시 시도해 주세요.');
  if (state.transactions.some(row => row.userId === userId && row.type === 'exchange' && ['held', 'confirming'].includes(row.status))) fail('웹하드에서 넘어온 미확정 포인트가 있어 탈퇴할 수 없습니다. 포인트를 확정해 사용하거나 고객센터로 문의해 주세요.');
  if ((state.callAttempts ?? []).some(item => item.userId === userId && (item.status === 'calling' || item.status === 'unknown'))) fail('결과를 확인 중인 웹하드 전환 신청이 있어 탈퇴할 수 없습니다. 확인이 끝난 뒤 다시 시도해 주세요.');
  // 결제창에서 돌아와 승인 결과를 확인 중인 충전이 있으면 탈퇴를 미룬다 (결제만 되고 포인트를 받을 계정이 없어지는 일 방지).
  if (state.transactions.some(row => row.userId === userId && row.type === 'charge' && row.status === 'pending' && row.pg?.paymentKey)) fail('결제 승인 결과를 확인하고 있는 충전이 있어 탈퇴할 수 없습니다. 1~2분 뒤 충전 내역을 확인한 다음 다시 시도해 주세요.');
  // 결제하지 않고 남겨 둔 결제 대기 충전은 닫는다.
  for (const row of state.transactions.filter(item => item.userId === userId && item.type === 'charge' && item.status === 'pending')) failCharge(state, row.id, '회원 탈퇴');
  const last = balances(state, userId).available;
  const left = Math.max(0, last);
  const oldEmail = target.email;
  for (const [partnerId, link] of Object.entries(target.links ?? {})) if (link.verified) queueWebhook(state, partnerId, 'member.unlinked', { member: link.loginId });
  for (const row of state.transactions) if (row.userId === userId && row.hold && row.status === 'pending') row.status = 'canceled';
  Object.assign(target, { status: 'deleted', deletedAt: new Date().toISOString(), name: '탈퇴 회원', email: `deleted+${userId}@deleted.invalid`, phone: '', password: '', photo: '', bank: null, links: {}, referral: null, notify: { email: false, sms: false, marketing: false } });
  for (const key of ['bankRequest', 'social', 'totp', 'lastLogin', 'logins', 'linkTries', 'bankTries', 'consent', 'fees']) delete target[key];
  delete state.attendance[userId];
  state.resets = (state.resets ?? []).filter(item => item.accountId !== userId);
  // 이메일이 남아 있는 인증 요청·발송 대기 메일도 함께 파기한다.
  state.verifies = (state.verifies ?? []).filter(item => item.accountId !== userId);
  if (state.mailQueue) state.mailQueue = state.mailQueue.filter(item => item.to !== oldEmail);
  // 탈퇴한 회원의 알림함은 다시 볼 사람이 없으므로 지우고, 감사 기록에 남은 이메일은 회원 번호로 바꾼다 (거래 기록은 법정 기간 동안 보관).
  state.notifications = state.notifications.filter(item => item.to !== userId);
  for (const entry of state.audit) if (entry.target === oldEmail) entry.target = userId;
  log(state, userId, '회원 탈퇴', userId, left ? `잔여 ${left.toLocaleString('ko-KR')} P 소멸` : last < 0 ? `마이너스 잔액 ${last.toLocaleString('ko-KR')} P` : '');
  // 교환 회수로 갚아야 할 포인트가 남은 채 탈퇴하면 운영팀이 알 수 있게 한다.
  if (last < 0) notify(state, 'admin', `마이너스 잔액 ${last.toLocaleString('ko-KR')} P인 회원이 탈퇴했습니다. (${userId})`, 'app/admin/audit');
  state.session = null;
  return { left };
}

// 이전 버전에 저장된 데이터에 새 항목의 기본값을 채운다.
export function normalize(state, demo = true) {
  // 이전 버전의 실지급 실패에는 통신 오류도 섞여 있어 결과를 다시 조회한다.
  for (const row of state.transactions ?? []) {
    const p = row.payout;
    if (row.status === 'processing' && p?.status === 'sending') p.status = 'checking';
    if (row.status === 'processing' && p?.status === 'failed' && !p.confirmedUnpaid && p.provider !== '모의 지급대행' && p.error !== '출금 계좌를 확인할 수 없음') {
      Object.assign(p, { status: 'checking', sentAt: p.failedAt || row.date });
    }
  }
  state.settings = { fee: 500, withdrawalMinimum: 5000, dailyWithdrawLimit: 500000, attendancePoints: 10, attendanceBonus: 50, signupBonus: 1000, referralBonus: 500, giftMinimum: 1000, dailyGiftLimit: 100000, maintenance: false, ...state.settings };
  state.settings.appearance = appearance(state.settings.appearance);
  state.settings.mockWebhardBalance ??= demo;
  state.settings.payoutMode ??= demo ? 'api' : 'manual';
  state.settings.payoutAutoLimit ??= 0;
  state.settings.rewardCashout ??= false; // 혜택 포인트는 기본으로 쿠폰·상품권 전용
  state.settings.withdrawHoldHours ??= 0;
  state.settings.requireStaffTotp ??= true; // 운영 모드에서 운영진 2단계 인증 필수
  state.settings.bonusMinExchange ??= 10000; // 가입·추천 보너스는 교환 누적이 이 금액 이상일 때 지급
  state.settings.referralMonthlyCap ??= 10; // 추천인 보너스는 한 달 최대 인원 (0이면 제한 없음)
  state.settleAdjust ??= []; // 입금 끝난 정산서에 포함된 교환이 회수되면 다음 정산서에서 차감할 금액
  // 이전 버전(건당 고정 수수료) 데이터는 처음 한 번 새 출금 정책(수수료 5.5%, 최소 1만 P)으로 바꾼다.
  if (state.settings.withdrawFeeRate === undefined) Object.assign(state.settings, feeDefaults);
  state.settings = { ...feeDefaults, ...chargeDefaults, ...state.settings };
  state.confirmations ??= [];
  state.statements ??= [];
  // 이전 버전 정산서: 기간 안의 교환에 정산서 번호를 기록한다 (먼저 발행한 정산서부터, 이미 기록된 교환은 건너뜀).
  for (const item of [...state.statements].reverse()) {
    if (item.tagged || item.status === 'canceled') continue;
    for (const row of state.transactions ?? []) {
      if (row.type !== 'exchange' || row.partner !== item.partner || row.status !== 'complete' || row.settled) continue;
      const day = kstDay(row.updated ?? row.date);
      if (day >= item.from && day <= item.to) row.settled = item.id;
    }
    item.tagged = true;
  }
  state.memos ??= [];
  for (const product of state.products ?? []) product.supplyPrice ??= defaultSupply(product.cost);
  state.events ??= [];
  state.webhardBalances ??= {};
  state.resets ??= [];
  state.settlements ??= {};
  state.apiLogs ??= [];
  state.webhooks ??= [];
  state.callAttempts ??= [];
  for (const partner of state.partners ?? []) { partner.dailyLimit ??= 1000000; partner.reviewOver ??= 100000; partner.creditLimit ??= 0; partner.webhookSecret ??= newWebhookSecret(); partner.flow ??= 'push'; partner.demoAutoApprove ??= !!demo && partner.id !== 'green'; partner.settleCycle ??= 'monthly'; partner.settleDue ??= 10; }
  for (const item of state.accounts ?? []) for (const link of Object.values(item.links ?? {})) link.verified ??= !!demo;
  // 이전 버전에서 임시 주소로 가입한 소셜 회원은 인증 메일을 받을 수 없어 출금이 막혀 있었다 → 인증된 것으로 보정
  for (const item of state.accounts ?? []) if (item.emailVerified === false && item.provider !== 'email' && isPlaceholderEmail(item.email)) Object.assign(item, { emailVerified: true, emailVerifiedBy: 'social-no-email' });
  for (const row of state.transactions ?? []) if (row.type === 'coupon' && row.coupon) row.coupon.revealed ??= true;
  return state;
}
