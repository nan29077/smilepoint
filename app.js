import { clean, dispatch } from './actions.js';
import { bonusWhen, config, escape, format, icon, providers, socialMark } from './catalog.js';
import * as S from './state.js';
import { issuedKey, memberDetail, partnerForm, probeResult, productForm } from './views/admin.js?v=r2701010039';
import { statementDetail } from './views/settle.js?v=r2701010039';
import { dashboard, pages, pageTitle } from './views/dashboard.js?v=r2701010039';
import { legalBody } from './views/legal.js?v=r2701010039';
import { appearance, findTheme, themes } from './views/themes.js?v=r2701010039';
import { branded, classicHero, galleryPage, paintTheme, selected, showDesignPreview, themedHome } from './views/design.js?v=r2701010039';
import { businessInfo, legalPage, login, notFoundPage, resetPage, signup, slides, socialAvailable, socialTermsPage, termsFields } from './views/site.js?v=r2701010039';
import { barcode, details, filteredProducts, money, productVisual, showDate } from './views/ui.js?v=r2701010039';
import { notificationList, shopLocked } from './views/user.js?v=r2701010039';

const app = document.querySelector('#app');
const modal = document.querySelector('#modal');
const toast = document.querySelector('#toast');
toast?.addEventListener('click', () => { toast.hidden = true; }); // 알림 띠는 눌러서 바로 닫을 수 있다
const landingIds = new Set(['partners', 'withdraw', 'shop', 'guide', 'support']);
// 서버 없이 브라우저만으로 도는 공개 데모를 허용할 주소 (index.html의 meta smilepoint-static-demo, 쉼표로 여러 개).
// 정적 호스팅 주소를 바꾸면 그 meta 값만 고치면 된다. 그 밖의 주소에서는 서버가 없으면 '서버에 연결할 수 없습니다'를 보여 준다.
const staticDemoUrls = (document.querySelector('meta[name="smilepoint-static-demo"]')?.content || 'https://nan29077.github.io/smilepoint/').split(',').map(item => item.trim()).filter(Boolean);
const staticPreview = staticDemoUrls.some(url => { try { const u = new URL(url); return location.origin === u.origin && location.pathname.startsWith(u.pathname); } catch { return false; } });
let state;
let server = { mode: 'demo', demo: true, oauth: {} };
let pollTimer;
let dirty = false;
let slideIndex = 0;
let slideTimer;
let route;
let toastTimer;
let ui = {};
let nextUi = null; // 다른 메뉴로 옮겨 가면서 넘겨줄 검색·필터 (예: 회원 상세 → 전체 거래에서 그 회원만 보기)
let nextAfterLogin = '';

const me = () => S.current(state);
const live = () => server.mode === 'server';

// ───────── 데이터 계층: 서버가 있으면 API, 없으면(GitHub Pages 등) 브라우저 저장소 ─────────
async function api(path, body) {
  let response;
  // 연결이 끊겼을 때 브라우저의 영문 오류(Failed to fetch) 대신 안내 문구를 보여 준다.
  try { response = await fetch(path, body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1' }, body: JSON.stringify(body) }); }
  catch { throw Object.assign(new Error('서버에 연결하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.'), { status: 0 }); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || data.message || '요청을 처리하지 못했습니다.'), { status: response.status, need: data.need });
  return data;
}
const publicOps = new Set(['login', 'loginAs', 'socialDemo', 'socialComplete', 'signup', 'requestReset', 'resetWithToken', 'verifyEmail', 'logout']);
// 이메일 인증 링크(#verify/토큰) 처리: 한 번만 확인하고 내 지갑(또는 로그인)으로 이동한다.
let verifyToken = '';
async function runVerify(token) {
  if (verifyToken === token) return;
  verifyToken = token;
  let message = '이메일 인증이 완료되었습니다. 이제 출금과 선물을 이용할 수 있어요.', tone = '';
  try { await act('verifyEmail', { token }); } catch (error) { message = error.message; tone = 'error'; }
  const me = S.current(state);
  location.hash = me ? `app/${me.role}/overview` : 'login';
  notify(message, tone);
}
// 사용했거나 만료된 재설정 링크면 입력 폼 대신 다시 요청하라는 안내를 보여 준다.
async function checkReset(token) {
  try {
    const r = await act('checkResetToken', { token });
    if (r?.valid !== false || route?.view !== 'reset') return;
    const form = document.querySelector('[data-form=reset]');
    if (form) form.outerHTML = `<div class="notice-bar warn">${icon('alert', 18)}<span>이미 사용했거나 만료된 링크입니다. 비밀번호 찾기를 다시 진행해 주세요.</span></div><button class="btn primary block" type="button" data-action="find-password">비밀번호 찾기 다시 하기</button>`;
  } catch {}
}
async function act(op, payload = {}) {
  if (live()) {
    let data;
    try { data = await api('./api/action', { op, payload }); }
    catch (error) {
      // 다른 기기에서 비밀번호를 바꾸는 등으로 로그인이 끊긴 경우: 최신 상태를 받아 로그인 화면으로 보낸다.
      if (error.status === 401 && !publicOps.has(op)) {
        try { state = withServer((await api('./api/state')).state); } catch {}
        if (modal.open) modal.close();
        if (!me()) { nextAfterLogin = location.hash.slice(1); location.replace('#login'); render(); throw new Error('로그인이 만료되었습니다. 다시 로그인해 주세요.'); }
      }
      throw error;
    }
    state = withServer(data.state);
    return data.result;
  }
  const next = S.load();
  const result = dispatch(next, next.session?.accountId ?? null, op, payload, { demo: true, client: { ua: navigator.userAgent } });
  S.save(next);
  state = withServer(next);
  scheduleMockPayouts();
  return clean(result) ?? result;
}
// 데모 모드(서버 없음): 승인된 출금은 모의 지급대행이, '자동 승인' 웹하드의 포인트 확정은 모의 웹하드가 3초 뒤 처리한다.
let mockTimer;
function scheduleMockPayouts() {
  if (live() || mockTimer || (!S.payoutQueue(state).length && !S.mockConfirmQueue(state).length)) return;
  mockTimer = setTimeout(() => {
    mockTimer = null;
    const next = S.load();
    const done = S.runMockPayouts(next) + S.runMockConfirms(next);
    if (!done) return;
    S.save(next);
    state = withServer(next);
    if (!busy()) render(true);
  }, 3000);
}
// 최고 관리자 화면 데이터에는 운영 정보(지급대행사·웹훅 발송 등)가 serverInfo로 함께 온다.
const withServer = value => {
  if (value?.serverInfo) { server = { ...server, ...value.serverInfo }; delete value.serverInfo; }
  return Object.assign(value, { server });
};
async function boot() {
  if (staticPreview) {
    state = withServer(S.load());
    scheduleMockPayouts();
  } else {
    try {
      const health = await api('./api/health');
      if (health.mode !== 'server') throw new Error('서버 연결 실패');
      const data = await api('./api/state');
      if (!data.state?.accounts) throw new Error('상태 조회 실패');
      server = health;
      state = withServer(data.state);
    } catch {
      app.innerHTML = '<main class="container"><h1>서버에 연결할 수 없습니다</h1><p>잠시 후 다시 연결해 주세요.</p><button class="btn primary" id="retry-connection">다시 연결</button></main>';
      document.querySelector('#retry-connection').onclick = () => location.reload();
      return;
    }
  }
  render();
  clearInterval(pollTimer);
  if (live()) pollTimer = setInterval(poll, 15000);
}
// 서버 모드: 다른 관리자·회원의 처리 결과를 주기적으로 반영한다.
// 작성 중인 입력·선택이 있으면 화면을 다시 그리지 않는다 (입력값 보존).
function busy() {
  return dirty || modal.open || document.body.classList.contains('menu-open') || !!document.querySelector('[data-select]:checked, .create-box[open]')
    || document.activeElement?.matches('input, textarea, select');
}
async function poll() {
  if (document.hidden || !['dashboard','landing'].includes(route?.view) || busy()) return;
  try {
    const data = await api('./api/state');
    const before = JSON.stringify({ ...state, server: 0 });
    const next = withServer(data.state);
    if (route.view === 'landing' && JSON.stringify(state.settings.appearance) === JSON.stringify(next.settings.appearance) && state.session?.accountId === next.session?.accountId) return;
    if (JSON.stringify({ ...next, server: 0 }) !== before) { state = next; render(true); }
  } catch {}
}

// ───────── 라우팅 ─────────
function getRoute() {
  const [section, role, page] = location.hash.slice(1).split('/');
  if (section === 'app' && ['user', 'partner', 'admin'].includes(role)) {
    return { view: 'dashboard', role, page: pages(role).some(([id]) => id === page) ? page : 'overview', extra: location.hash.slice(1).split('/')[3] ?? '' };
  }
  if (section === 'login') return { view: 'login', notice: role ?? '' };
  if (section === 'social' && /^[\w-]{20,}$/.test(role ?? '')) return { view: 'social', token: role };
  if (section === 'signup') return { view: 'signup' };
  if (section === 'terms' || section === 'privacy') return { view: 'legal', page: section };
  if (section === 'reset' && /^[\w-]{16,}$/.test(role ?? '')) return { view: 'reset', token: role };
  if (section === 'verify' && /^[\w-]{16,}$/.test(role ?? '')) return { view: 'verify', token: role };
  if (section === 'themes') return { view:'gallery' };
  if (section === 'faq') return { view: 'landing', anchor: 'support' }; // 자주 묻는 질문은 고객센터 구역에 있다
  if (!section || section === 'home' || section === 'main' || landingIds.has(section)) return { view: 'landing', anchor: landingIds.has(section) ? section : '' };
  return { view: 'notfound' };
}

function activeAppearance() {
  const choice = appearance(state.settings.appearance);
  // 링크로 보는 디자인은 이 탭의 화면에만 쓰고, 실제 운영 설정과 분리한다.
  const preview = findTheme(new URLSearchParams(location.search).get('theme'));
  if (preview) choice.theme = preview.id;
  return choice;
}

function render(keepScroll = false) {
  const previous = route;
  route = getRoute();
  const viewer = me();
  if (route.view === 'dashboard') {
    if (!viewer) {
      nextAfterLogin = location.hash.slice(1);
      location.replace('#login');
      notify('로그인이 필요한 메뉴입니다. 로그인해 주세요.');
      return;
    }
    if (viewer.role !== route.role) { location.replace(`#app/${viewer.role}/overview`); return; }
  }
  if ((route.view === 'login' || route.view === 'signup') && viewer) { location.replace(`#app/${viewer.role}/overview`); return; }
  if (previous && (previous.view !== route.view || previous.page !== route.page)) { ui = nextUi ?? {}; nextUi = null; }
  if (route.view === 'dashboard' && route.role === 'user' && route.page === 'support' && state.tickets.some(t => t.userId === viewer.id && t.status === 'answered' && !t.seen)) {
    act('seenTickets').then(() => render(true)).catch(() => {});
  }
  const active = document.activeElement;
  const focusKey = active?.dataset?.ui;
  const caret = focusKey ? active.selectionStart : null;

  const choice = activeAppearance();
  const theme = findTheme(choice.theme);
  paintTheme(theme, route.anchor);
  const display = html => { app.innerHTML = branded(html,theme); };
  document.title = route.view === 'gallery' ? '홈페이지 미리보기 | 스마일 포인트' : route.view === 'dashboard' ? `${pageTitle(route.role, route.page)} | ${config.name}`
    : route.view === 'login' ? `로그인 | ${config.name}` : route.view === 'signup' || route.view === 'social' ? `회원가입 | ${config.name}` : route.view === 'legal' ? `${route.page === 'privacy' ? '개인정보처리방침' : '이용약관'} | ${config.name}` : route.view === 'reset' ? `비밀번호 재설정 | ${config.name}` : route.view === 'notfound' ? `페이지를 찾을 수 없어요 | ${config.name}` : `${config.name} - 흩어진 포인트를 한곳에`;
  if (route.view === 'dashboard') {
    display(dashboard(state, viewer, route.page, ui));
    // PG 결제창에서 돌아온 결과 안내 (#app/user/charge/pg-ok 등) — 안내 후 주소에서 결과 표시를 지운다
    if (route.page === 'charge' && pgMessages[route.extra]) { notify(...pgMessages[route.extra]); history.replaceState(null, '', '#app/user/charge'); }
  }
  else if (route.view === 'gallery') display(galleryPage(state));
  else if (route.view === 'login') display(login(state, route.notice));
  else if (route.view === 'social') display(socialTermsPage(state, route.token));
  else if (route.view === 'signup') display(signup(state));
  else if (route.view === 'legal') display(legalPage(state, route.page));
  else if (route.view === 'notfound') display(notFoundPage(state));
  else if (route.view === 'reset') { display(resetPage(state, route.token)); checkReset(route.token); }
  else if (route.view === 'verify') { app.innerHTML = `<main id="main" class="auth-page"><section class="container"><h1 class="sr-only">이메일 인증</h1><p class="muted" style="text-align:center;padding:80px 0">이메일 인증을 확인하고 있어요…</p></section></main>`; runVerify(route.token); }
  else display(themedHome(state,choice,slideIndex,route.anchor));
  if (route.view === 'landing' && theme.kind === 'classic') startSlides();
  else clearInterval(slideTimer);
  stackTables(app);

  if (focusKey) {
    const input = app.querySelector(`[data-ui="${focusKey}"]`);
    input?.focus();
    if (caret !== null && input?.setSelectionRange) try { input.setSelectionRange(caret, caret); } catch {}
  }
  if (keepScroll) return;
  if (theme.kind === 'building' && route.anchor) {
    window.scrollTo(0,0);
    const activeFloor = app.querySelector('.floor-tabs [aria-current]');
    if (activeFloor) activeFloor.parentElement.scrollLeft = activeFloor.offsetLeft - activeFloor.parentElement.clientWidth / 2;
  } else if (route.anchor) requestAnimationFrame(() => document.getElementById(route.anchor)?.scrollIntoView());
  else window.scrollTo(0, 0);
}

function notify(message, tone = '') {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.className = 'toast ' + tone;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

// 모바일(760px 이하)에서 표를 카드형 목록으로 보여 주기 위해 각 칸에 머리글 이름을 붙인다 (CSS가 data-label을 표시).
function stackTables(root) {
  for (const table of root.querySelectorAll('.table-scroll table:not(.card-table)')) {
    const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
    if (!heads.length) continue;
    const main = heads.findIndex(text => text);
    for (const tr of table.querySelectorAll('tbody tr')) {
      [...tr.children].forEach((cell, i) => {
        if (cell.colSpan > 1) { cell.dataset.wide = ''; return; }
        cell.dataset.label = heads[i] ?? '';
        if (i === main) cell.dataset.main = '';
      });
    }
    table.classList.add('card-table');
  }
}
function dialog(title, body, css = '') {
  modal.className = css;
  modal.innerHTML = `<div class="dialog-inner"><div class="panel-head"><h2 id="dialog-title">${title}</h2><button type="button" class="icon-btn" data-action="close" aria-label="닫기">${icon('close', 21)}</button></div>${body}</div>`;
  modal.setAttribute('aria-labelledby', 'dialog-title');
  stackTables(modal);
  if (!modal.open) modal.showModal();
  // 첫 입력 칸에 커서를 둔다. 다만 터치 기기에서는 입력 칸이 대화상자 위쪽에 있는 입력용 창일 때만 —
  // 거래 상세처럼 내용 아래쪽에 입력 칸이 있는 창을 열 때 키보드가 올라와 내용을 가리지 않게 한다.
  const field = modal.querySelector('input:not([type=hidden]):not([disabled]), textarea');
  if (field) {
    const touch = globalThis.matchMedia?.('(pointer: coarse)').matches;
    const nearTop = field.getBoundingClientRect().top - modal.getBoundingClientRect().top < 280;
    if (!touch || nearTop) field.focus({ preventScroll: !nearTop });
  }
}

// PG 결제창 (토스페이먼츠 v1). 결제가 끝나면 PG가 서버의 /pay/toss/success 또는 /fail 로 돌려보낸다.
const loadScript = src => new Promise((resolve, reject) => {
  if (document.querySelector(`script[src="${src}"]`)) return resolve();
  const tag = Object.assign(document.createElement('script'), { src, async: true });
  tag.onload = resolve; tag.onerror = () => { tag.remove(); reject(new Error('load')); };
  document.head.append(tag);
});
async function openPgCheckout(checkout) {
  try { await loadScript(checkout.script); }
  catch { notify('결제창을 불러오지 못했습니다. 네트워크를 확인한 뒤 다시 시도해 주세요.', 'error'); render(true); return; }
  try {
    const { method, clientKey, script, provider, ...options } = checkout;
    await window.TossPayments(clientKey).requestPayment(method, options);
  } catch (error) {
    // 결제창을 닫으면(USER_CANCEL) 대기 충전은 1시간 뒤 자동으로 닫힌다.
    notify(error?.code === 'USER_CANCEL' ? '결제를 취소했습니다.' : `결제를 시작하지 못했습니다. ${error?.message ?? ''}`, error?.code === 'USER_CANCEL' ? '' : 'error');
    render(true);
  }
}
const pgMessages = { 'pg-ok': ['결제가 완료되어 포인트를 충전했어요.', ''], 'pg-pending': ['결제 승인 결과를 확인하고 있어요. 1~2분 안에 충전 내역에 반영됩니다.', ''], 'pg-failed': ['결제가 승인되지 않았습니다. 다시 시도해 주세요.', 'error'], 'pg-canceled': ['결제를 취소했습니다.', ''] };

// 되돌릴 수 없는 작업 전에 묻는 확인 창 (열려 있는 대화상자 위에 겹쳐 뜬다). 확인하면 true.
function askConfirm(message, ok = '확인', tone = 'primary') {
  return new Promise(resolve => {
    const box = document.createElement('dialog');
    box.className = 'narrow confirm-box';
    box.setAttribute('aria-labelledby', 'confirm-title');
    box.innerHTML = `<div class="dialog-inner"><h2 id="confirm-title" class="confirm-title">확인해 주세요</h2><p>${escape(message)}</p><div class="dialog-actions"><button type="button" class="btn outline" value="no">취소</button><button type="button" class="btn ${tone}" value="yes">${escape(ok)}</button></div></div>`;
    const done = answer => { box.close(); box.remove(); resolve(answer); };
    box.addEventListener('click', event => { const b = event.target.closest('button[value]'); if (b) done(b.value === 'yes'); });
    box.addEventListener('cancel', event => { event.preventDefault(); done(false); });
    document.body.append(box);
    box.showModal();
    box.querySelector('button[value=no]').focus();
  });
}

function refresh(message, tone) {
  if (modal.open) modal.close();
  dirty = false;
  render(true);
  if (message) notify(message, tone);
}
const go = hash => { if (modal.open) modal.close(); location.hash = hash; };

function startSlides() {
  clearInterval(slideTimer);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  slideTimer = setInterval(() => { if (!document.hidden && !document.querySelector('#hero:hover')) slide(slideIndex + 1); }, 7000);
}
function slide(next, control) {
  slideIndex = (next + slides.length) % slides.length;
  const element = document.getElementById('hero');
  if (!element) return;
  element.innerHTML = classicHero(slideIndex,activeAppearance());
  if (control) element.querySelector(control === 'slide' ? '[data-action="slide"][aria-pressed="true"]' : `[data-action="${control}"]`)?.focus({ preventScroll: true });
}

function afterLogin(account, message) {
  const target = nextAfterLogin.startsWith(`app/${account.role}/`) ? nextAfterLogin : `app/${account.role}/overview`;
  nextAfterLogin = '';
  if (modal.open) modal.close();
  location.hash = target;
  notify(message);
}

// ───────── 다이얼로그 ─────────
function exchangeDialog(id) {
  const viewer = me();
  const item = state.partners.find(partner => partner.id === id);
  if (!item || viewer?.role !== 'user') return;
  const available = S.partnerAvailable(state, viewer.id, id);
  const name = escape(item.name);
  dialog(name + ' 포인트 교환', `<p class="muted">${escape(item.type)} · ${item.divisor} P당 1 스마일 P · 최소 ${format(item.min)} P · ${escape(item.approval)}</p>
    <form class="stack" data-form="exchange" data-id="${id}"><label for="exchange-amount">교환할 ${name} 포인트</label>
    <div class="amount-field"><input id="exchange-amount" data-divisor="${item.divisor}" name="amount" type="number" min="${item.min}" ${available === null ? '' : `max="${available}"`} step="${item.divisor}" required placeholder="${format(item.min)}"><span>P</span></div>
    <div class="chips"><button type="button" class="chip" data-action="fill" data-target="exchange-amount" data-value="${item.min}">최소</button>${available === null ? '' : `<button type="button" class="chip" data-action="fill" data-target="exchange-amount" data-value="${available - (available % item.divisor)}">전액</button>`}</div>
    <div class="form-summary"><div><span>교환 가능</span><strong>${available === null ? `${name} 승인 시 확인` : money(available)}</strong></div><div class="total"><span>받을 스마일 포인트</span><strong id="exchange-net">0 P</strong></div></div>
    <button class="btn primary block" type="submit" ${available !== null && available < item.min ? 'disabled' : ''}>교환 신청 ${icon('arrow', 17)}</button>
    <p class="muted small">신청 후 ${name} 승인 시 사용 가능 포인트로 적립됩니다. 승인 전에는 거래 내역에서 취소할 수 있어요.</p></form>`);
}
// 웹하드에서 넘어온 미확정 포인트 확정 (전액 또는 일부)
function confirmDialog(id) {
  const viewer = me();
  const item = state.partners.find(partner => partner.id === id);
  if (!item || viewer?.role !== 'user') return;
  const held = S.unconfirmedFor(state, viewer.id, id);
  dialog(escape(item.name) + ' 포인트 확정', `<p class="muted">확정하면 ${escape(item.name)}에 포인트 사용 승인을 요청합니다. 승인되면 바로 <b>사용 가능 포인트</b>가 되어 출금·쿠폰·상품권 구매에 쓸 수 있어요.</p>
    <form class="stack" data-form="confirm" data-id="${id}"><label for="confirm-amount">확정할 포인트</label>
    <div class="amount-field"><input id="confirm-amount" name="amount" type="number" inputmode="numeric" min="1" max="${held}" step="1" required value="${held}"><span>P</span></div>
    <div class="chips">${[0.5].map(r => Math.floor(held * r)).filter(v => v >= 1 && v < held).map(v => `<button type="button" class="chip" data-action="fill" data-target="confirm-amount" data-value="${v}">절반 ${format(v)}</button>`).join('')}<button type="button" class="chip" data-action="fill" data-target="confirm-amount" data-value="${held}">전액</button></div>
    <div class="form-summary"><div><span>미확정 포인트</span><strong>${money(held)}</strong></div><div class="total"><span>확정 후 남는 미확정</span><strong id="confirm-left" data-held="${held}">0 P</strong></div></div>
    <button class="btn primary block" type="submit">포인트 확정 ${icon('check', 17)}</button>
    <p class="muted small">확정 요청 후에는 취소할 수 없습니다. ${escape(item.name)}에서 승인을 거절하면 포인트는 다시 미확정으로 돌아옵니다.</p></form>`, 'narrow');
}
// 데모: 웹하드 사이트에서 전환을 신청하는 과정을 흉내 낸다
function simulateDialog(id) {
  const viewer = me();
  const item = state.partners.find(partner => partner.id === id);
  if (!item || viewer?.role !== 'user') return;
  const available = S.partnerAvailable(state, viewer.id, id);
  dialog(escape(item.name) + ' 전환 신청 (데모)', `<div class="notice-bar">${icon('alert', 18)}<span><b>데모</b> 실제로는 ${escape(item.name)} 사이트에서 신청하며, ${escape(item.name)}이(가) API로 포인트를 보내 줍니다.</span></div>
    <form class="stack" data-form="simulate" data-id="${id}"><label for="simulate-amount">전환할 ${escape(item.name)} 포인트</label>
    <div class="amount-field"><input id="simulate-amount" data-divisor="${item.divisor}" name="amount" type="number" min="${item.min}" ${available === null ? '' : `max="${available}"`} step="${item.divisor}" required placeholder="${format(item.min)}"><span>P</span></div>
    <div class="chips"><button type="button" class="chip" data-action="fill" data-target="simulate-amount" data-value="10000">10,000</button>${available === null ? '' : `<button type="button" class="chip" data-action="fill" data-target="simulate-amount" data-value="${available - (available % item.divisor)}">전액</button>`}</div>
    <div class="form-summary"><div><span>웹하드 보유</span><strong>${available === null ? '—' : money(available)}</strong></div><div><span>전환 수수료</span><strong>${S.feePercent(item)}%</strong></div><div class="total"><span>넘어올 스마일 포인트</span><strong id="simulate-net">0 P</strong></div></div>
    <button class="btn primary block" type="submit">전환 신청 ${icon('arrow', 17)}</button>
    <p class="muted small">넘어온 포인트는 <b>미확정</b>으로 쌓이고, [포인트 확정]을 눌러야 사용할 수 있어요.</p></form>`, 'narrow');
}
function linkDialog(id) {
  const item = state.partners.find(partner => partner.id === id);
  if (!item) return;
  const name = escape(item.name);
  dialog(name + ' 계정 연결', `<p class="muted">${name}에서 사용하는 아이디를 입력하세요. ${name}로 6자리 인증번호가 전송되며, 번호를 입력해야 연결이 완료됩니다.</p>
    <form class="stack" data-form="link" data-id="${id}"><label for="link-id">${name} 아이디</label><input id="link-id" name="loginId" required minlength="4" maxlength="20" placeholder="영문·숫자 4~20자" autocomplete="off">
    <label class="check"><input type="checkbox" name="agree" required> 포인트 잔액 조회 및 교환을 위한 정보 제공에 동의합니다.</label>
    <button class="btn primary block" type="submit">인증번호 받기 ${icon('send', 17)}</button></form>`);
}
// 호출 방식 웹하드(포인트리 호환 규격 등): 아이디·비밀번호로 연결한다. 비밀번호는 저장하지 않고 확인에만 쓴다.
function callLinkDialog(id) {
  const item = state.partners.find(partner => partner.id === id);
  if (!item) return;
  const name = escape(item.name);
  dialog(name + ' 계정 연결', `<p class="muted">${name}에서 사용하는 아이디와 비밀번호를 입력하세요. ${name}에서 바로 확인한 뒤 연결됩니다.</p>
    <form class="stack" data-form="call-link" data-id="${id}"><label for="call-id">${name} 아이디</label><input id="call-id" name="loginId" required minlength="2" maxlength="30" autocomplete="off" autocapitalize="off" spellcheck="false">
    <label for="call-pw">${name} 비밀번호</label><input id="call-pw" name="password" type="password" required maxlength="100" autocomplete="off">
    <p class="muted small">${icon('lock', 14)} 비밀번호는 <b>저장하지 않습니다.</b> 암호화해 ${name}에 전달하고 확인이 끝나면 바로 버립니다. 그래서 전환을 신청할 때마다 다시 입력해야 합니다.</p>
    <label class="check"><input type="checkbox" name="agree" required> 포인트 잔액 조회 및 전환을 위해 ${name}에 정보를 전달하는 데 동의합니다.</label>
    <button class="btn primary block" type="submit">확인하고 연결 ${icon('check', 17)}</button></form>`);
}
function callExchangeDialog(id) {
  const viewer = me();
  const item = state.partners.find(partner => partner.id === id);
  if (!item || viewer?.role !== 'user') return;
  const available = S.partnerAvailable(state, viewer.id, id);
  const name = escape(item.name);
  const fee = S.feePercent(item);
  dialog(name + ' 포인트 전환 신청', `<p class="muted">${escape(viewer.links?.[id]?.loginId ?? '')} · 신청하면 ${name} 포인트가 바로 차감되고, 수수료 ${fee}%를 뺀 포인트가 <b>미확정 포인트</b>로 넘어옵니다.</p>
    <form class="stack" data-form="call-exchange" data-id="${id}"><label for="call-amount">전환할 ${name} 포인트</label>
    <div class="amount-field"><input id="call-amount" data-fee="${fee}" name="amount" type="number" inputmode="numeric" min="${item.min}" max="10000000" step="1" required placeholder="${format(item.min)} 이상"><span>P</span></div>
    <div class="chips">${[10000, 30000, 50000].filter(v => v >= item.min).map(v => `<button type="button" class="chip" data-action="fill" data-target="call-amount" data-value="${v}">${format(v)}</button>`).join('')}${available ? `<button type="button" class="chip" data-action="fill" data-target="call-amount" data-value="${available}">전액</button>` : ''}</div>
    <label for="call-pw">${name} 비밀번호</label><input id="call-pw" name="password" type="password" required maxlength="100" autocomplete="off">
    <div class="form-summary"><div><span>${name} 보유 포인트</span><strong id="call-balance">${available === null ? '조회 전' : money(available)}</strong></div><div><span>전환 수수료</span><strong>${fee}%</strong></div><div class="total"><span>넘어올 스마일 포인트</span><strong id="call-net">0 P</strong></div></div>
    <div class="dialog-actions"><button class="btn outline sm" type="button" data-action="call-balance" data-id="${id}">${icon('refresh', 16)}보유 포인트 조회</button></div>
    <button class="btn primary block" type="submit">전환 신청 ${icon('arrow', 17)}</button>
    <p class="muted small">넘어온 포인트는 <b>미확정</b>으로 쌓이고, [포인트 확정]을 눌러야 출금·쇼핑에 쓸 수 있어요. 확정하기 전에는 거래 내역에서 ${name}로 되돌릴 수 있습니다. 비밀번호는 저장하지 않습니다.</p></form>`, 'narrow');
}
function linkVerifyDialog(id, demoCode = '') {
  const item = state.partners.find(partner => partner.id === id);
  const link = me()?.links?.[id];
  if (!item || !link) return;
  const name = escape(item.name);
  dialog(name + ' 인증번호 입력', `<p class="muted"><b>${escape(link.loginId)}</b> 계정으로 ${name}에서 보낸 6자리 인증번호를 입력하세요. (10분 안에, 5회까지)</p>
    ${demoCode ? `<div class="notice-bar">${icon('key', 18)}<span><b>데모</b> 실제로는 ${name} 쪽지·알림으로 전달되는 번호입니다: <code>${escape(demoCode)}</code></span></div>` : ''}
    <form class="stack" data-form="link-confirm" data-id="${id}"><label for="link-code">인증번호</label><input id="link-code" name="code" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{6}" maxlength="6" placeholder="000000">
    <button class="btn primary block" type="submit">연결 완료 ${icon('check', 17)}</button>
    <button class="text-btn" type="button" data-action="link" data-id="${id}">번호를 받지 못했어요 · 다시 요청</button></form>`, 'narrow');
}
function productDialog(id) {
  const item = state.products.find(product => product.id === id);
  if (!item) return;
  const viewer = me();
  const isUser = viewer?.role === 'user';
  const available = isUser ? S.balances(state, viewer.id).available : 0;
  const soldOut = !item.active || item.stock < 1;
  dialog(escape(item.name), `<div class="dialog-product">${productVisual(item)}</div>
    <div class="form-summary"><div><span>브랜드</span><strong>${escape(item.brand)}</strong></div><div><span>상품 포인트</span><strong>${money(item.cost)}</strong></div><div><span>유효기간</span><strong>구매일로부터 90일</strong></div><div><span>남은 수량</span><strong>${format(item.stock)}개</strong></div>${isUser ? `<div><span>사용 가능</span><strong>${money(available)}</strong></div>` : ''}</div>
    ${isUser ? `<form class="stack" data-form="purchase" data-id="${item.id}"><label for="qty">수량</label><div class="qty"><button type="button" class="icon-btn" data-action="qty" data-value="-1" aria-label="수량 줄이기">${icon('minus', 18)}</button><input id="qty" name="qty" type="number" min="1" max="5" value="1" data-cost="${item.cost}"><button type="button" class="icon-btn" data-action="qty" data-value="1" aria-label="수량 늘리기">${icon('plus', 18)}</button><span class="qty-total" id="qty-total">${format(item.cost)} P</span></div>
      <button class="btn primary block" type="submit" ${soldOut || available < item.cost || shopLocked(state, item.id) ? 'disabled' : ''}>${shopLocked(state, item.id) ? '쿠폰 발행 연동 준비 중' : soldOut ? '품절' : available < item.cost ? '포인트가 부족해요' : '포인트로 구매'} ${icon('gift', 17)}</button></form>
      <p class="muted small">${(() => { const b = S.balances(state, viewer.id); const first = [b.charged ? `충전 포인트 ${format(b.charged)} P` : '', b.bonus ? `혜택 포인트 ${format(b.bonus)} P` : ''].filter(Boolean).join(', '); return first ? `${first}가 먼저 사용됩니다. ` : ''; })()}${state.server?.coupon ? '발행된 쿠폰·상품권 번호는 쿠폰함에서 확인하세요.' : '데모 쿠폰은 실제 매장에서 사용할 수 없습니다.'}</p>`
      : `<a class="btn primary block" href="#app/user/shop" data-action="close">로그인하고 구매하기</a>`}`);
}
function transactionDialog(id) {
  const viewer = me();
  const row = S.visibleTransactions(state, viewer).find(item => item.id === id);
  if (!row) return;
  const api = state.settings.payoutMode === 'api';
  const options = [['complete', row.type === 'withdrawal' ? (api ? '승인 · 이체 요청' : '지급 완료') : '승인'], ['rejected', '반려'], ['canceled', '신청 취소']].filter(([status]) => S.canUpdate(row, viewer, status));
  const failedPayout = viewer.role === 'admin' && row.type === 'withdrawal' && row.status === 'processing' && row.payout?.status === 'failed';
  const checkingPayout = viewer.role === 'admin' && row.type === 'withdrawal' && row.status === 'processing' && row.payout?.status === 'checking';
  const couponCancel = viewer.role === 'admin' && row.type === 'coupon' && row.status === 'complete' && !row.coupon?.used && !row.fulfillment?.results.cancel;
  const issueWaiting = viewer.role === 'admin' && row.type === 'coupon' && row.status === 'pending' && row.fulfillment?.operation === 'issue';
  // 공급사 결과가 오지 않는 쿠폰 주문: 공급사 관리 화면에서 확인한 결과로 직접 마감
  const couponWaiting = viewer.role === 'admin' && row.type === 'coupon' && row.status === 'pending' && row.fulfillment;
  const reversible = row.type === 'exchange' && row.status === 'complete' && !row.reversed && (viewer.role === 'admin' || (viewer.role === 'partner' && Date.now() - new Date(row.updated ?? row.date) <= 30 * 86400000));
  const cancelable = row.type === 'exchange' && row.status === 'held' && row.transferId && (viewer.role === 'admin' || viewer.role === 'partner');
  const chargeCancel = viewer.role === 'admin' && row.type === 'charge' && row.status === 'complete';
  // 회원: 결제창을 닫고 남은 결제 대기 충전 닫기 (승인 확인 중인 건 제외)
  const chargeClose = viewer.role === 'user' && row.type === 'charge' && row.status === 'pending' && row.userId === viewer.id && !row.pg?.paymentKey;
  const userConfirm = viewer.role === 'user' && row.type === 'exchange' && row.status === 'held';
  // 호출 방식 웹하드에서 넘겨받은 전환 1건 전체가 아직 미확정이면 회원이 웹하드로 되돌릴 수 있다.
  const userReturn = userConfirm && row.call && row.transferId && !state.transactions.some(item => item.type === 'exchange' && item.partner === row.partner && item.transferId === row.transferId && item.status !== 'held');
  const printable = ['complete', 'processing'].includes(row.status) && ['withdrawal', 'charge', 'coupon', 'exchange'].includes(row.type);
  dialog('거래 상세', `${details(state, row, viewer)}
    ${printable ? `<div class="print-only receipt-foot"><p>위 거래가 스마일 포인트에서 처리되었음을 확인합니다.</p><p>${escape(config.company ?? config.name ?? '스마일 포인트')} · 발급 ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}</p></div><div class="dialog-actions no-print"><button class="btn outline sm" type="button" data-action="print">${icon('file', 16)}거래 확인증 인쇄</button></div>` : ''}
    ${viewer.role === 'admin' && row.type === 'withdrawal' && row.status === 'pending' ? `<div class="dialog-actions" data-payout-box><button class="btn outline sm" type="button" data-action="payout-account" data-id="${row.id}">${icon('eye', 16)}지급 계좌번호 확인</button><small class="muted">열람 기록이 감사 기록에 남습니다.</small></div>` : ''}
    ${reversible ? `<details class="danger-zone"><summary>교환 회수</summary><p class="muted small">판매 취소·부정 적립 등으로 이 교환의 스마일 포인트 ${format(row.points)} P를 회원에게서 회수합니다. 이미 사용했다면 잔액이 마이너스가 될 수 있습니다.</p><label for="reverse-reason" class="small-label">회수 사유 <small class="muted">(회원에게 안내됩니다)</small></label><input id="reverse-reason" maxlength="100" placeholder="예: 판매 취소로 웹하드 포인트 환원"><div class="dialog-actions"><button class="btn danger sm" type="button" data-action="reverse" data-id="${row.id}">회수하기</button></div></details>` : ''}
    ${failedPayout ? `<p class="muted small">지급대행사에서 이 거래번호(<b>${escape(row.payout.transferId ?? row.id)}</b>)의 이체 여부를 먼저 확인하세요. 재시도하면 지급대행사에 다시 조회한 뒤, 기록이 없으면 같은 거래번호로, 실패로 남아 있으면 새 거래번호(뒤에 -R숫자)로 보냅니다.</p><label for="reject-reason" class="small-label">반려 사유 <small class="muted">(반려 시 필수 · 포인트가 복원됩니다)</small></label><input id="reject-reason" maxlength="100" placeholder="예: 계좌 정보 오류로 이체 불가">
      <div class="dialog-actions"><button class="btn primary" type="button" data-action="payout-retry" data-id="${row.id}">이체 재시도</button><button class="btn outline" type="button" data-action="payout-manual" data-id="${row.id}">수동 지급 완료</button><button class="btn danger" type="button" data-action="payout-refund" data-id="${row.id}">반려·포인트 복원</button></div>` : ''}
    ${checkingPayout ? `<div class="danger-zone open"><p class="small"><b>지급대행사 응답이 없어 송금 여부를 알 수 없는 출금입니다.</b>${row.payout.checkReason ? ` <span class="muted">(${escape(row.payout.checkReason)})</span>` : ''} 자동으로 다시 보내지 않았습니다.</p>
      <p class="muted small">① <b>조회 후 처리</b>: 지급대행사에 이 거래번호(<b>${escape(row.payout.transferId ?? row.id)}</b>)를 조회해 송금됐으면 완료, 처리 중이면 대기, 미송금이면 다시 요청합니다.</p>
      <div class="dialog-actions"><button class="btn primary" type="button" data-action="payout-retry" data-id="${row.id}">조회 후 처리</button></div>
      <p class="muted small">② 조회가 계속 안 되면 지급대행사 관리 화면·통장 내역에서 직접 확인한 뒤 결과를 기록하세요. 기록은 감사 기록에 남습니다.</p>
      <label for="resolve-note" class="small-label">확인 근거 <small class="muted">(필수)</small></label><input id="resolve-note" maxlength="100" placeholder="예: 지급대행사 관리 화면에서 12/2 미송금 확인">
      <div class="dialog-actions"><button class="btn outline" type="button" data-action="payout-resolve" data-id="${row.id}" data-value="paid">송금 확인됨 → 지급 완료</button><button class="btn danger" type="button" data-action="payout-resolve" data-id="${row.id}" data-value="unpaid">미송금 확인 → 이체 실패로</button></div></div>` : ''}
    ${userConfirm ? `<div class="dialog-actions"><button class="btn primary" type="button" data-action="confirm" data-id="${row.partner}">${icon('check', 16)}포인트 확정하기</button>${userReturn ? `<button class="btn outline" type="button" data-action="transfer-return" data-id="${escape(row.transferId)}" data-key="${escape(row.partner)}">웹하드로 되돌리기</button>` : ''}</div>${userReturn ? `<p class="muted small">되돌리면 이 전환(${format(row.source)} P)이 취소되고 웹하드 포인트로 복원됩니다. 확정을 요청한 뒤에는 되돌릴 수 없습니다.</p>` : ''}` : ''}
    ${cancelable ? `<details class="danger-zone"><summary>전환 취소</summary><p class="muted small">아직 확정하지 않은 이 전환(웹하드 거래번호 <b>${escape(row.transferId)}</b>)의 미확정 포인트를 취소합니다. 웹하드에서 회원 포인트를 복원해 주세요.</p><label for="cancel-reason" class="small-label">취소 사유</label><input id="cancel-reason" maxlength="100" placeholder="예: 판매 취소"><div class="dialog-actions"><button class="btn danger sm" type="button" data-action="transfer-cancel" data-id="${escape(row.transferId)}" data-key="${escape(row.partner)}">전환 취소</button></div></details>` : ''}
    ${chargeClose ? `<div class="danger-zone open"><p class="small">결제를 마치지 않은 충전입니다. 결제창을 닫았다면 이 대기 건을 닫아 오늘 충전 한도를 되돌릴 수 있어요. (그대로 두면 1시간 뒤 자동으로 닫힙니다)</p><div class="dialog-actions"><button class="btn outline sm" type="button" data-action="charge-close" data-id="${row.id}">결제 대기 닫기</button></div></div>` : ''}
    ${chargeCancel ? `<details class="danger-zone"><summary>충전 취소</summary><p class="muted small">사용하지 않은 충전 포인트만 취소할 수 있습니다. ${row.pg?.paymentKey && state.server?.pg ? `${escape(state.server.pg.provider)} 결제도 함께 자동 취소됩니다. PG가 거절하면 충전 취소도 되돌립니다.` : '카드 결제 취소는 PG 관리자 화면에서 함께 진행하세요.'}</p><label for="charge-reason" class="small-label">취소 사유</label><input id="charge-reason" maxlength="100" placeholder="예: 회원 요청 결제 취소"><div class="dialog-actions"><button class="btn danger sm" type="button" data-action="charge-cancel" data-id="${row.id}">충전 취소</button></div></details>` : ''}
    ${issueWaiting ? `<div class="danger-zone open"><p class="small"><b>공급사 발행 결과를 기다리는 주문입니다.</b> 결과가 오지 않으면 공급사에 취소를 요청하세요. 이미 발행됐다면 공급사가 취소하거나, 취소가 거절되면 발행 번호를 회원에게 전달합니다. 미발행이면 포인트를 환불합니다.</p><label for="reject-reason" class="small-label">취소 사유 <small class="muted">(회원에게 안내됩니다)</small></label><input id="reject-reason" maxlength="100" placeholder="예: 공급사 발행 지연"><div class="dialog-actions"><button class="btn danger" type="button" data-action="coupon-cancel-confirm" data-id="${row.id}">공급사에 취소 요청</button></div></div>` : ''}
    ${couponWaiting ? `<details class="danger-zone"><summary>공급사 결과 직접 기록</summary><p class="muted small">공급사 ${row.fulfillment.operation === 'cancel' ? '취소' : '발행'} 결과가 오지 않을 때(커넥터 장애·주문 누락 등) 공급사 관리 화면에서 확인한 결과로 마감합니다. 기록은 감사 기록에 남고, 나중에 다른 결과가 오면 거절됩니다.</p>
      <label for="coupon-note" class="small-label">확인 근거 <small class="muted">(필수)</small></label><input id="coupon-note" maxlength="100" placeholder="예: 공급사 관리 화면에서 12/2 미발행 확인">
      <div class="field-grid"><div><label for="coupon-code" class="small-label">발행된 쿠폰 번호</label><input id="coupon-code" maxlength="128" placeholder="발행 확인 시 입력"></div><div><label for="coupon-expires" class="small-label">유효기간</label><input id="coupon-expires" type="date"></div></div>
      <div class="dialog-actions"><button class="btn outline" type="button" data-action="coupon-resolve" data-id="${row.id}" data-value="issued">발행 확인 → 번호 전달</button><button class="btn danger" type="button" data-action="coupon-resolve" data-id="${row.id}" data-value="refund">미발행 확인 → 환불</button></div></details>` : ''}
    ${couponCancel ? `<label for="reject-reason" class="small-label">취소 사유 <small class="muted">(회원에게 안내됩니다)</small></label><input id="reject-reason" maxlength="100" placeholder="예: 공급사 품절로 발행 불가"><div class="dialog-actions"><button class="btn danger" type="button" data-action="coupon-cancel-confirm" data-id="${row.id}">주문 취소·환불</button></div>` : ''}
    ${options.some(([s]) => s === 'rejected') ? `<label for="reject-reason" class="small-label">반려 사유 <small class="muted">(반려 시 필수)</small></label><input id="reject-reason" maxlength="100" placeholder="예: 판매 포인트 정산 보류">` : ''}
    <div class="dialog-actions">${options.map(([status, label]) => `<button class="btn ${status === 'complete' ? 'primary' : status === 'rejected' ? 'danger' : 'outline'}" type="button" data-action="status" data-id="${row.id}" data-value="${status}">${label}</button>`).join('')}
    ${viewer.role === 'user' ? `<a class="btn outline" href="#app/user/support" data-action="close">이 거래 문의하기</a>` : ''}</div>`);
}
function socialDialog(provider) {
  const p = providers[provider];
  if (!p) return;
  dialog(`${p.name} 계정으로 계속하기`, `<div class="social-consent ${provider}"><span class="social-mark">${socialMark[provider]}</span><p><b>${config.name}</b>이(가) ${p.name} 계정으로 로그인하려고 합니다.</p></div>
    <div class="form-summary"><div><span>제공 항목</span><strong>이름, 이메일, 프로필 사진</strong></div><div><span>선택 항목</span><strong>휴대폰 번호</strong></div></div>
    <p class="muted small">개발 중인 데모입니다. 실제 ${p.name} 로그인은 앱 키를 등록한 뒤 사용할 수 있습니다. 지금은 체험용 ${p.name} 회원으로 로그인합니다. 처음 가입하는 경우 아래 약관에 동의해 주세요.</p>
    <form class="stack" data-form="social-demo" data-id="${provider}">${termsFields()}
    <button type="submit" class="social ${provider} block">${socialMark[provider]}<span>동의하고 계속하기</span></button></form>`, 'narrow');
}

// ───────── CSV ─────────
function downloadCsv(scope, name) {
  const tableEl = scope?.querySelector('table');
  if (!tableEl) { notify('내보낼 데이터가 없습니다.'); return; }
  // 엑셀에서 수식으로 실행되지 않도록 =, +, -, @ 로 시작하는 값 앞에 ' 를 붙인다 (숫자는 그대로).
  const safe = text => /^[=+@\t\r]/.test(text) || (/^-/.test(text) && !/^-[\d,.\s]+(P|원)?$/.test(text)) ? "'" + text : text;
  const lines = [...tableEl.rows].map(tr => [...tr.cells].filter(cell => !cell.querySelector('input[type=checkbox]')).map(cell => `"${safe(cell.innerText.replace(/\s*\n\s*/g, ' ').trim()).replace(/"/g, '""')}"`).join(','));
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${name}_${S.kstDay()}.csv` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  notify('CSV 파일을 내려받았습니다.');
}

// 서버 모드: 이체 결과가 곧 반영되므로 잠시 뒤 한 번 더 받아 온다.
function followPayouts() { if (live()) { setTimeout(poll, 4000); setTimeout(poll, 9000); } }
// 포인트 확정: 웹하드 승인 결과가 곧 오므로(데모 자동 승인 3초) 잠시 뒤 다시 받아 온다.
function followConfirms() { if (live()) { setTimeout(poll, 3800); setTimeout(poll, 8000); } }

// ───────── 클릭 동작 ─────────
async function onAction(event) {
  const trigger = event.target.closest('[data-action]');
  if (!trigger || trigger.disabled) return;
  const { action, id, value, index, target, key, name } = trigger.dataset;
  const viewer = me();
  switch (action) {
    case 'tower-business': dialog('사업자 정보', businessInfo(state), 'narrow'); break;
    case 'theme-kind':
    case 'pick-theme':
    case 'theme-motion': {
      const choice = selected(state, ui);
      if (action === 'theme-kind') {
        const kind = findTheme(choice.theme).kind;
        ui.lastTheme = { ...ui.lastTheme, [kind]:choice.theme };
        choice.theme = ui.lastTheme[id] ?? themes.find(item=>item.kind===id).id;
      } else if (action === 'pick-theme') choice.theme = id;
      else choice.motion = id;
      ui.appearance = choice;
      render(true);
      document.querySelector('[data-action="'+action+'"][data-id="'+id+'"]')?.focus({preventScroll:true});
      break;
    }
    case 'theme-preview':
      showDesignPreview(state,selected(state,ui),id,modal,dialog);
      break;
    case 'theme-copy': {
      const { theme } = selected(state,ui);
      const path = staticPreview && theme !== 'original' ? './share/' + theme + '.html' : '?theme='+theme;
      const link = new URL(path, location.href).href;
      try { await navigator.clipboard.writeText(link); notify('테마 공유 링크를 복사했습니다.'); }
      catch { dialog('공유 링크', '<input aria-label="공유 링크" readonly value="' + escape(link) + '">'); modal.querySelector('input').select(); }
      break;
    }
    case 'theme-apply': {
      const choice = selected(state,ui);
      const item = findTheme(choice.theme);
      const name = (item.kind==='classic'?'일반형':'건물형') + ' · ' + item.name;
      if (!await askConfirm(name + (live()?' 디자인을 사이트 전체에 적용할까요?':' 디자인을 이 브라우저의 데모에 적용할까요?'), '적용하기')) break;
      await act('setAppearance',choice);
      const url = new URL(location.href);
      url.searchParams.delete('theme');
      history.replaceState(null,'',url);
      delete ui.appearance;
      refresh(name + ' 디자인을 적용했습니다.');
      break;
    }
    case 'site-menu':
    case 'dash-menu': {
      const menu = document.getElementById(trigger.getAttribute('aria-controls'));
      const opened = !menu.classList.contains('open');
      closeMenus();
      if (opened) { menu.classList.add('open'); trigger.setAttribute('aria-expanded', 'true'); document.body.classList.add('menu-open'); }
      break;
    }
    case 'slide': slide(Number(index), action); startSlides(); break;
    case 'prev': slide(slideIndex - 1, action); startSlides(); break;
    case 'next': slide(slideIndex + 1, action); startSlides(); break;
    case 'category': {
      const scope = trigger.closest('.filter-row');
      for (const filter of scope.querySelectorAll('button')) { filter.classList.toggle('active', filter === trigger); filter.setAttribute('aria-pressed', String(filter === trigger)); }
      const wrap = trigger.closest('.shop-tools');
      wrap.nextElementSibling.innerHTML = filteredProducts(state, value, wrap.querySelector('[data-filter=product]')?.value ?? '');
      break;
    }
    case 'social':
      if (live() && server.oauth?.[id]) { location.href = './auth/' + id; break; }
      if (!socialAvailable(state, id)) { notify('아직 연결되지 않은 로그인 방식입니다. 다른 방법으로 로그인해 주세요.', 'error'); break; }
      socialDialog(id);
      break;
    case 'test-login': { const account = await act('loginAs', { id }); afterLogin(account, `${account.name}(테스트 계정)으로 로그인했습니다.`); break; }
    case 'toggle-password': { const input = trigger.previousElementSibling; input.type = input.type === 'password' ? 'text' : 'password'; trigger.setAttribute('aria-label', input.type === 'password' ? '비밀번호 표시' : '비밀번호 숨기기'); break; }
    case 'find-password': dialog('비밀번호 찾기', `<form class="stack" data-form="find"><p class="muted">가입한 이메일로 비밀번호 재설정 링크를 보내 드립니다.</p><label for="find-email">이메일</label><input id="find-email" name="email" type="email" required><button class="btn primary" type="submit">재설정 링크 받기</button></form>`, 'narrow'); break;
    case 'logout': await act('logout'); ui = {}; go('#home'); notify('로그아웃했습니다.'); break;
    case 'logout-others': {
      if (!(await askConfirm('다른 기기를 모두 로그아웃할까요? 지금 쓰는 이 기기만 로그인 상태로 남고, 다른 기기에서는 다시 로그인해야 합니다.', '모두 로그아웃'))) break;
      const done = await act('logoutOthers');
      await refresh(done?.count ? `다른 기기 ${done.count}곳에서 로그아웃했습니다.` : '다른 기기에 남아 있는 로그인이 없습니다.');
      break;
    }
    case 'exchange': exchangeDialog(id); break;
    case 'confirm': confirmDialog(id); break;
    case 'simulate': simulateDialog(id); break;
    case 'confirm-all': {
      const held = S.balances(state, viewer.id).unconfirmed;
      dialog('미확정 전액 확정', `<p>미확정 포인트 <b>${format(held)} P</b>를 모두 확정할까요? 웹하드별로 사용 승인을 요청하고, 승인되면 바로 사용할 수 있어요.</p><div class="dialog-actions"><button class="btn primary" type="button" data-action="confirm-all-go">전액 확정</button><button class="btn outline" type="button" data-action="close">취소</button></div>`, 'narrow');
      break;
    }
    case 'confirm-all-go': { const list = await act('requestConfirmAll'); refresh(`${list.length}개 웹하드에 확정 요청을 보냈어요. 승인되면 알림으로 알려 드릴게요.`); followConfirms(); break; }
    case 'confirm-approve-all': {
      const ids = (trigger.dataset.ids ?? '').split(',').filter(Boolean);
      if (!(await askConfirm(`승인 대기 중인 확정 요청 ${ids.length}건을 모두 승인할까요? 승인하면 회원의 사용 가능 포인트로 바로 반영되고 정산 대상이 됩니다.`, `${ids.length}건 모두 승인`))) break;
      const r = await act('approveConfirms', { ids: (trigger.dataset.ids ?? '').split(',').filter(Boolean) }); refresh(`확정 요청 ${r.done}건을 승인했습니다.${r.review ? ` ${r.review}건은 고액·한도 기준에 걸려 운영팀 2차 승인을 기다립니다.` : ''}`); break; }
    case 'confirm-resend': await act('resendConfirm', { id }); refresh('웹하드로 사용 요청을 다시 보냈습니다.'); if (modal.open && viewer.role === 'admin') { const owner = state.confirmations.find(c => c.id === id)?.userId; if (owner) dialog('회원 상세', memberDetail(state, me(), owner), 'wide'); } break;
    case 'statement': dialog('정산 상세', statementDetail(state, viewer, id), 'wide'); break;
    case 'statement-issue': {
      const [partnerId, from, to] = id.split(':');
      const partnerName = state.partners.find(p => p.id === partnerId)?.name ?? '웹하드';
      if (!(await askConfirm(`${partnerName}의 ${from} ~ ${to} 정산서를 발행할까요? 발행하면 웹하드에 통지되고, 취소하려면 별도로 취소 처리해야 합니다.`, '정산서 발행'))) break;
      const r = await act('issueStatement', { partnerId, from }); refresh(`정산서를 발행했습니다. ${format(r.points)}원 · 입금 기한 ${r.due}`); break; }
    case 'statement-paid': {
      const item = state.statements.find(s => s.id === id);
      dialog('정산 입금 확인', `<form class="stack" data-form="statement-paid" data-id="${escape(id)}"><div class="form-summary"><div><span>정산 기간</span><strong>${item.from} ~ ${item.to}</strong></div><div class="total"><span>정산 금액</span><strong>${format(item.points)}원</strong></div></div>
        <label for="sp-amount">실제 입금 금액</label><div class="amount-field"><input id="sp-amount" name="amount" type="number" min="0" required value="${item.points}"><span>원</span></div>
        <label for="sp-memo">메모 (금액이 다르면 필수)</label><input id="sp-memo" name="memo" maxlength="100" placeholder="예: 송금 수수료 차감, 11/25 입금"><button class="btn primary" type="submit">입금 확인</button></form>`, 'narrow');
      break;
    }
    case 'statement-cancel': dialog('정산서 취소', `<form class="stack" data-form="statement-cancel" data-id="${escape(id)}"><p class="muted">취소하면 웹하드에 알리고, 같은 기간으로 다시 발행할 수 있습니다.</p><label for="sc-reason">취소 사유</label><input id="sc-reason" name="reason" required maxlength="100" placeholder="예: 회수 반영 후 재발행"><button class="btn danger" type="submit">정산서 취소</button></form>`, 'narrow'); break;
    case 'statement-ack': await act('ackStatement', { id }); refresh('정산서를 확인했습니다. 스마일 포인트 운영팀에 알렸어요.'); break;
    case 'statement-dispute': dialog('정산서 이의 제기', `<form class="stack" data-form="statement-dispute" data-id="${escape(id)}"><p class="muted">금액이나 건수가 자사 장부와 다르면 내용을 적어 주세요. 운영팀이 확인 후 연락드립니다.</p><label for="sd-msg">이의 내용</label><textarea id="sd-msg" name="message" required maxlength="300" rows="4" placeholder="예: 자사 집계 41,500원, 11/12 GF-1001 건 누락 확인 요청"></textarea><button class="btn primary" type="submit">이의 제기</button></form>`, 'narrow'); break;
    case 'memo-delete': await act('deleteMemo', { id }); render(true); dialog('회원 상세', memberDetail(state, me(), trigger.dataset.key), 'wide'); notify('메모를 삭제했습니다.'); break;
    case 'member-tx': {
      // 전체 거래 화면에서 이 회원의 거래만 보여 준다 (이메일은 회원마다 하나뿐이라 다른 회원과 섞이지 않는다)
      const u = state.accounts.find(a => a.id === id);
      const filter = { q: u?.email ?? '' };
      if (modal.open) modal.close();
      if (route?.view === 'dashboard' && route.page === 'transactions') { ui = filter; render(); } else { nextUi = filter; go('#app/admin/transactions'); }
      break;
    }
    case 'confirm-approve': { const r = await act('approveConfirm', { id }); refresh(r?.status === 'approved' ? '확정 요청을 승인했습니다. 회원의 사용 가능 포인트로 반영되었어요.' : `고액·한도 기준(${r?.review ?? ''})에 걸려 운영팀 2차 승인 후 반영됩니다.`); break; }
    case 'confirm-reject':
      dialog('확정 요청 거절', `<form class="stack" data-form="confirm-reject" data-id="${escape(id)}"><p class="muted">거절하면 포인트가 회원의 미확정 포인트로 돌아갑니다.</p><label for="cr-reason">거절 사유</label><input id="cr-reason" name="reason" required maxlength="100" placeholder="회원에게 안내되는 사유입니다"><button class="btn danger" type="submit">거절하기</button></form>`, 'narrow');
      break;
    case 'transfer-cancel': await act('cancelTransfer', { transferId: id, partnerId: key, reason: document.getElementById('cancel-reason')?.value ?? '' }); refresh('미확정 포인트 전환을 취소했습니다. 회원에게 알림을 보냈어요.'); break;
    case 'charge-close': await act('closeCharge', { id }); refresh('결제 대기를 닫았습니다.'); break;
    case 'charge-cancel': await act('cancelCharge', { id, reason: document.getElementById('charge-reason')?.value ?? '' }); { const pgDone = state.transactions.find(row => row.id === id)?.pg?.cancel?.status === 'done'; refresh(pgDone ? '충전을 취소하고 카드 결제도 함께 취소했습니다.' : '충전을 취소했습니다. 카드로 결제한 충전이면 PG 관리 화면에서 결제 취소도 진행해 주세요.'); } break;
    case 'link': linkDialog(id); break;
    case 'call-link': callLinkDialog(id); break;
    case 'call-exchange': callExchangeDialog(id); break;
    case 'call-balance': {
      const password = document.getElementById('call-pw')?.value ?? '';
      if (!password) { notify('웹하드 비밀번호를 먼저 입력해 주세요.', 'error'); document.getElementById('call-pw')?.focus(); break; }
      const found = await act('callBalance', { partnerId: id, password });
      const box = document.getElementById('call-balance');
      if (box) box.innerHTML = found?.balance === null || found?.balance === undefined ? '확인 불가' : money(found.balance);
      render(true);
      notify('웹하드 보유 포인트를 조회했습니다.');
      break;
    }
    case 'transfer-return': await act('cancelMyTransfer', { partnerId: key, transferId: id }); refresh('미확정 포인트를 웹하드로 되돌렸어요. 웹하드 포인트로 복원됩니다.'); break;
    case 'attempt-resolve': {
      const note = document.getElementById('attempt-note-' + id)?.value ?? '';
      const done = await act('resolveCallAttempt', { id, outcome: key, note });
      refresh(done?.status === 'done' ? '웹하드 차감 확인으로 처리해 미확정 포인트로 적립했습니다.' : '차감되지 않은 것으로 처리해 닫았습니다.');
      break;
    }
    case 'unlink':
      dialog('연결 해제', `<p>${escape(state.partners.find(p => p.id === id)?.name ?? '웹하드')} 연결을 해제할까요? 다시 연결하면 잔액을 새로 불러옵니다.</p><div class="dialog-actions"><button class="btn danger" type="button" data-action="unlink-confirm" data-id="${id}">해제</button><button class="btn outline" type="button" data-action="close">취소</button></div>`, 'narrow');
      break;
    case 'unlink-confirm': { const waiting = me()?.links?.[id] && !me().links[id].verified; await act('unlinkPartner', { partnerId: id }); refresh(waiting ? '연결 요청을 취소했습니다.' : '웹하드 연결을 해제했습니다.'); break; }
    case 'link-verify': linkVerifyDialog(id); break;
    case 'bank-retry': await act('cancelBankRequest'); ui.bankEdit = '1'; refresh(); break;
    case 'bank-approve': await act('approveBank', { userId: id }); dialog('회원 상세', memberDetail(state, me(), id), 'wide'); render(true); notify('계좌 인증을 승인했습니다.'); break;
    case 'payout-account': {
      const info = await act('payoutAccount', { id });
      const box = trigger.closest('[data-payout-box]');
      if (box) box.innerHTML = `<div class="code-box wide"><code>${escape(info.bank)} ${escape(info.number)} · ${escape(info.holder)}</code><button type="button" class="btn outline sm" data-action="copy" data-value="${escape(info.number)}">${icon('copy', 16)}복사</button></div>`;
      break;
    }
    case 'reverse': {
      const reason = document.getElementById('reverse-reason')?.value ?? '';
      await act('reverseExchange', { id, reason });
      refresh('교환을 회수했습니다. 회원에게 알림을 보냈어요.');
      break;
    }
    case 'coupon-reveal':
      dialog('쿠폰 번호 보기', '<p>쿠폰 번호를 확인하면 <b>직접 취소·환불할 수 없습니다.</b> 매장에서 사용할 때 열어 주세요.</p><div class="dialog-actions"><button class="btn primary" type="button" data-action="coupon-reveal-confirm" data-id="' + escape(id) + '">번호 보기</button><button class="btn outline" type="button" data-action="close">닫기</button></div>', 'narrow');
      break;
    case 'coupon-reveal-confirm': {
      const info = await act('revealCoupon', { id });
      refresh();
      const row = state.transactions.find(item => item.id === id);
      dialog(escape(state.products.find(p => p.id === row?.product)?.name ?? '쿠폰'), `<div class="barcode-large">${row?.fulfillment ? '' : barcode(info.code)}<code>${escape(info.code).replace(/(\d{4})(?=\d)/g, '$1 ')}</code></div><p class="muted small center">쿠폰 사용처에서 번호를 확인해 주세요. 유효기간 ~ ${showDate(info.expires)}</p>`, 'narrow');
      break;
    }
    case 'totp-setup': {
      const setup = await act('setupTotp');
      dialog('2단계 인증 설정', `<p class="muted">휴대폰의 인증 앱(Google Authenticator, Microsoft Authenticator 등)에서 <b>설정 키 입력</b>을 선택하고 아래 키를 등록하세요.</p>
        <div class="code-box wide"><code>${escape(setup.secret.replace(/(.{4})(?=.)/g, '$1 '))}</code><button type="button" class="btn outline sm" data-action="copy" data-value="${escape(setup.secret)}">${icon('copy', 16)}복사</button></div>
        ${setup.uri ? `<p><a class="btn outline sm" href="${escape(setup.uri)}">${icon('shield', 16)}이 휴대폰의 인증 앱에 바로 추가</a></p><p class="muted small">휴대폰으로 접속했다면 위 버튼을 누르면 인증 앱이 열리고 키가 자동으로 등록됩니다. PC에서는 키를 휴대폰 인증 앱에 직접 입력하세요.</p>` : ''}
        <p class="muted small">계정 이름: SmilePoint · 시간 기준(TOTP) · 6자리. 등록 후 앱에 표시되는 코드를 입력하면 켜집니다.</p>
        <form class="stack" data-form="totp-enable"><label for="totp-on">인증 앱 코드</label><input id="totp-on" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="000000"><button class="btn primary" type="submit">확인하고 켜기</button></form>`, 'narrow');
      break;
    }
    case 'product': productDialog(id); break;
    case 'qty': {
      const input = document.getElementById('qty');
      input.value = Math.min(5, Math.max(1, Number(input.value) + Number(value)));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      break;
    }
    case 'transaction': transactionDialog(id); break;
    case 'status': {
      const reason = document.getElementById('reject-reason')?.value ?? '';
      const row = await act(value === 'canceled' ? 'cancel' : 'review', { id, status: value, reason });
      refresh(row?.status === 'pending' && row?.partnerApproved ? `승인했습니다. ${row.review} 건이라 운영팀 2차 승인 후 적립됩니다.` : row?.status === 'processing' ? '승인했습니다. 지급대행사에 이체를 요청했어요.' : value === 'complete' ? '처리를 완료했습니다. 회원에게 알림을 보냈어요.' : value === 'rejected' ? '신청을 반려했습니다.' : '신청을 취소했습니다. 포인트가 복원되었어요.');
      if (row?.status === 'processing') followPayouts();
      break;
    }
    case 'payout-retry': { const r = await act('retryPayout', { id }); refresh(r?.retryOutcome === 'already_paid' ? '지급대행사 확인 결과 이미 송금된 건이라 다시 보내지 않고 완료 처리했습니다.' : r?.retryOutcome === 'in_progress' ? '지급대행사에서 처리 중인 건이라 다시 보내지 않고 결과를 기다립니다.' : '이체를 다시 요청했습니다.'); followPayouts(); break; }
    case 'payout-resolve': {
      const note = document.getElementById('resolve-note')?.value ?? '';
      if (value === 'paid' && !(await askConfirm('지급대행사에서 실제로 송금된 것을 확인했나요? 지급 완료로 마감하면 되돌릴 수 없습니다.', '지급 완료로 마감'))) break;
      await act('resolvePayout', { id, outcome: value, note });
      refresh(value === 'paid' ? '송금 확인으로 지급 완료 처리했습니다. 회원에게 알림을 보냈어요.' : '미송금으로 기록했습니다. 이제 재시도·수동 지급·반려 중에서 처리할 수 있어요.');
      if (value === 'unpaid') transactionDialog(id);
      break;
    }
    case 'backup-now': {
      const result = await act('backupNow', {});
      refresh(`외부 백업을 올렸습니다 (${Math.max(1, Math.round(result.bytes / 1024)).toLocaleString('ko-KR')}KB).`);
      break;
    }
    case 'ledger-check': {
      const result = await act('ledgerCheck', {});
      refresh(result.count ? `원장 점검: 확인이 필요한 항목 ${result.count}건` : '원장 점검: 이상 없음');
      break;
    }
    case 'coupon-resolve': {
      const note = document.getElementById('coupon-note')?.value ?? '';
      const code = document.getElementById('coupon-code')?.value ?? '';
      const expires = document.getElementById('coupon-expires')?.value ?? '';
      if (!(await askConfirm(value === 'issued' ? '공급사에서 발행된 것을 확인했나요? 입력한 번호를 회원에게 전달하고 주문을 완료합니다.' : '공급사에서 발행되지 않은(또는 취소된) 것을 확인했나요? 포인트를 회원에게 돌려줍니다.', value === 'issued' ? '번호 전달' : '환불', value === 'issued' ? 'primary' : 'danger'))) break;
      await act('resolveCoupon', { id, outcome: value, code, expires, note });
      refresh(value === 'issued' ? '발행 확인으로 주문을 완료하고 회원에게 번호를 전달했습니다.' : '미발행으로 확인해 포인트를 환불했습니다.');
      break;
    }
    case 'payout-manual':
      if (!(await askConfirm('이 출금액을 은행에서 직접 송금했나요? 수동 지급 완료로 마감하면 되돌릴 수 없고, 회원에게 지급 완료 알림이 갑니다.', '수동 지급 완료'))) break;
      await act('completePayout', { id }); refresh('수동 지급 완료로 처리했습니다. 회원에게 알림을 보냈어요.'); break;
    case 'payout-refund': await act('refundPayout', { id, reason: document.getElementById('reject-reason')?.value ?? '' }); refresh('출금을 반려하고 포인트를 복원했습니다.'); break;
    case 'read-all': await act('readAll'); refresh('알림을 모두 읽음으로 표시했습니다.'); break;
    case 'bulk': {
      const ids = [...trigger.closest('[data-bulk]').querySelectorAll('[data-select]:checked')].map(box => box.value);
      if (!ids.length) { notify('처리할 신청을 선택해 주세요.'); break; }
      if (value === 'rejected') {
        dialog(`${ids.length}건 반려`, `<form class="stack" data-form="bulk-reject" data-ids="${ids.join(',')}"><label for="bulk-reason">반려 사유</label><input id="bulk-reason" name="reason" required maxlength="100" placeholder="회원에게 안내되는 사유입니다"><button class="btn danger" type="submit">반려하기</button></form>`, 'narrow');
        break;
      }
      const done = await act('bulkReview', { ids, status: 'complete' });
      const held = state.transactions.filter(row => ids.includes(row.id) && row.status === 'pending' && row.partnerApproved).length;
      refresh(held && viewer.role === 'partner' ? `${done}건을 승인했습니다. 이 중 ${held}건은 고액·한도 초과로 운영팀 2차 승인 후 적립됩니다.` : `${done}건을 승인했습니다.`);
      followPayouts();
      break;
    }
    case 'attend': {
      const result = await act('attend');
      refresh(`출석 완료!${result.points ? ` ${format(result.points)} P 적립 ·` : ''} ${result.count}일 연속 출석 🎉`, 'celebrate');
      break;
    }
    case 'verify-email': {
      const sent = await act('requestEmailVerify');
      const link = sent?.link ?? (sent?.token && !sent?.sent ? `${location.origin}${location.pathname}#verify/${sent.token}` : '');
      if (link) dialog('이메일 인증 링크 (데모)', `<p class="muted">데모 환경이라 메일 대신 링크를 바로 보여 드립니다. 운영 환경에서는 가입한 이메일로 발송됩니다.</p><a class="btn primary block" href="${escape(link.slice(link.indexOf('#')))}" data-action="close">이메일 인증하기</a>`);
      else notify('인증 메일을 보냈습니다. 메일함(스팸함 포함)을 확인해 주세요.');
      break;
    }
    case 'copy':
      navigator.clipboard?.writeText(value).then(() => notify('복사했습니다.'), () => notify('복사하지 못했습니다. 직접 선택해 주세요.'));
      break;
    case 'fill': { const input = document.getElementById(target); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); break; }
    case 'template': { const input = document.getElementById(target); input.value = value; input.focus(); break; }
    case 'ui': ui[key] = value; if (key === 'bankEdit' && !value) delete ui.bankEdit; render(true); break;
    case 'bank-edit': ui.bankEdit = '1'; render(true); break;
    case 'coupon-used': await act('setCouponUsed', { id, used: true }); refresh('사용 완료로 표시했어요.'); break;
    case 'coupon-unused': await act('setCouponUsed', { id, used: false }); refresh('사용 가능 쿠폰으로 되돌렸어요.'); break;
    case 'barcode': {
      const row = state.transactions.find(item => item.id === id);
      if (!row?.coupon?.code) break;
      dialog(escape(state.products.find(p => p.id === row.product)?.name ?? '쿠폰'), `<div class="barcode-large">${row.fulfillment ? '' : barcode(row.coupon.code)}<code>${escape(row.coupon.code).replace(/(\d{4})(?=\d)/g, '$1 ')}</code></div><p class="muted small center">쿠폰 사용처에서 번호를 확인해 주세요. 유효기간 ~ ${showDate(row.coupon.expires)}</p>`, 'narrow');
      break;
    }
    case 'notifications':
      dialog('알림', notificationList(state, viewer), 'narrow');
      act('readAll').catch(() => {});
      document.querySelector('.bell b')?.remove();
      break;
    case 'member': dialog('회원 상세', memberDetail(state, viewer, id), 'wide'); break;
    case 'member-status':
      if (value === 'suspended' && !(await askConfirm('이 회원의 이용을 정지할까요? 정지하면 바로 로그아웃되고, 해제할 때까지 로그인·교환·출금·구매를 할 수 없습니다.', '이용 정지', 'danger'))) break;
      await act('setMemberStatus', { userId: id, status: value }); refresh(value === 'active' ? '이용 정지를 해제했습니다.' : '이용을 정지했습니다.'); break;
    case 'partner-probe': {
      const item = state.partners.find(p => p.id === id);
      if (!item) break;
      dialog(`${escape(item.name)} 연결 테스트`, `<p class="muted">웹하드에서 받은 <b>테스트 계정</b>으로 포인트 조회를 한 번 불러, 회원이 쓰는 것과 같은 경로가 열려 있는지 단계별로 확인합니다. 포인트는 움직이지 않습니다.</p>
        <form class="stack" data-form="probe" data-id="${escape(id)}"><div class="field-grid"><div><label for="probe-id">테스트 아이디</label><input id="probe-id" name="loginId" required minlength="2" maxlength="30" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
        <div><label for="probe-pw">테스트 비밀번호</label><input id="probe-pw" name="password" type="password" required maxlength="100" autocomplete="off"></div></div>
        <p class="muted small">${icon('lock', 14)} 아이디·비밀번호는 이 호출에만 쓰고 <b>저장하지 않습니다.</b> 테스트한 사실은 감사 기록에 남습니다.</p>
        <button class="btn primary" type="submit">${icon('refresh', 17)} 테스트 실행</button></form><div id="probe-result" aria-live="polite"></div>`);
      break;
    }
    case 'partner-edit': dialog(`${escape(state.partners.find(p => p.id === id).name)} 정책 수정`, partnerForm(state.partners.find(p => p.id === id), state.server?.demo !== false, state.server ?? {}), 'narrow'); break;
    case 'product-edit': dialog(escape(state.products.find(p => p.id === id).name), productForm(state.products.find(p => p.id === id)), 'narrow'); break;
    case 'partner-key': {
      const target = state.partners.find(p => p.id === id);
      if (!(await askConfirm(`${target.name}의 API 키와 웹훅 서명 키를 새로 발급할까요? 이전 키는 바로 폐기되어, 이미 연동 중이라면 웹하드 서버에 새 키를 넣을 때까지 연동이 멈춥니다.`, '새 키 발급', 'danger'))) break;
      const issued = await act('issuePartnerKey', { partnerId: id });
      render(true);
      dialog(`${escape(target.name)} 새 키`, issuedKey(issued), 'narrow');
      break;
    }
    case 'announce-toggle': await act('toggleAnnouncement', { id }); refresh('공지 노출 상태를 바꿨습니다.'); break;
    case 'regen-key':
      dialog('API 키 재발급', `<p>재발급하면 <b>기존 키는 즉시 폐기</b>되어 연동 서버에서 오류가 날 수 있습니다. 계속할까요?</p><div class="dialog-actions"><button class="btn danger" type="button" data-action="regen-confirm">재발급</button><button class="btn outline" type="button" data-action="close">취소</button></div>`, 'narrow');
      break;
    case 'regen-confirm': await act('regenerateKey'); ui.reveal = '1'; refresh('새 API 키를 발급했습니다. 연동 서버에 반영해 주세요. 웹훅 서명 키도 함께 바뀝니다.'); break;
    case 'reset-demo':
      dialog('데모 데이터 초기화', '<p>모든 회원·거래·설정을 처음 상태로 되돌립니다. 계속할까요?</p><div class="dialog-actions"><button class="btn danger" type="button" data-action="reset-confirm">초기화</button><button class="btn outline" type="button" data-action="close">취소</button></div>', 'narrow');
      break;
    case 'reset-confirm': await act('resetDemo'); ui = {}; refresh('데모 데이터를 초기화했습니다.'); break;
    case 'csv': {
      // 목록이 '더 보기'로 나뉘어 있으면 전체를 그린 뒤 내보낸다.
      let button = trigger;
      if (document.querySelector('[data-more]')) { ui.more = 'all'; render(true); button = document.querySelector(`[data-action="csv"][data-name="${CSS.escape(name ?? '')}"]`) ?? trigger; }
      downloadCsv(button.closest('[data-csv]') ?? button.closest('.dash-content')?.querySelector('[data-csv]') ?? document.querySelector('[data-csv]'), name ?? '내보내기');
      break;
    }
    case 'policy': dialog(value === 'privacy' ? '개인정보처리방침' : '이용약관', `<div class="legal-dialog">${legalBody(value, state.settings)}</div>`, 'wide'); break;
    case 'coupon-cancel':
      dialog('쿠폰 취소', `<p>쿠폰을 취소하고 사용한 포인트를 돌려받을까요? 취소한 쿠폰은 다시 사용할 수 없습니다.</p><div class="dialog-actions"><button class="btn danger" type="button" data-action="coupon-cancel-confirm" data-id="${id}">취소하고 환불받기</button><button class="btn outline" type="button" data-action="close">닫기</button></div>`, 'narrow');
      break;
    case 'coupon-cancel-confirm': { const row = await act('cancelCoupon', { id, reason: document.getElementById('reject-reason')?.value ?? '' }); refresh(row.status === 'pending' ? '공급사에 취소를 요청했습니다. 결과는 쿠폰함에서 확인하세요.' : viewer.role === 'admin' ? `주문을 취소하고 회원에게 ${format(row.points)} P를 환불했습니다.` : `쿠폰을 취소했어요. ${format(row.points)} P를 돌려드렸습니다.`); break; }
    case 'settle':
      dialog(`${id} 정산 확인`, `<form class="stack" data-form="settle" data-date="${id}"><p class="muted">자사 장부의 이 날짜 교환 차감 합계를 입력하세요. 스마일 포인트 집계: <b>${trigger.dataset.count}건 · ${format(Number(trigger.dataset.amount))} P</b></p>
        <div class="field-grid"><div><label for="st-count">건수</label><input id="st-count" name="count" type="number" min="0" value="${trigger.dataset.count}" required></div><div><label for="st-amount">차감 포인트 합계</label><input id="st-amount" name="amount" type="number" min="0" value="${trigger.dataset.amount}" required></div></div>
        <button class="btn primary" type="submit">확인 제출</button></form>`, 'narrow');
      break;
    case 'event-toggle': await act('setEventActive', { id, active: !!value }); refresh(value ? '이벤트를 시작했습니다.' : '이벤트를 중지했습니다.'); break;
    case 'test-webhook': await act('testWebhook'); refresh(live() ? '테스트 웹훅을 보냈습니다. 잠시 뒤 전송 결과가 표시됩니다.' : '데모 모드에서는 웹훅이 실제로 전송되지 않습니다. 서버를 실행해 주세요.'); if (live()) setTimeout(poll, 2500); break;
    case 'staff-status':
      if (value === 'suspended' && !(await askConfirm(`${state.accounts.find(a => a.id === id)?.name ?? '이 운영진'} 계정을 정지할까요? 정지하면 바로 로그아웃되고, 다시 활성화할 때까지 로그인할 수 없습니다.`, '계정 정지', 'danger'))) break;
      await act('setStaffStatus', { id, status: value }); refresh(value === 'active' ? '계정을 활성화했습니다.' : '계정을 정지했습니다.'); break;
    case 'reset-password':
      dialog('비밀번호 초기화', `<p>${escape(state.accounts.find(a => a.id === id)?.name ?? '')}님의 비밀번호를 임시 비밀번호로 바꿉니다.</p><div class="dialog-actions"><button class="btn danger" type="button" data-action="reset-password-confirm" data-id="${id}">초기화</button><button class="btn outline" type="button" data-action="close">취소</button></div>`, 'narrow');
      break;
    case 'reset-password-confirm': {
      const temp = await act('resetPassword', { id });
      render(true);
      dialog('임시 비밀번호', `<p class="muted">아래 비밀번호를 담당자에게 안전하게 전달하세요. 이 창을 닫으면 다시 볼 수 없습니다.</p><div class="code-box wide"><code>${escape(temp)}</code><button type="button" class="btn outline sm" data-action="copy" data-value="${escape(temp)}">${icon('copy', 16)}복사</button></div>`, 'narrow');
      break;
    }
    case 'close': modal.close(); break;
    case 'print': document.body.classList.add('printing-dialog'); window.print(); setTimeout(() => document.body.classList.remove('printing-dialog'), 500); break;
    case 'remove-photo': await act('setPhoto', { photo: '' }); refresh('프로필 사진을 삭제했어요. 다시 동물 캐릭터가 표시됩니다.'); break;
  }
}

document.addEventListener('click', event => {
  if (event.target === modal) modal.close();
  const skip = event.target.closest('.skip');
  if (skip) { event.preventDefault(); const main = document.getElementById('main'); main?.setAttribute('tabindex', '-1'); main?.focus(); return; }
  // 메뉴 링크를 누르거나 메뉴 바깥을 누르면 닫는다.
  if (document.body.classList.contains('menu-open') && (event.target.closest('#site-menu a, #dash-menu a') || !event.target.closest('#site-menu, #dash-menu, [data-action="site-menu"], [data-action="dash-menu"]'))) closeMenus();
  // 처리 중인 버튼은 다시 눌리지 않게 잠근다 (중복 요청 방지).
  const trigger = event.target.closest('[data-action]');
  if (trigger?.dataset.busy) return;
  // 오류는 한 곳에서 안내로 보여 준다 (finally를 따로 붙이면 같은 오류가 '처리되지 않은 오류'로 한 번 더 남는다).
  // 다른 탭·다른 운영진이 먼저 처리해 화면의 대상이 사라진 경우(자바스크립트 오류)는 영문 오류 대신 안내하고 최신 데이터로 다시 그린다.
  const task = onAction(event).catch(error => {
    if (!(error instanceof TypeError || error instanceof ReferenceError)) return notify(error.message, 'error');
    console.warn(error);
    notify('화면 정보가 최신이 아닙니다. 새로 불러왔으니 다시 시도해 주세요.', 'error');
    resync();
  });
  if (trigger && trigger.isConnected && !['close', 'ui', 'site-menu', 'dash-menu', 'slide', 'prev', 'next', 'category', 'qty', 'fill', 'template', 'toggle-password'].includes(trigger.dataset.action)) {
    trigger.dataset.busy = '1';
    trigger.setAttribute('aria-busy', 'true');
    task.finally(() => { delete trigger.dataset.busy; trigger.removeAttribute('aria-busy'); });
  }
});

// ───────── 입력 ─────────
let filterTimer;
document.addEventListener('input', event => {
  const input = event.target;
  if (input.closest('.dash-content form') && !input.matches('[data-ui], [data-filter]')) dirty = true;
  if (input.id === 'withdraw-amount') {
    const value = Math.max(0, Number(input.value) || 0);
    const fee = Math.round(value * Number(input.dataset.rate) / 100);
    document.getElementById('withdraw-fee').textContent = format(fee) + ' P';
    document.getElementById('withdraw-net').textContent = format(Math.max(0, value - fee)) + '원';
  }
  if (input.id === 'charge-amount') document.getElementById('charge-total').textContent = format(Math.max(0, Number(input.value) || 0)) + '원';
  if (input.id === 'call-amount') document.getElementById('call-net').textContent = format(Math.max(0, Math.floor((Number(input.value) || 0) * (1000 - Math.round(Number(input.dataset.fee) * 10)) / 1000))) + ' P';
  if (input.id === 'simulate-amount') document.getElementById('simulate-net').textContent = format(Math.floor(Number(input.value) / Number(input.dataset.divisor))) + ' P';
  if (input.id === 'confirm-amount') { const left = document.getElementById('confirm-left'); left.textContent = format(Math.max(0, Number(left.dataset.held) - (Number(input.value) || 0))) + ' P'; }
  if (input.id === 'exchange-amount') document.getElementById('exchange-net').textContent = format(Math.floor(Number(input.value) / Number(input.dataset.divisor))) + ' P';
  if (input.id === 'qty') document.getElementById('qty-total').textContent = format(Math.min(5, Math.max(1, Number(input.value) || 1)) * Number(input.dataset.cost)) + ' P';
  if (input.dataset.filter === 'product') {
    const wrap = input.closest('.shop-tools');
    wrap.nextElementSibling.innerHTML = filteredProducts(state, wrap.querySelector('.filter.active')?.dataset.value ?? '전체', input.value);
  }
  if (input.dataset.ui && input.type === 'search') { clearTimeout(filterTimer); filterTimer = setTimeout(() => { ui[input.dataset.ui] = input.value; render(true); }, 250); }
  if (input.id === 'su-pw') {
    const v = input.value;
    const score = [v.length >= 8, /[a-z]/i.test(v) && /\d/.test(v), /[^a-z0-9]/i.test(v), v.length >= 12].filter(Boolean).length;
    const meter = document.querySelector('[data-meter]');
    meter.dataset.score = v ? score : '';
    meter.querySelector('span').textContent = v ? ['매우 약함', '약함', '보통', '안전', '매우 안전'][score] : '비밀번호 안전도';
  }
});

document.addEventListener('change', async event => {
  const field = event.target;
  if (field.dataset.ui && field.tagName === 'SELECT') { ui[field.dataset.ui] = field.value; render(true); return; }
  if (field.matches('[data-select-all]')) { for (const box of field.closest('[data-bulk]').querySelectorAll('[data-select]')) box.checked = field.checked; }
  if (field.matches('[data-select], [data-select-all]')) {
    const scope = field.closest('[data-bulk]');
    scope.querySelector('[data-selected-count]').textContent = scope.querySelectorAll('[data-select]:checked').length + '건 선택';
  }
  if (field.matches('[data-check-all]')) for (const box of field.closest('fieldset').querySelectorAll('[data-term]')) box.checked = field.checked;
  if (field.matches('[data-term]')) { const set = field.closest('fieldset'); set.querySelector('[data-check-all]').checked = [...set.querySelectorAll('[data-term]')].every(box => box.checked); }
  if (field.matches('[data-autosubmit]')) field.form.requestSubmit();
  if (field.matches('[data-toggle-partner]')) field.form.querySelector('[data-partner-field]').hidden = field.value !== 'partner';
  if (field.id !== 'profile-photo' || !field.files?.[0] || !me()) return;
  const viewerId = me().id;
  try {
    const photo = await profilePhoto(field.files[0]);
    await act('setPhoto', { photo });
    refresh('프로필 사진을 저장했어요.');
  } catch (error) { notify(error.message, 'error'); }
  finally { field.value = ''; }
});

// ───────── 폼 제출 ─────────
document.addEventListener('submit', async event => {
  const form = event.target;
  const kind = form.dataset.form;
  if (!kind) return;
  event.preventDefault();
  // 제출 중에는 같은 폼을 다시 보내지 않는다 (더블클릭·엔터 연타로 인한 중복 처리 방지).
  if (form.dataset.busy) return;
  form.dataset.busy = '1';
  const submits = [...form.querySelectorAll('button[type=submit], button:not([type])')];
  for (const button of submits) button.disabled = true;
  try { await submitForm(form, kind); }
  finally {
    delete form.dataset.busy;
    for (const button of submits) button.disabled = false;
  }
});

async function submitForm(form, kind) {
  const data = Object.fromEntries(new FormData(form));
  const checked = name => form.elements[name]?.checked ?? false;
  const viewer = me();
  const amount = Number(data.amount);
  try {
    switch (kind) {
      case 'login': {
        try {
          const account = await act('login', { email: data.email, password: data.password, otp: data.otp ?? '', remember: checked('remember') });
          afterLogin(account, `${account.name}님, 환영합니다!`);
        } catch (error) {
          const box = form.querySelector('[data-otp]');
          if (error.need === 'otp' && box) {
            const first = box.hidden;
            box.hidden = false;
            box.querySelector('input').focus();
            if (first && !data.otp) { notify('2단계 인증 코드를 입력해 주세요.'); break; }
          }
          throw error;
        }
        break;
      }
      case 'signup': {
        const account = await act('signup', { ...data, terms: checked('terms'), privacy: checked('privacy'), age: checked('age'), marketing: checked('marketing') });
        const bonus = state.settings.signupBonus + (data.referral ? state.settings.referralBonus : 0);
        afterLogin(account, bonus ? `가입을 축하해요! ${bonusWhen(state.settings)} ${format(bonus)} P를 드려요. 🎉` : '가입을 축하해요! 🎉');
        break;
      }
      case 'social-demo': {
        const provider = form.dataset.id;
        const account = await act('socialDemo', { provider, terms: checked('terms'), privacy: checked('privacy'), age: checked('age'), marketing: checked('marketing') });
        afterLogin(account, `${providers[provider].name} 계정으로 로그인했습니다.`);
        break;
      }
      case 'social-terms': {
        const account = await act('socialComplete', { token: form.dataset.token, terms: checked('terms'), privacy: checked('privacy'), age: checked('age'), marketing: checked('marketing') });
        afterLogin(account, '가입을 환영합니다! 🎉');
        break;
      }
      case 'find': {
        const sent = await act('requestReset', { email: data.email });
        const link = sent?.link ?? (sent?.token ? `${location.origin}${location.pathname}#reset/${sent.token}` : '');
        if (link) dialog('재설정 링크 (데모)', `<p class="muted">데모 환경이라 메일 대신 링크를 바로 보여 드립니다. 운영 환경에서는 가입한 이메일로 발송됩니다.</p><a class="btn primary block" href="${escape(link.slice(link.indexOf('#')))}" data-action="close">비밀번호 재설정하러 가기</a>`, 'narrow');
        else { if (modal.open) modal.close(); notify('입력한 이메일이 가입되어 있다면 재설정 안내를 보냈습니다. 메일함을 확인해 주세요.'); }
        break;
      }
      case 'reset':
        if (data.password !== data.confirm) throw new Error('비밀번호 확인이 일치하지 않습니다.');
        await act('resetWithToken', { token: form.dataset.token, password: data.password });
        location.hash = 'login';
        notify('비밀번호를 바꿨습니다. 새 비밀번호로 로그인해 주세요.');
        break;
      case 'settle': { const r = await act('confirmSettlement', { date: form.dataset.date, count: Number(data.count), amount: Number(data.amount) }); refresh(r.status === 'match' ? '스마일 포인트 집계와 일치합니다.' : `집계와 ${format(Math.abs(r.diff))} P 차이가 있어 운영팀에 알렸습니다.`, r.status === 'match' ? '' : 'error'); break; }
      case 'event-create': await act('createEvent', { ...data, firstOnly: checked('firstOnly') }); refresh('이벤트를 등록했습니다.'); break;
      case 'exchange': await act('exchange', { partnerId: form.dataset.id, amount }); refresh('교환을 신청했습니다. 승인되면 알림으로 알려 드릴게요.'); break;
      case 'confirm': { const done = await act('requestConfirm', { partnerId: form.dataset.id, amount }); refresh(done.status === 'approved' ? `${format(done.points)} P가 확정되었어요. 이제 출금·쇼핑에 사용할 수 있습니다.` : `${format(done.points)} P 확정을 요청했어요. 웹하드가 승인하면 바로 사용할 수 있어요.`); followConfirms(); break; }
      case 'simulate': { const row = await act('simulateTransfer', { partnerId: form.dataset.id, amount }); refresh(`${format(row.points)} P가 미확정 포인트로 넘어왔어요. [포인트 확정]을 눌러 사용하세요.`); break; }
      case 'charge': {
        const row = await act('charge', { amount, method: data.method });
        if (row?.pgCheckout) { await openPgCheckout(row.pgCheckout); break; }
        form.reset(); refresh(row?.status === 'complete' ? `${format(row.points)} P를 충전했어요. 쿠폰·상품권 구매에 사용할 수 있습니다.` : '결제를 진행해 주세요.'); break;
      }
      case 'statement-paid': await act('markStatementPaid', { id: form.dataset.id, amount: Number(data.amount), memo: data.memo }); refresh('입금 확인으로 처리했습니다. 웹하드에 알렸어요.'); break;
      case 'statement-cancel': await act('cancelStatement', { id: form.dataset.id, reason: data.reason }); refresh('정산서를 취소했습니다.'); break;
      case 'statement-dispute': await act('disputeStatement', { id: form.dataset.id, message: data.message }); refresh('이의를 제기했습니다. 운영팀이 확인 후 연락드립니다.'); break;
      case 'memo': { await act('addMemo', { userId: form.dataset.id, text: data.text }); render(true); dialog('회원 상세', memberDetail(state, me(), form.dataset.id), 'wide'); notify('메모를 추가했습니다.'); break; }
      case 'confirm-reject': await act('rejectConfirm', { id: form.dataset.id, reason: data.reason }); refresh('확정 요청을 거절했습니다. 포인트는 회원의 미확정으로 돌아갔어요.'); break;
      case 'partner-transfer': { const r = await act('partnerTransfer', { transferId: data.transferId, member: data.member, source: Number(data.source), points: Number(data.points) }); form.reset(); refresh(r.duplicate ? '이미 등록된 거래번호입니다. 다시 적립하지 않았어요.' : '전환을 등록했습니다. 회원에게 미확정 포인트로 적립되었어요.'); break; }
      case 'probe': {
        const box = document.getElementById('probe-result');
        if (box) box.innerHTML = '<p class="muted small">웹하드를 부르는 중입니다…</p>';
        try {
          const result = await act('probePartner', { partnerId: form.dataset.id, loginId: data.loginId, password: data.password });
          // 창을 닫지 않고 결과를 그 자리에 보여 준다 (설정을 고친 뒤 바로 다시 실행할 수 있게).
          const target = document.getElementById('probe-result');
          if (target) target.innerHTML = probeResult(result);
          const field = modal.querySelector('#probe-pw');
          if (field) field.value = '';
        } catch (error) { if (box?.isConnected) box.innerHTML = ''; throw error; }
        break;
      }
      case 'call-link': {
        const link = await act('callLink', { partnerId: form.dataset.id, loginId: data.loginId, password: data.password });
        const partner = state.partners.find(p => p.id === form.dataset.id);
        refresh(`연결 완료!${link?.balance === null || link?.balance === undefined ? '' : ` ${partner?.name ?? '웹하드'} 보유 ${format(link.balance)} P를 확인했어요.`} [전환 신청]으로 포인트를 넘겨받으세요.`);
        break;
      }
      case 'call-exchange': {
        const row = await act('callExchange', { partnerId: form.dataset.id, amount, password: data.password });
        if (row?.pending) { refresh(row.message, 'error'); break; }
        refresh(`${format(row.points)} P가 미확정 포인트로 넘어왔어요. [포인트 확정]을 눌러 사용하세요.`);
        break;
      }
      case 'member-fees': { await act('setMemberFees', { userId: form.dataset.id, withdraw: data.withdraw ?? '', gift: data.gift ?? '' }); render(true); dialog('회원 상세', memberDetail(state, me(), form.dataset.id), 'wide'); notify('개별 수수료를 저장했습니다. 비운 항목은 전체 설정을 따릅니다.'); break; }
      case 'link': { const sent = await act('linkPartner', { partnerId: form.dataset.id, loginId: data.loginId }); refresh(); linkVerifyDialog(form.dataset.id, sent?.code ?? ''); notify('인증번호를 보냈습니다. 웹하드에서 확인해 주세요.'); break; }
      case 'link-confirm': { const link = await act('confirmLink', { partnerId: form.dataset.id, code: data.code }); const partner = state.partners.find(p => p.id === form.dataset.id); refresh(partner?.flow !== 'pull' ? `연결 완료! 이제 ${partner?.name ?? '웹하드'}에서 스마일 포인트로 전환을 신청하면 미확정 포인트로 들어와요.` : link.balance === null ? '연결 완료! 교환 가능 포인트는 제휴사 승인 시 확인합니다.' : `연결 완료! 교환 가능 ${format(link.balance)} P를 불러왔어요.`); break; }
      case 'withdrawal': { const row = await act('withdraw', { amount }); refresh(row?.status === 'processing' ? '출금을 신청했습니다. 바로 계좌 이체를 요청했어요.' : state.settings.payoutMode === 'api' ? '출금을 신청했습니다. 승인되면 등록 계좌로 자동 이체됩니다.' : '출금을 신청했습니다. 승인 후 다음 영업일에 입금됩니다.'); if (row?.status === 'processing') followPayouts(); break; }
      case 'bank': { const sent = await act('setBank', data); delete ui.bankEdit; refresh(sent?.code ? `데모: 1원 입금자명은 '스마일${sent.code}'입니다. 숫자 4자리를 입력하세요.` : sent?.delayed ? '1원 송금이 지연되고 있어요. 운영팀이 명의를 확인한 뒤 승인하면 알려 드릴게요.' : '1원을 보냈습니다. 입금자명의 숫자 4자리를 입력해 주세요.'); break; }
      case 'bank-confirm': await act('confirmBank', { code: data.code }); refresh('계좌 인증이 완료되었습니다.'); break;
      case 'totp-enable': await act('enableTotp', { code: data.code }); refresh('2단계 인증을 켰습니다. 다음 로그인부터 코드를 입력합니다.'); break;
      case 'totp-disable': await act('disableTotp', { code: data.code }); refresh('2단계 인증을 껐습니다.'); break;
      case 'delete-account': { const done = await act('deleteAccount', { password: data.password, confirm: data.confirm }); ui = {}; go('#home'); notify(done?.left ? `탈퇴가 완료되었습니다. 남은 ${format(done.left)} P는 소멸되었습니다.` : '탈퇴가 완료되었습니다. 그동안 이용해 주셔서 감사합니다.'); break; }
      case 'purchase': { const rows = await act('order', { productId: form.dataset.id, quantity: Number(data.qty) }); go('#app/user/coupons'); notify(rows.some(row => row.status === 'pending') ? '주문이 접수되었습니다. 쿠폰함에서 발행 상태를 확인하세요.' : `쿠폰 ${rows.length}장을 발급했어요. 쿠폰함에서 확인하세요.`); break; }
      case 'gift': { const sent = await act('gift', { email: data.email, amount, message: data.message }); form.reset(); refresh(sent?.fee ? `${format(amount)} P를 선물했어요. 수수료 ${format(sent.fee)} P를 뺀 ${format(amount - sent.fee)} P가 전달됩니다. 🎁` : `${format(amount)} P를 선물했어요. 🎁`); break; }
      case 'ticket': await act('openTicket', data); refresh('문의를 등록했습니다. 답변이 등록되면 알려 드릴게요.'); break;
      case 'reply': await act('replyTicket', { id: form.dataset.id, reply: data.reply }); refresh('답변을 등록했습니다.'); break;
      case 'profile': await act('updateProfile', { name: data.name, phone: data.phone }); refresh('프로필을 저장했습니다.'); break;
      case 'notify': dirty = false; try { await act('updateProfile', { notify: { email: checked('email'), sms: checked('sms'), alimtalk: checked('alimtalk'), marketing: checked('marketing') } }); } catch (error) { render(true); throw error; } // 저장하지 못했으면 스위치를 원래대로 되돌려 보여 준다
        notify('알림 설정을 저장했습니다.'); break;
      case 'password': await act('changePassword', { before: data.before, after: data.after }); form.reset(); dirty = false; notify('비밀번호를 변경했습니다.'); break;
      case 'adjust': await act('adjust', { userId: form.dataset.id, amount, reason: data.reason }); refresh('포인트를 조정했습니다.'); break;
      case 'partner': {
        // 연동 방식과 연동 규격은 짝이 맞아야 저장된다: '웹하드 호출'로 바꾸면 호출 방식 규격으로, 다른 방식으로 바꾸면 표준 규격으로 함께 바꾼다.
        const specs = state.server?.adapters ?? [];
        const picked = specs.find(item => item.id === data.adapter);
        if (form.elements.adapter && data.flow === 'call' && !picked?.call) data.adapter = specs.find(item => item.call)?.id ?? data.adapter;
        if (form.elements.adapter && data.flow !== 'call' && picked?.call) data.adapter = 'standard';
        await act('updatePartner', { partnerId: form.dataset.id, divisor: Number(data.divisor), min: Number(data.min), dailyLimit: Number(data.dailyLimit), reviewOver: Number(data.reviewOver), creditLimit: Number(data.creditLimit ?? 0), ip: data.ip ?? '', active: checked('active'), signedRequests: checked('signedRequests'), flow: data.flow, settleCycle: data.settleCycle, settleDue: data.settleDue, webhook: data.webhook ?? '', instantReply: checked('instantReply'), callUrl: data.callUrl ?? '', autoApprove: checked('autoApprove'), ...(data.feeRate !== undefined && data.feeRate !== '' ? { feeRate: Number(data.feeRate) } : {}), ...(form.elements.adapter ? { adapter: data.adapter } : {}), ...(form.elements.demoAutoApprove ? { demoAutoApprove: checked('demoAutoApprove') } : {}) }); refresh('제휴사 정책을 저장했습니다.'); break;
      }
      case 'product-edit': await act('updateProduct', { productId: form.dataset.id, cost: Number(data.cost), stock: Number(data.stock), supplyPrice: data.supplyPrice, sku: data.sku ?? '', active: checked('active') }); refresh('상품을 저장했습니다.'); break;
      case 'settings': await act('updateSettings', { ...Object.fromEntries(Object.entries(data).filter(([key]) => !/^(biz|legal)-/.test(key))),
        business: Object.fromEntries(Object.keys(S.businessFields).map(key => [key, data['biz-' + key] ?? ''])), legal: { effective: data['legal-effective'] ?? '', final: checked('legal-final') }, maintenance: checked('maintenance'), gradeFeeDiscount: checked('gradeFeeDiscount'), chargeEnabled: checked('chargeEnabled'), ...(form.elements.rewardCashout ? { rewardCashout: checked('rewardCashout') } : {}), ...(form.elements.requireStaffTotp ? { requireStaffTotp: checked('requireStaffTotp') } : {}) }); refresh('운영 설정을 저장했습니다.'); break;
      case 'announce': await act('addAnnouncement', { title: data.title, body: data.body, pinned: checked('pinned') }); refresh('공지를 등록했습니다.'); break;
      case 'webhook': await act('setWebhook', { url: data.url }); refresh('웹훅 주소를 저장했습니다.'); break;
      case 'partner-create': await act('createPartner', data); refresh('제휴사를 등록했습니다. 연동 확인 후 운영을 켜 주세요.'); break;
      case 'product-create': await act('createProduct', data); refresh('상품을 등록했습니다.'); break;
      case 'staff-create': await act('createStaff', data); refresh('운영진 계정을 만들었습니다.'); break;
      case 'bulk-reject': { const done = await act('bulkReview', { ids: form.dataset.ids.split(','), status: 'rejected', reason: data.reason }); refresh(`${done}건을 반려했습니다.`); break; }
    }
  } catch (error) { notify(error.message, 'error'); }
}

async function profilePhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) throw new Error('8MB 이하의 JPG, PNG 또는 WebP 사진을 선택해 주세요.');
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error('사진을 읽을 수 없습니다. 다른 파일을 선택해 주세요.'); }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 320;
    const size = Math.min(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, 320, 320);
    return canvas.toDataURL('image/jpeg', 0.88);
  } finally { bitmap.close(); }
}

let touchStart;
app.addEventListener('touchstart', event => { touchStart = event.target.closest('#hero') ? event.touches[0].clientX : undefined; }, { passive: true });
app.addEventListener('touchend', event => {
  if (touchStart === undefined) return;
  const delta = event.changedTouches[0].clientX - touchStart;
  if (Math.abs(delta) > 65) { slide(slideIndex + (delta < 0 ? 1 : -1)); startSlides(); }
  touchStart = undefined;
}, { passive: true });

// 화면은 즉시 바꾸고, 서버 모드면 최신 데이터를 받아 달라진 경우에만 다시 그린다.
let navSeq = 0;
// 서버의 최신 데이터를 받아 다시 그린다 (실패하면 지금 화면 그대로).
async function resync() {
  if (!live()) { render(true); return; }
  try { state = withServer((await api('./api/state')).state); } catch {}
  if (modal.open) modal.close();
  render(true);
}
window.addEventListener('hashchange', async () => {
  if (!state) return;
  if (modal.open) modal.close();
  closeMenus();
  dirty = false;
  // 다른 탭에서 로그인한 뒤 이 탭에서 대시보드로 옮겨 온 경우: 로그인 화면으로 보내기 전에 서버의 로그인 상태를 먼저 확인한다.
  if (live() && !me() && getRoute().view === 'dashboard') { try { state = withServer((await api('./api/state')).state); } catch {} }
  render();
  if (!live()) return;
  const seq = ++navSeq;
  try {
    const next = withServer((await api('./api/state')).state);
    if (seq !== navSeq) return;
    const changed = JSON.stringify({ ...next, server: 0 }) !== JSON.stringify({ ...state, server: 0 });
    state = next;
    if (changed && !busy()) render(true);
  } catch {}
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.body.classList.contains('menu-open')) closeMenus();
});
function closeMenus() {
  document.body.classList.remove('menu-open');
  for (const menu of document.querySelectorAll('#site-menu.open, #dash-menu.open')) menu.classList.remove('open');
  for (const toggle of document.querySelectorAll('[data-action="site-menu"], [data-action="dash-menu"]')) toggle.setAttribute('aria-expanded', 'false');
}
window.addEventListener('storage', event => {
  if (staticPreview && state && (event.key === S.storageKey || event.key === null)) { state = withServer(S.load()); if (modal.open) modal.close(); render(true); }
});
boot();
