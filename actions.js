// 브라우저(데모 모드)와 서버(server.mjs)가 함께 쓰는 기능 목록.
// 요청한 사람(actor)은 서버 세션으로만 정해지며, 각 기능은 state.js에서 권한을 다시 검사한다.
import { testAccounts } from './catalog.js';
import * as S from './state.js';

const user = run => ({ role: 'user', run });
const partner = run => ({ role: 'partner', run });
const admin = run => ({ role: 'admin', run });
const reviewer = run => ({ role: ['partner', 'admin'], run });
const anyone = run => ({ run });
const open = (run, extra = {}) => ({ public: true, run, ...extra });
const consentOf = p => ({ terms: !!p.terms, privacy: !!p.privacy, age: !!p.age, marketing: !!p.marketing });
const demoOnly = (result, o) => { if (o.demo) return result; const { code, ...rest } = result; return rest; };
// 이메일 인증 확인 (서버에 메일 발송이 설정됐거나 서버 데모일 때 o.emailVerify가 켜진다)
const verified = (a, o, what) => { if (o.emailVerify && !S.emailVerified(a)) throw new S.AppError(`이메일 인증을 마친 뒤 ${what}할 수 있습니다. 내 지갑 상단의 [인증 메일 받기]를 눌러 주세요.`, 403, { code: 'email_unverified' }); };

export const ops = {
  // 인증
  login: open((s, _, p) => S.login(s, p.email, p.password, p.otp), { auth: true }),
  loginAs: open((s, _, p) => {
    if (!testAccounts.some(item => item.id === p.id)) throw new S.AppError('테스트 계정이 아닙니다.', 403);
    return S.loginAs(s, p.id);
  }, { auth: true, demo: true }),
  socialDemo: open((s, _, p) => S.socialLogin(s, p.provider, null, new Date(), consentOf(p)), { auth: true, demo: true }),
  // 실제 OAuth 첫 가입: 서버가 보관한 소셜 프로필(token)에 약관 동의를 더해 가입을 마친다.
  socialComplete: open((s, _, p, o) => {
    const pending = o.takeSocial?.(String(p.token ?? ''));
    if (!pending) throw new S.AppError('소셜 로그인 시간이 지났습니다. 처음부터 다시 시도해 주세요.', 410);
    return S.socialLogin(s, pending.provider, pending.profile, new Date(), consentOf(p));
  }, { auth: true }),
  signup: open((s, _, p) => S.signup(s, { ...p, provider: 'email' }), { auth: true }),
  logout: open(s => S.logout(s)),
  // 다른 기기 모두 로그아웃: 로그인 세션은 서버가 관리하므로 실제로 끊는 일은 server.mjs가 한다 (서버 없는 데모에는 다른 기기가 없다).
  logoutOthers: anyone(() => ({ count: 0 })),
  // 호출 방식 웹하드 연결 테스트: 서버가 실제로 부를 수 있으면 calling을 돌려주고 server.mjs가 이어서 진단한다.
  probePartner: admin((s, a, p, o) => {
    const started = S.probeStart(s, a.id, p.partnerId, p.loginId, p.password);
    if (o.callLive?.(p.partnerId)) return { calling: true, loginId: started.loginId };
    return S.probeOffline(started.partner, o.demo);
  }),
  requestReset: open((s, _, p) => S.requestReset(s, p.email)),
  resetWithToken: open((s, _, p) => S.resetWithToken(s, p.token, p.password)),
  checkResetToken: open((s, _, p) => S.resetTokenValid(s, p.token)),

  // 사용자
  exchange: user((s, a, p) => S.exchange(s, a.id, p.partnerId, p.amount)),
  // 웹하드에서 넘어온 미확정 포인트 확정 (전액·일부) → 웹하드 사용 승인 후 사용 가능
  requestConfirm: user((s, a, p) => S.requestConfirm(s, a.id, p.partnerId, p.amount)),
  requestConfirmAll: user((s, a) => S.requestConfirmAll(s, a.id)),
  // 데모 전용: 웹하드에서 전환을 신청한 것처럼 흉내 낸다
  simulateTransfer: { ...user((s, a, p) => S.simulateTransfer(s, a.id, p.partnerId, p.amount)), demo: true },
  // 포인트 충전: 데모는 모의 PG가 바로 승인한다. 운영은 PG 계약·연동 후 결제창을 거쳐 승인된다.
  charge: user((s, a, p, o) => {
    if (!o.demo && !o.pg) throw new S.AppError('카드 결제(PG) 연동을 준비 중입니다. 연동이 끝나면 충전할 수 있습니다.', 503);
    // PG 연동 시: 대기 원장만 만들고 결제창 정보를 돌려준다. 승인은 결제창에서 돌아온 뒤 서버가 확인한다.
    const row = S.startCharge(s, a.id, p.amount, p.method);
    if (o.pg) return o.pg(row);
    return S.completeCharge(s, row.id, { provider: '모의 PG', ref: 'MOCK-PG-' + row.id });
  }),
  // 결제창을 닫고 남은 결제 대기 충전을 회원이 직접 닫는다 (결제 키가 있는 승인 확인 중 건은 제외)
  closeCharge: user((s, a, p) => S.closeCharge(s, a.id, String(p.id ?? ''))),
  // 인증번호는 데모에서만 화면에 돌려준다 (운영에서는 제휴사·은행을 통해서만 전달).
  linkPartner: user((s, a, p, o) => demoOnly(S.linkPartner(s, a.id, p.partnerId, p.loginId), o)),
  confirmLink: user((s, a, p) => S.confirmLink(s, a.id, p.partnerId, p.code)),
  unlinkPartner: user((s, a, p) => S.unlinkPartner(s, a.id, p.partnerId)),
  // 호출 방식 웹하드(포인트리 호환 규격 등): 아이디·비밀번호로 연결하고, 스마일 포인트에서 전환을 신청한다.
  // 서버에서는 입력값만 확인해 { calling: true }를 돌려주고, 서버가 웹하드를 호출한 뒤 결과를 반영한다 (server.mjs runCall).
  // 비밀번호는 호출에만 쓰고 저장하지 않는다. 서버 없는 데모에서는 웹하드 호출을 흉내 낸다.
  callLink: user((s, a, p, o) => {
    S.callPassword(p.password);
    const started = S.callLinkStart(s, a.id, p.partnerId, p.loginId);
    if (o.callLive?.(p.partnerId)) return { calling: true, loginId: started.loginId };
    if (!o.demo) throw new S.AppError('웹하드 호출 주소가 아직 설정되지 않아 연결할 수 없습니다. 고객센터로 문의해 주세요.', 503);
    return S.callLinkFinish(s, a.id, p.partnerId, started.loginId);
  }),
  callBalance: user((s, a, p, o) => {
    S.callPassword(p.password);
    if (!S.account(s, a.id).links?.[p.partnerId]?.verified) throw new S.AppError('먼저 웹하드 계정을 연결해 주세요.');
    if (o.callLive?.(p.partnerId)) return { calling: true };
    if (!o.demo) throw new S.AppError('웹하드 호출 주소가 아직 설정되지 않았습니다. 고객센터로 문의해 주세요.', 503);
    return { balance: S.partnerAvailable(s, a.id, p.partnerId) };
  }),
  callExchange: user((s, a, p, o) => {
    S.callPassword(p.password);
    const live = !!o.callLive?.(p.partnerId);
    if (!live && !o.demo) throw new S.AppError('웹하드 호출 주소가 아직 설정되지 않아 전환할 수 없습니다. 고객센터로 문의해 주세요.', 503);
    const attempt = S.callExchangeStart(s, a.id, p.partnerId, p.amount);
    if (live) return { calling: true, exCode: attempt.id };
    return S.callExchangeFinish(s, attempt.id, { result: 'ok' }).row;
  }),
  // 아직 확정하지 않은 전환 1건을 웹하드로 되돌린다 (호출 방식 웹하드만)
  cancelMyTransfer: user((s, a, p) => S.cancelMyTransfer(s, a.id, p.partnerId, p.transferId)),
  withdraw: user((s, a, p, o) => { verified(a, o, '출금'); return S.withdraw(s, a.id, p.amount); }),
  setBank: user((s, a, p, o) => demoOnly(S.setBank(s, a.id, p), o)),
  confirmBank: user((s, a, p) => S.confirmBank(s, a.id, p.code)),
  cancelBankRequest: user((s, a) => S.cancelBankRequest(s, a.id)),
  // 쿠폰 발행: 데모는 자체 번호로 흐름만 보여 준다. 운영은 쿠폰 공급사 API 연동 후에만 판매한다.
  order: user((s, a, p, o) => {
    if (!o.demo && !o.coupon) throw new S.AppError('모바일 쿠폰 발행 연동을 준비 중입니다. 연동이 끝나면 구매할 수 있습니다.', 503);
    const sku = !o.demo && o.couponSkus && Object.hasOwn(o.couponSkus, p.productId) ? o.couponSkus[p.productId] : null;
    if (!o.demo && !sku) throw new S.AppError('공급사에 연결된 상품만 구매할 수 있습니다.', 503);
    return S.order(s, a.id, p.productId, p.quantity, sku).map(row => ({ ...row, coupon: { ...row.coupon, code: '' } }));
  }),
  revealCoupon: user((s, a, p) => S.revealCoupon(s, a.id, p.id)),
  setCouponUsed: user((s, a, p) => S.setCouponUsed(s, a.id, p.id, !!p.used)),
  cancelCoupon: { role: ['user', 'admin'], run: (s, a, p) => S.cancelCoupon(s, a.id, p.id, p.reason) },
  attend: user((s, a) => S.attend(s, a.id)),
  gift: user((s, a, p, o) => { verified(a, o, '선물'); return S.gift(s, a.id, p.email, p.amount, p.message); }),
  // 이메일 인증: 링크(토큰)는 서버가 메일로 보낸다 (데모는 화면에 표시)
  requestEmailVerify: user((s, a, p, o) => { const r = S.requestEmailVerify(s, a.id); return o.demo ? { token: r.token } : { sent: true, token: r.token }; }),
  verifyEmail: open((s, _, p) => S.verifyEmail(s, p.token)),
  openTicket: user((s, a, p) => S.openTicket(s, a.id, p)),
  seenTickets: user((s, a) => { for (const t of s.tickets) if (t.userId === a.id && t.status === 'answered') t.seen = true; }),
  deleteAccount: user((s, a, p) => S.deleteAccount(s, a.id, p)),

  // 모든 로그인 계정
  updateProfile: anyone((s, a, p) => S.updateProfile(s, a.id, p)),
  changePassword: anyone((s, a, p) => S.changePassword(s, a.id, p.before, p.after)),
  setPhoto: anyone((s, a, p) => S.setPhoto(s, a.id, p.photo)),
  readAll: anyone((s, a) => S.readAll(s, a)),
  cancel: anyone((s, a, p) => S.update(s, a.id, p.id, 'canceled')),
  setupTotp: { role: ['partner', 'admin'], run: (s, a) => S.setupTotp(s, a.id) },
  enableTotp: { role: ['partner', 'admin'], run: (s, a, p) => S.enableTotp(s, a.id, p.code) },
  disableTotp: { role: ['partner', 'admin'], run: (s, a, p) => S.disableTotp(s, a.id, p.code) },

  // 심사 (웹하드 관리자·최고 관리자)
  review: reviewer((s, a, p) => S.update(s, a.id, p.id, p.status, p.reason)),
  bulkReview: reviewer((s, a, p) => S.bulkUpdate(s, a.id, Array.isArray(p.ids) ? p.ids.slice(0, 200).map(String) : [], p.status, p.reason)),
  reverseExchange: reviewer((s, a, p) => S.reverseExchange(s, a.id, p.id, p.reason)),

  // 웹하드 관리자
  regenerateKey: partner((s, a) => S.regenerateKey(s, a.id)),
  setWebhook: partner((s, a, p) => S.setWebhook(s, a.id, p.url)),
  testWebhook: partner((s, a) => S.queueWebhook(s, a.partnerId, 'ping', { message: '스마일 포인트 웹훅 연결 테스트' })),
  confirmSettlement: partner((s, a, p) => S.confirmSettlement(s, a.partnerId, p.date, p, a.id)),
  // 화면에서 직접 전환을 등록할 때 (보통은 API POST /api/v1/transfers 로 들어온다)
  partnerTransfer: partner((s, a, p) => {
    // 호출 방식 웹하드는 회원이 스마일 포인트에서 신청할 때만 전환이 만들어진다 (웹하드 차감과 짝이 맞아야 한다).
    if (s.partners.find(item => item.id === a.partnerId)?.flow === 'call') throw new S.AppError('이 연동 방식에서는 전환을 직접 등록할 수 없습니다. 회원이 스마일 포인트에서 전환을 신청합니다.');
    return S.transferIn(s, a.partnerId, { transferId: p.transferId, member: p.member, source: p.source, points: p.points, memo: p.memo });
  }),
  cancelTransfer: reviewer((s, a, p) => S.cancelTransfer(s, a.id, p.transferId, p.reason, p.partnerId)),
  // 포인트 확정 요청 승인·거절 (웹하드 관리자, 또는 웹하드 연동 장애 시 최고 관리자)
  approveConfirm: reviewer((s, a, p) => S.approveConfirm(s, a.id, p.id)),
  approveConfirms: reviewer((s, a, p) => S.approveConfirms(s, a.id, p.ids)),
  resendConfirm: reviewer((s, a, p) => S.resendConfirm(s, a.id, p.id)),
  // 웹하드 정산서: 최고 관리자 발행·입금 확인·취소, 웹하드 관리자 확인·이의 제기
  issueStatement: admin((s, a, p) => S.issueStatement(s, a.id, p.partnerId, p.from)),
  markStatementPaid: admin((s, a, p) => S.markStatementPaid(s, a.id, p.id, { amount: p.amount, memo: p.memo })),
  cancelStatement: admin((s, a, p) => S.cancelStatement(s, a.id, p.id, p.reason)),
  ackStatement: partner((s, a, p) => S.ackStatement(s, a.id, p.id)),
  disputeStatement: partner((s, a, p) => S.disputeStatement(s, a.id, p.id, p.message)),
  // 회원 관리 메모
  addMemo: admin((s, a, p) => S.addMemo(s, a.id, p.userId, p.text)),
  deleteMemo: admin((s, a, p) => S.deleteMemo(s, a.id, p.id)),
  rejectConfirm: reviewer((s, a, p) => S.rejectConfirm(s, a.id, p.id, p.reason)),

  // 최고 관리자
  retryPayout: admin((s, a, p, o) => S.retryPayout(s, a.id, p.id, o.payoutCheck ?? null)),
  refundPayout: admin((s, a, p) => S.refundPayout(s, a.id, p.id, p.reason)),
  completePayout: admin((s, a, p) => S.completePayoutManually(s, a.id, p.id)),
  resolvePayout: admin((s, a, p) => S.resolvePayout(s, a.id, p.id, p.outcome, p.note)),
  // 공급사 결과가 오지 않는 쿠폰 주문을 운영팀이 확인한 결과로 마감 (발행 번호 전달 또는 환불)
  resolveCoupon: admin((s, a, p) => S.resolveCoupon(s, a.id, String(p.id ?? ''), p)),
  // 원장 점검 (잔액·확정·출금·정산서 등이 서로 맞는지) — 결과는 외부 연동 화면에 표시
  ledgerCheck: admin((s, a) => S.runLedgerCheck(s, a.id)),
  // 외부 백업 바로 올리기 (업로드는 서버가 하고 결과만 기록)
  backupNow: admin((s, a, _, o) => S.recordBackupRun(s, a.id, o.backupRun ?? null)),
  // PG로 결제한 충전은 서버가 PG 취소까지 확인한 뒤 회원에게 알린다 (quiet).
  cancelCharge: admin((s, a, p, o) => S.cancelCharge(s, a.id, p.id, p.reason, { quiet: !!(o.pgCancel && s.transactions.find(r => r.id === p.id)?.pg?.paymentKey) })),
  adjust: admin((s, a, p) => S.adjust(s, a.id, p.userId, p.amount, p.reason)),
  setMemberStatus: admin((s, a, p) => S.setMemberStatus(s, a.id, p.userId, p.status)),
  // 회원별 개별 수수료율 (비우면 전체 설정을 따른다)
  setMemberFees: admin((s, a, p) => S.setMemberFees(s, a.id, p.userId, { withdraw: p.withdraw, gift: p.gift })),
  // 호출 방식 웹하드: 응답을 받지 못한 전환 신청을 웹하드에 확인한 결과로 마감
  resolveCallAttempt: admin((s, a, p) => S.resolveCallAttempt(s, a.id, String(p.id ?? ''), p.outcome, p.note)),
  approveBank: admin((s, a, p) => S.approveBank(s, a.id, p.userId)),
  payoutAccount: admin((s, a, p) => S.payoutAccount(s, a.id, p.id)),
  updatePartner: admin((s, a, p) => S.updatePartner(s, a.id, p.partnerId, p)),
  // 웹하드 담당자가 대시보드를 쓰지 않는 업체에 운영팀이 API 키를 전달할 때: 새 키를 발급하고 이 응답에서 한 번만 보여 준다.
  issuePartnerKey: admin((s, a, p) => S.issuePartnerKey(s, a.id, p.partnerId)),
  createPartner: admin((s, a, p) => S.createPartner(s, a.id, p)),
  updateProduct: admin((s, a, p) => S.updateProduct(s, a.id, p.productId, p)),
  createProduct: admin((s, a, p) => S.createProduct(s, a.id, p)),
  updateSettings: admin((s, a, p) => S.updateSettings(s, a.id, p)),
  setAppearance: admin((s, a, p) => S.setAppearance(s, a.id, p)),
  addAnnouncement: admin((s, a, p) => S.addAnnouncement(s, a.id, p)),
  toggleAnnouncement: admin((s, a, p) => S.toggleAnnouncement(s, a.id, p.id)),
  replyTicket: admin((s, a, p) => S.replyTicket(s, a.id, p.id, p.reply)),
  createStaff: admin((s, a, p) => S.createStaff(s, a.id, p)),
  createEvent: admin((s, a, p) => S.createEvent(s, a.id, p)),
  setEventActive: admin((s, a, p) => S.setEventActive(s, a.id, p.id, p.active)),
  setStaffStatus: admin((s, a, p) => S.setStaffStatus(s, a.id, p.id, p.status)),
  resetPassword: admin((s, a, p) => S.resetPassword(s, a.id, p.id)),
  resetDemo: { ...admin((s, a) => {
    const session = s.session;
    const fresh = S.freshState();
    for (const key of Object.keys(s)) delete s[key];
    Object.assign(s, fresh, { session });
    S.log(s, a.id, '데모 데이터 초기화', '전체', '');
  }), demo: true },
};

/**
 * @param {object} state 전체 데이터 (변경됨)
 * @param {string|null} actorId 로그인한 계정 id (서버에서는 세션으로만 결정)
 * @param {string} op ops의 키
 * @param {object} payload 요청 값
 * @param {{demo?: boolean, takeSocial?: Function}} options demo가 false면 테스트 로그인·초기화를 막고 인증번호를 숨긴다
 */
const maintenanceBlocked = new Set(['callLink', 'callBalance', 'callExchange', 'cancelMyTransfer', 'exchange', 'requestConfirm', 'requestConfirmAll', 'simulateTransfer', 'charge', 'linkPartner', 'confirmLink', 'unlinkPartner', 'withdraw', 'setBank', 'confirmBank', 'order', 'cancelCoupon', 'attend', 'gift', 'cancel']);

// 운영 모드에서 2단계 인증을 켜지 않은 운영진이 할 수 있는 일 (인증 설정과 계정 기본 관리만)
const totpExempt = new Set(['logout', 'logoutOthers', 'setupTotp', 'enableTotp', 'changePassword', 'updateProfile', 'setPhoto', 'readAll']);

// 요청 값 정리: 객체 안의 toString·valueOf·__proto__·constructor 같은 이름은 지운다.
// 글자·숫자가 올 자리에 { "toString": 1 } 같은 객체를 보내면 String()·Number()가 '서버 오류'(500)로 끝나므로,
// 그런 값은 보통 객체로 바꿔 각 기능의 형식 검사에서 걸러지게 한다. 너무 깊은 값도 잘라 낸다.
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'toJSON', 'toLocaleString']);
export function sanitizeInput(value, depth = 0) {
  if (!value || typeof value !== 'object') return value;
  if (depth > 6) return null;
  if (Array.isArray(value)) return value.slice(0, 1000).map(item => sanitizeInput(item, depth + 1));
  const out = {};
  for (const key of Object.keys(value)) if (!unsafeKeys.has(key)) out[key] = sanitizeInput(value[key], depth + 1);
  return out;
}
export function dispatch(state, actorId, op, payload = {}, options = {}) {
  const demo = options.demo ?? true;
  const spec = Object.hasOwn(ops, op) ? ops[op] : null;
  if (!spec) throw new S.AppError('알 수 없는 요청입니다.', 404);
  if (spec.demo && !demo) throw new S.AppError('운영 환경에서는 사용할 수 없는 기능입니다.', 403);
  const actor = actorId ? S.account(state, actorId) : null;
  if (!spec.public) {
    if (!actor) throw new S.AppError('로그인이 필요합니다.', 401);
    if (actor.status !== 'active') throw new S.AppError('이용이 정지된 계정입니다.', 403);
    if (spec.role && ![].concat(spec.role).includes(actor.role)) throw new S.AppError('이 기능을 사용할 권한이 없습니다.', 403);
    if (!demo && (actor.role === 'admin' || actor.role === 'partner') && !actor.totp?.enabled && state.settings?.requireStaffTotp !== false && !totpExempt.has(op)) {
      throw new S.AppError('보안을 위해 내 프로필에서 2단계 인증(인증 앱)을 먼저 켜 주세요. 운영 모드에서는 운영진 계정의 2단계 인증이 필수입니다.', 403, { need: 'totp' });
    }
    // 점검 중에는 사용자의 거래성 기능을 막는다 (조회·프로필·로그아웃은 허용).
    if (state.settings?.maintenance && actor.role === 'user' && maintenanceBlocked.has(op)) throw new S.AppError('서비스 점검 중이라 잠시 이용할 수 없습니다. 점검이 끝난 뒤 다시 시도해 주세요.', 503);
  }
  if (state.settings?.maintenance && op === 'signup') throw new S.AppError('서비스 점검 중에는 회원가입을 할 수 없습니다.', 503);
  const result = spec.run(state, actor, payload && typeof payload === 'object' && !Array.isArray(payload) ? sanitizeInput(payload) : {}, { ...options, demo });
  // 로그인에 성공하면 로그인 기록을 남긴다 (서버는 접속 IP·브라우저 정보를, 서버 없는 데모는 브라우저 정보만 넘긴다).
  if (spec.auth && state.session?.accountId) S.noteLogin(state, state.session.accountId, options.client ?? {});
  return result;
}

// 응답에 비밀번호 해시 등이 섞이지 않도록 정리한다.
// role이 'user'면 거래 원장에서 운영 내부 정보(쿠폰 공급가·처리 운영진·지급대행 거래번호 등)도 뺀다 (화면 데이터와 같은 기준).
export function clean(result, role) {
  if (Array.isArray(result)) return result.map(item => clean(item, role));
  if (result && typeof result === 'object' && 'role' in result && 'email' in result) return S.privateAccount(result);
  if (result && typeof result === 'object') {
    const { password, apiKey, webhookSecret, totp, bankRequest, ...rest } = result;
    if (rest.row && typeof rest.row === 'object') rest.row = clean(rest.row, role);
    if (role === 'user' && Array.isArray(rest.transfers) && Array.isArray(rest.rows)) return S.memberConfirm(rest); // 포인트 확정 요청
    return role === 'user' ? S.memberRow(rest) : rest;
  }
  return result ?? null;
}
