import { escape, icon, roles } from '../catalog.js';
import { linkRequests, notificationsFor } from '../state.js';
import { adminDescriptions, adminMenu, adminPage } from './admin.js?v=integrations-1201';
import { partnerDescriptions, partnerMenu, partnerPage } from './partner.js?v=integrations-1201';
import { avatar, brand, setPaging } from './ui.js?v=integrations-1201';
import { profilePage, supportPage, userDescriptions, userMenu, userPage } from './user.js?v=integrations-1201';

export const menus = { user: userMenu, partner: partnerMenu, admin: adminMenu };
const descriptions = { user: userDescriptions, partner: partnerDescriptions, admin: adminDescriptions };
export const pages = role => [...menus[role].flatMap(([, items]) => items), ['profile', 'user', role === 'partner' ? '담당자 프로필' : '내 프로필']];
export const pageTitle = (role, page) => pages(role).find(([id]) => id === page)?.[2] ?? '';

function badges(state, me) {
  const pending = state.transactions.filter(row => row.status === 'pending');
  const asks = (state.confirmations ?? []).filter(item => item.status === 'pending');
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const statements = (state.statements ?? []).filter(item => item.status === 'issued');
  if (me.role === 'admin') return { statements: statements.filter(item => item.due < today || item.dispute).length, requests: pending.filter(r => r.type === 'exchange').length + asks.length, payouts: pending.filter(r => r.type === 'withdrawal').length + state.transactions.filter(r => r.type === 'withdrawal' && r.status === 'processing' && r.payout?.status === 'failed').length, support: state.tickets.filter(t => t.status === 'open').length, members: state.accounts.filter(a => a.bankRequest).length };
  if (me.role === 'partner') return { statements: statements.filter(item => item.partner === me.partnerId && !item.ack && !item.dispute).length, confirms: asks.filter(item => item.partner === me.partnerId).length, requests: pending.filter(r => r.type === 'exchange' && r.partner === me.partnerId && !r.partnerApproved).length + (state.linkRequests ?? linkRequests(state, me.partnerId)).length };
  const now = new Date().toISOString();
  return { exchange: state.transactions.filter(r => r.userId === me.id && r.type === 'exchange' && r.status === 'held').length, coupons: state.transactions.filter(r => r.userId === me.id && r.type === 'coupon' && r.status === 'complete' && !r.coupon?.used && r.coupon?.expires > now).length, support: state.tickets.filter(t => t.userId === me.id && t.status === 'answered' && !t.seen).length, alerts: notificationsFor(state, me).filter(item => !item.read).length };
}

export function dashboard(state, me, page, ui) {
  const role = me.role;
  const count = badges(state, me);
  const unread = notificationsFor(state, me).filter(item => !item.read).length;
  const partner = role === 'partner' ? state.partners.find(p => p.id === me.partnerId) : null;
  setPaging(ui);
  const body = role === 'user' ? userPage(state, me, page, ui)
    : role === 'partner' ? partnerPage(state, me, page, ui, profilePage)
    : adminPage(state, me, page, ui, { profilePage, supportPage });
  return `<div class="dash dash-${role}">
    <aside class="sidebar" id="dash-menu"><div class="sidebar-top">${brand()}<span class="role-label">${icon(roles[role].icon, 15)} ${roles[role].name}${partner ? ' · ' + escape(partner.name) : ''}</span></div>
      <nav aria-label="대시보드 메뉴">${menus[role].map(([group, items]) => `<p class="nav-group">${group}</p>${items.map(([id, glyph, label]) => `<a href="#app/${role}/${id}" ${id === page ? 'aria-current="page"' : ''}>${icon(glyph, 19)}<span>${label}</span>${count[id] ? `<b class="badge">${count[id]}</b>` : ''}</a>`).join('')}`).join('')}</nav>
      <div class="side-foot"><a href="#home" class="home-link">${icon('external', 19)} 메인으로</a>
        <a class="side-profile" href="#app/${role}/profile" ${page === 'profile' ? 'aria-current="page"' : ''}>${avatar(me, 'sm')}<span><strong>${escape(me.name)}</strong><small>${escape(me.email)}</small></span>${icon('chevron', 15)}</a></div>
    </aside>
    <div class="dash-main"><header class="dash-header">
      <div><button type="button" class="icon-btn dash-toggle" data-action="dash-menu" aria-label="대시보드 메뉴" aria-controls="dash-menu" aria-expanded="false">${icon('menu')}</button>
      <span class="mode-badge ${state.server?.mode === 'server' ? 'live' : ''}" title="${state.server?.mode === 'server' ? '서버에 저장됩니다' : '이 브라우저에만 저장됩니다'}"><i></i>${state.server?.mode === 'server' ? '서버 연결' : '데모 모드'}</span>
      <nav class="crumbs" aria-label="현재 위치"><span>${roles[role].name}</span>${icon('chevron', 14)}<strong>${pageTitle(role, page)}</strong></nav></div>
      <div class="dash-tools">
        <button type="button" class="icon-btn bell" data-action="notifications" aria-label="알림 ${unread}건">${icon('bell', 21)}${unread ? `<b>${unread > 9 ? '9+' : unread}</b>` : ''}</button>
        <a class="dash-profile" href="#app/${role}/profile">${avatar(me)}<span>${escape(me.name)}<small>${roles[role].name}</small></span></a>
        <button type="button" class="icon-btn" data-action="logout" aria-label="로그아웃" title="로그아웃">${icon('logout', 20)}</button>
      </div>
    </header><main id="main" class="dash-content">
      ${role !== 'user' && state.server?.demo === false && !me.totp && state.settings?.requireStaffTotp !== false ? `<div class="notice-bar warn">${icon('shield', 18)}<span><b>2단계 인증이 필요합니다</b> 운영 모드에서는 운영진 계정의 2단계 인증이 필수입니다. 인증을 켜기 전에는 조회만 할 수 있어요.</span><a class="btn primary sm" href="#app/${role}/profile">인증 설정하기</a></div>` : ''}
      ${state.settings?.maintenance ? `<div class="notice-bar warn">${icon('alert', 18)}<span><b>서비스 점검 중</b> ${role === 'user' ? '교환·출금·구매·선물·출석·계좌 등록은 점검이 끝난 뒤 이용할 수 있습니다.' : role === 'admin' ? '사용자의 거래 기능이 막혀 있습니다. 운영 설정에서 점검 모드를 끌 수 있습니다.' : '사용자의 신규 교환 신청이 일시 중지되었습니다.'}</span></div>` : ''}
      ${page === 'overview' ? '' : `<div class="dash-title"><h1>${pageTitle(role, page)}</h1><p>${descriptions[role][page] ?? ''}</p></div>`}
      ${body}
    </main>${tabbar(role, page, count)}</div>
  </div>`;
}
// 모바일 하단 탭: 자주 쓰는 화면 4개 + 전체 메뉴(더보기). 760px 이하에서만 보인다.
const tabs = {
  user: [['overview', 'home', '지갑'], ['exchange', 'exchange', '교환'], ['withdrawal', 'bank', '출금'], ['shop', 'shop', '쇼핑']],
  partner: [['overview', 'home', '개요'], ['confirms', 'check', '확정'], ['statements', 'file', '정산서'], ['integration', 'link', '연동']],
  admin: [['overview', 'home', '개요'], ['requests', 'exchange', '심사'], ['payouts', 'bank', '출금'], ['members', 'users', '회원']],
};
function tabbar(role, page, count) {
  const items = (tabs[role] ?? []).filter(([id]) => pages(role).some(([pid]) => pid === id));
  return `<nav class="tabbar" aria-label="빠른 메뉴">${items.map(([id, glyph, label]) => `<a href="#app/${role}/${id}" ${id === page ? 'aria-current="page"' : ''}>${icon(glyph, 21)}<span>${label}</span>${count[id] ? `<b class="badge">${count[id] > 9 ? '9+' : count[id]}</b>` : ''}</a>`).join('')}
    <button type="button" data-action="dash-menu" aria-controls="dash-menu" aria-expanded="false">${icon('menu', 21)}<span>더보기</span></button></nav>`;
}
