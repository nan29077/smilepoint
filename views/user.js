import { animals, banks, bonusWhen, config, escape, faqFor, format, grades, icon, providers, ticketCategories } from '../catalog.js';
import { usableCoupon, activeEvents, balances, callPoints, chargedToday, chargeMethods, confirmingFor, direction, feePercent, feeRateFor, giftFeeRateFor, grade, loginMethodName, maskIp, memberFee, kstDay, notificationsFor, partnerAvailable, percent, series, streak, types, unconfirmedFor, visibleTransactions, withdrawnToday } from '../state.js';
import { action, animalIndex, announcementList, avatar, barChart, barcode, blank, button, donut, exchangeFlow, faqList, maskAccount, metric, money, panel, pill, productCard, productCards, productName, progress, providerName, showDate, shownEmail, showTime, table, transactionLabel, trend, withdrawalFlow } from './ui.js?v=r2701010039';

export const userMenu = [
  ['개인', [['overview', 'home', '내 지갑'], ['exchange', 'exchange', '포인트 교환·확정'], ['withdrawal', 'bank', '계좌 출금'], ['charge', 'card', '포인트 충전'], ['shop', 'shop', '포인트 쇼핑'], ['coupons', 'ticket', '쿠폰함']]],
  ['혜택', [['attendance', 'calendar', '출석체크'], ['gift', 'send', '포인트 선물'], ['benefits', 'trophy', '등급·이벤트']]],
  ['내 정보', [['activity', 'file', '거래 내역'], ['alerts', 'bell', '알림'], ['support', 'help', '고객센터']]],
];
export const userDescriptions = {
  exchange: '웹하드에서 넘어온 포인트를 확정해 사용 가능 포인트로 바꾸세요. 웹하드 계정 연결도 여기서 관리합니다.',
  charge: '신용카드 등으로 포인트를 충전해 쿠폰·상품권 구매에 사용하세요. 충전한 포인트는 현금으로 출금할 수 없습니다.',
  withdrawal: '본인 명의 계좌로 포인트를 출금하세요. 신청부터 입금까지 진행 상황을 바로 확인할 수 있습니다.',
  benefits: '회원 등급별 혜택과 진행 중인 이벤트, 포인트를 모으는 방법을 확인하세요.',
  alerts: '교환 승인, 출금 입금, 문의 답변 등 내 계정의 알림을 모아 보세요.',
  shop: '보유한 포인트로 모바일 쿠폰을 구매하세요.',
  coupons: '구매한 모바일 쿠폰의 바코드와 유효기간을 확인하세요.',
  attendance: '하루 한 번 출석하고 포인트를 받으세요. 7일 연속 출석하면 보너스!',
  gift: '친구나 가족에게 포인트를 선물하고, 추천 코드로 함께 혜택을 받으세요.',
  activity: '교환, 출금, 구매, 적립 내역을 기간과 유형별로 확인하세요.',
  support: '궁금한 점을 문의하고 답변을 확인하세요.',
  profile: '프로필 사진, 연락처와 알림 설정을 관리하세요.',
};

// 연결 방식 안내: 인증번호 방식 웹하드와 아이디·비밀번호 방식(호출 방식) 웹하드가 섞여 있을 수 있다.
const unlinkedNote = state => {
  const call = state.partners.some(item => item.flow === 'call');
  const code = state.partners.some(item => item.flow !== 'call');
  return `<p class="muted small">${code ? '웹하드 아이디를 입력하면 해당 웹하드로 인증번호가 전송됩니다. 웹하드에서 받은 번호를 입력해야 연결이 완료되고, 연결된 계정으로만 웹하드 포인트를 넘겨받을 수 있습니다.' : ''}${call ? `${code ? ' ' : ''}아이디·비밀번호로 연결하는 웹하드는 입력한 정보를 그 웹하드에서 바로 확인하며, <b>비밀번호는 저장하지 않고</b> 확인·전환 신청 때마다 암호화해 전달합니다.` : ''}</p>`;
};
const demoMode = state => state.server?.demo !== false;
// 운영 모드에서 쿠폰 공급사 연동 전이면 구매를 막는다 (서버도 같은 기준으로 막음)
export const shopLocked = (state, productId) => !demoMode(state) && (!state.server?.coupon || (productId && !state.server?.couponProducts?.includes(productId)));

function partnerExchangeCards(state, me) {
  const demo = demoMode(state);
  return `<div class="card-grid partner-grid four">${state.partners.map(item => {
    const link = me.links[item.id];
    const verified = !!link?.verified;
    const waiting = link && !verified;
    const push = item.flow !== 'pull';
    const call = item.flow === 'call'; // 호출 방식: 아이디·비밀번호로 연결하고 이 화면에서 전환을 신청한다
    const checking = call && (state.callAttempts ?? []).some(entry => entry.partner === item.id && entry.userId === me.id);
    const available = partnerAvailable(state, me.id, item.id);
    const held = unconfirmedFor(state, me.id, item.id);
    const confirming = confirmingFor(state, me.id, item.id);
    const status = checking ? pill('결과 확인 중', 'pending') : verified ? (held ? pill('미확정 ' + format(held) + ' P', 'pending') : pill('연결됨', 'complete')) : waiting ? pill('인증 대기', 'pending') : pill(item.active ? '미연결' : '일시 중지');
    const confirmBtn = held ? action('포인트 확정', 'confirm', `data-id="${item.id}"`, 'btn primary sm', 'check') : '';
    const actions = !item.active ? '<span class="muted small">점검 중입니다</span>'
      : call ? (verified
        ? confirmBtn + action('전환 신청', 'call-exchange', `data-id="${item.id}" ${checking ? 'disabled' : ''}`, held ? 'btn outline sm' : 'btn primary sm', 'exchange') + action('연결 해제', 'unlink', `data-id="${item.id}"`, 'text-btn')
        : action('계정 연결', 'call-link', `data-id="${item.id}"`, 'btn outline sm', 'link'))
      : verified ? (push
        ? confirmBtn + (demo ? action('전환 신청(데모)', 'simulate', `data-id="${item.id}" ${available !== null && available < item.min ? 'disabled' : ''}`, held ? 'btn outline sm' : 'btn primary sm', 'exchange') : '') + action('연결 해제', 'unlink', `data-id="${item.id}"`, 'text-btn')
        : action('교환하기', 'exchange', `data-id="${item.id}" ${available !== null && available < item.min ? 'disabled' : ''}`, 'btn primary sm', 'exchange') + action('연결 해제', 'unlink', `data-id="${item.id}"`, 'text-btn'))
      : waiting ? action('인증번호 입력', 'link-verify', `data-id="${item.id}"`, 'btn primary sm', 'key') + action('취소', 'unlink-confirm', `data-id="${item.id}"`, 'text-btn')
      : action('계정 연결', 'link', `data-id="${item.id}"`, 'btn outline sm', 'link');
    const facts = call
      ? `<div><dt>미확정</dt><dd>${verified ? format(held) + ' P' : '—'}</dd></div><div><dt>승인 대기</dt><dd>${verified ? format(confirming) + ' P' : '—'}</dd></div><div><dt>전환 수수료</dt><dd>${feePercent(item)}%</dd></div><div><dt>최소 신청</dt><dd>${format(item.min)} P</dd></div>${verified && available !== null ? `<div><dt>웹하드 보유${demo ? '(데모)' : ' · 최근 조회'}</dt><dd>${format(available)} P</dd></div>` : ''}`
      : push
      ? `<div><dt>미확정</dt><dd>${verified ? format(held) + ' P' : '—'}</dd></div><div><dt>승인 대기</dt><dd>${verified ? format(confirming) + ' P' : '—'}</dd></div><div><dt>전환 수수료</dt><dd>${feePercent(item)}%</dd></div>${demo && verified && available !== null ? `<div><dt>웹하드 보유(데모)</dt><dd>${format(available)} P</dd></div>` : ''}`
      : `<div><dt>교환 가능</dt><dd>${!verified ? (waiting ? '인증 후 확인' : '—') : available === null ? '승인 시 확인' : format(available) + ' P'}</dd></div><div><dt>최소 신청</dt><dd>${format(item.min)} P</dd></div><div><dt>승인 시간</dt><dd>${escape(item.approval)}</dd></div>`;
    return `<article class="partner-card ${verified ? 'linked' : ''} ${item.active ? '' : 'inactive'}">
      <div class="partner-top"><span class="partner-logo ${item.color}">${escape(item.initials)}</span>${status}</div>
      <h3>${escape(item.name)}</h3><p class="partner-rate">${call ? `<strong>10,000 P</strong>${icon('arrow', 16)}<strong>${format(callPoints(item, 10000))} 스마일 P</strong>` : `<strong>${item.divisor} P</strong>${icon('arrow', 16)}<strong>1 스마일 P</strong>`}</p>
      <dl class="mini-dl">${facts}</dl>
      ${checking ? `<p class="muted small">${escape(item.name)} 응답을 받지 못해 전환 신청 결과를 확인하고 있어요. 포인트가 차감됐다면 되돌린 뒤 알림으로 알려 드립니다.</p>` : call && verified && !held && !confirming ? `<p class="muted small">${escape(link.loginId)} · [전환 신청]에서 금액과 ${escape(item.name)} 비밀번호를 입력하면 미확정 포인트로 넘어와요.</p>` : call && !verified ? `<p class="muted small">${escape(item.name)} 아이디와 비밀번호로 연결합니다.</p>` : waiting ? `<p class="muted small">${escape(link.loginId)} · ${escape(item.name)}에서 받은 인증번호를 입력하세요.</p>` : verified && push && !held && !confirming ? `<p class="muted small">${escape(item.name)} 사이트에서 스마일 포인트로 전환을 신청하면 여기에 미확정 포인트로 들어와요.</p>` : ''}
      <div class="partner-actions">${actions}</div>
    </article>`;
  }).join('')}</div>`;
}

// 웹하드 전환 → 확정 → 승인 흐름 안내
export function convertGuide() {
  const steps = [['exchange', '전환 신청', '이용 중인 웹하드에서 스마일 포인트로 전환을 신청하세요. 아이디·비밀번호로 연결한 웹하드는 이 화면의 [전환 신청]에서 바로 신청합니다. 전환 수수료를 뺀 포인트가 넘어옵니다.'],
    ['clock', '미확정 포인트 적립', '넘어온 포인트는 미확정 상태로 보관돼요. 아직 출금·구매에는 쓸 수 없어요.'],
    ['check', '포인트 확정', '[포인트 확정]을 누르면(전액 또는 일부) 웹하드에 사용 승인을 요청합니다.'],
    ['wallet', '사용 가능', '웹하드가 승인하면 바로 사용 가능 포인트가 되어 출금·쿠폰·상품권 구매에 쓸 수 있어요.']];
  return `<section class="panel"><div class="panel-head"><h2>포인트는 이렇게 넘어와요</h2></div><ol class="convert-steps">${steps.map(([glyph, title, copy], i) => `<li><span class="feature-icon tone-${i}">${icon(glyph, 20)}</span><div><strong>${i + 1}. ${title}</strong><small>${copy}</small></div></li>`).join('')}</ol></section>`;
}
const confirmLabel = { pending: ['승인 대기', 'processing'], approved: ['확정 완료', 'complete'], rejected: ['승인 거절', 'rejected'] };
export function confirmationTable(state, list, { showUser = false, actions = false, resend = false } = {}) {
  if (!list.length) return blank('확정 요청 내역이 없습니다.', 'check');
  const viewerRole = state.accounts.find(a => a.id === state.session?.accountId)?.role;
  const isAdmin = viewerRole === 'admin';
  return `<div class="table-scroll"><table><thead><tr><th>요청</th>${showUser ? '<th>회원</th>' : ''}<th>웹하드</th><th>요청 일시</th><th class="numeric">확정 포인트</th><th>상태</th><th>처리 일시</th>${actions ? '<th><span class="sr-only">처리</span></th>' : ''}</tr></thead><tbody>${list.map(item => {
    const [label, tone] = confirmLabel[item.status] ?? [item.status, 'plain'];
    const owner = state.accounts.find(a => a.id === item.userId);
    const second = item.status === 'pending' && item.partnerApproved;
    return `<tr><td><strong>${escape(item.id)}</strong><small>${escape(item.member ?? '')}${item.reason ? ' · ' + escape(item.reason) : ''}${item.resent ? ` · 재전송 ${item.resent}회` : ''}${second ? (viewerRole === 'user' ? ' · 운영팀 추가 확인 중' : ` · <b class="minus">2차 승인 대기: ${escape(item.review ?? '')}</b>`) : item.reviewedBy && viewerRole !== 'user' ? ' · 2차 승인 완료' : ''}</small></td>${showUser ? `<td>${escape(owner?.name ?? '—')}</td>` : ''}<td>${escape(state.partners.find(p => p.id === item.partner)?.name ?? item.partner)}</td><td>${showTime(item.date)}</td><td class="numeric">${format(item.points)} P</td><td>${pill(label, tone)}</td><td>${item.updated ? showTime(item.updated) : '—'}</td>
      ${actions ? `<td>${item.status === 'pending' && second && !isAdmin ? '<small class="muted">운영팀 확인 중</small>' : item.status === 'pending' ? `<span class="row-actions">${action(second ? '2차 승인' : '승인', 'confirm-approve', `data-id="${escape(item.id)}"`, 'btn primary sm')}${action('거절', 'confirm-reject', `data-id="${escape(item.id)}"`, 'btn outline sm')}${resend ? action('재전송', 'confirm-resend', `data-id="${escape(item.id)}"`, 'text-btn') : ''}</span>` : ''}</td>` : ''}</tr>`;
  }).join('')}</tbody></table></div>`;
}

function overview(state, me) {
  const rows = visibleTransactions(state, me);
  const bal = balances(state, me.id);
  const level = grade(state, me.id);
  const today = kstDay();
  const attended = (state.attendance[me.id] ?? []).includes(today);
  const monthKey = today.slice(0, 7);
  // 적립된 날은 완료(확정 승인·보너스 지급)된 날이다. 12월에 넘어온 포인트를 1월에 확정하면 1월 적립으로 센다.
  const earned = rows.filter(row => row.status === 'complete' && ['exchange', 'attendance', 'reward', 'gift_in'].includes(row.type)).map(row => ({ ...row, date: row.updated ?? row.date }));
  const monthIn = earned.filter(row => kstDay(row.date).startsWith(monthKey)).reduce((sum, row) => sum + row.points, 0);
  // '이번 달 적립'의 증감은 지난달의 같은 날짜까지와 비교한다 (최근 7일 증감을 붙이면 카드 이름과 맞지 않고, 지난달 전체와 비교하면 월초마다 크게 줄어든 것처럼 보인다).
  const [year, month, dayOfMonth] = today.split('-').map(Number);
  const lastMonthKey = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
  const lastMonthIn = earned.filter(row => { const key = kstDay(row.date); return key.startsWith(lastMonthKey) && Number(key.slice(8)) <= dayOfMonth; }).reduce((sum, row) => sum + row.points, 0);
  const monthTrend = trend(monthIn, lastMonthIn);
  const daily = series(earned, 14, row => row.points);
  const thisWeek = daily.slice(7).reduce((s, d) => s + d.value, 0);
  const spentBy = type => rows.filter(row => row.type === type && ['complete', 'pending', 'processing'].includes(row.status)).reduce((sum, row) => sum + row.points, 0);
  const linked = state.partners.filter(item => me.links[item.id]?.verified);
  const active = rows.filter(row => ['pending', 'processing'].includes(row.status) && ['exchange', 'withdrawal'].includes(row.type)).slice(0, 3);
  const sellable = state.products.filter(item => item.active && item.stock > 0);
  const affordable = sellable.filter(item => item.cost <= bal.available).sort((a, b) => (b.best ? 1 : 0) - (a.best ? 1 : 0) || b.cost - a.cost);
  const picks = (affordable.length ? affordable : [...sellable].sort((a, b) => a.cost - b.cost)).slice(0, 4);
  return `<section class="dash-banner user-banner"><div>
      <span class="eyebrow">${level.name} 회원 · 내 지갑</span>
      <h1>${escape(me.name)}님, 안녕하세요.</h1>
      <div class="banner-balance"><span>사용 가능 포인트</span><strong>${money(bal.available)}</strong></div>
      <div class="banner-actions">${button('출금하기', '#app/user/withdrawal', 'btn lime sm', 'bank')}${button('쇼핑하기', '#app/user/shop', 'btn ghost sm', 'shop')}${button('포인트 확정', '#app/user/exchange', 'btn ghost sm', 'check')}${button('충전하기', '#app/user/charge', 'btn ghost sm', 'card')}</div>
    </div>${avatar(me, 'banner-avatar')}</section>
    ${bal.unconfirmed ? `<div class="notice-bar warn">${icon('clock', 18)}<span><b>미확정 포인트 ${format(bal.unconfirmed)} P</b> 웹하드에서 넘어온 포인트예요. 확정해야 출금·쇼핑에 사용할 수 있습니다.</span>${button('포인트 확정하기', '#app/user/exchange', 'btn primary sm', 'check')}</div>` : ''}
    <div class="card-grid metrics four">
      ${metric('사용 가능', money(bal.available), 'wallet', bal.charged || bal.bonus || bal.locked ? `출금 가능 ${format(bal.withdrawable)} P · 쿠폰 전용 ${format(bal.charged + bal.bonus)} P${bal.locked ? ` · 출금 대기 ${format(bal.locked)} P` : ''}` : '출금·쇼핑·선물에 사용', 0)}
      ${metric('미확정', money(bal.unconfirmed + bal.confirming), 'clock', bal.confirming ? `웹하드 승인 대기 ${format(bal.confirming)} P` : '확정하면 사용 가능', 1)}
      ${metric('처리 중', money(bal.reserved), 'bank', `출금 ${money(bal.withdrawalReserved)} · 쿠폰 주문 ${money(bal.couponReserved)}`, 2)}
      ${metric('이번 달 적립', money(monthIn), 'star', monthTrend ? '교환·출석·이벤트 · 지난달 같은 기간 대비' : '교환·출석·이벤트 합계', 3, monthTrend)}
    </div>
    ${active.length ? panel('진행 중인 신청', `<div class="track-list">${active.map(row => trackCard(state, row)).join('')}</div>`, pill(active.length + '건 진행 중', 'pending')) : ''}
    <div class="dash-grid three">
      <section class="panel attend-card"><div class="panel-head"><h2>오늘의 출석</h2>${pill(streak(state, me.id) + '일 연속', 'complete')}</div>
        <div class="week-dots">${Array.from({ length: 7 }, (_, i) => { const key = kstDay(Date.now() - (6 - i) * 86400000); const on = (state.attendance[me.id] ?? []).includes(key); return `<span class="${on ? 'on' : ''} ${key === today ? 'today' : ''}"><i>${on ? icon('check', 14) : ''}</i><small>${key.slice(8)}</small></span>`; }).join('')}</div>
        ${attended ? `<p class="muted small">오늘 출석 완료! 내일 또 만나요.</p>${button('출석 달력 보기', '#app/user/attendance', 'btn outline sm block', '')}` : action(state.settings.attendancePoints ? `출석하고 ${state.settings.attendancePoints} P 받기` : '출석체크하기', 'attend', '', 'btn primary block', 'calendar')}
      </section>
      <section class="panel grade-card"><div class="panel-head"><h2>회원 등급</h2><span class="grade-badge" style="--c:${level.color}">${icon('trophy', 15)} ${level.name}</span></div>
        <p class="grade-line"><strong>${format(level.exchanged)} P</strong> 누적 교환</p>${progress(level.progress, '다음 등급까지 진행률')}
        <p class="muted small">${level.next ? `${level.next.name}까지 ${format(level.next.min - level.exchanged)} P 남았어요.` : '최고 등급입니다!'} 현재 출금 수수료 <b>${percent(feeRateFor(state, me.id))}</b></p>
        <div class="grade-steps">${grades.map(g => `<span class="${g.id === level.id ? 'on' : ''}">${g.name}</span>`).join('')}</div>
      </section>
      <section class="panel invite-card"><div class="panel-head"><h2>친구 초대</h2>${icon('users', 20)}</div>
        <p class="muted small">${state.settings.referralBonus ? `친구가 내 코드로 가입하면 둘 다 ${format(state.settings.referralBonus)} P!` : '내 추천 코드로 친구를 초대해 보세요.'}</p>
        <div class="code-box"><code>${me.referral}</code>${action('복사', 'copy', `data-value="${me.referral}"`, 'btn outline sm', 'copy')}</div>
        ${button('포인트 선물하기', '#app/user/gift', 'text-btn', 'chevron')}
      </section>
    </div>
    <div class="dash-grid two-one">
      ${panel('최근 14일 적립', barChart(daily), `<span class="muted small">최근 7일 ${format(thisWeek)} P</span>`)}
      ${panel('포인트 사용처', donut([{ label: '계좌 출금', value: spentBy('withdrawal'), color: '#18563e' }, { label: '쿠폰 구매', value: spentBy('coupon'), color: '#f0a43a' }, { label: '포인트 선물', value: spentBy('gift_out'), color: '#6f86d6' }], `<strong>${format(spentBy('withdrawal') + spentBy('coupon') + spentBy('gift_out'))}</strong><small>사용 P</small>`))}
    </div>
    <div class="dash-grid two-one">
      ${panel('최근 거래', table(state, rows.slice(0, 6), me), button('전체 내역', '#app/user/activity', 'text-btn', 'chevron'))}
      ${panel('연결된 웹하드', linked.length ? `<ul class="link-list">${linked.map(item => `<li><span class="partner-logo ${item.color} sm">${escape(item.initials)}</span><div><strong>${escape(item.name)}</strong><small>${escape(me.links[item.id].loginId)}</small></div><b>${item.flow !== 'pull' ? (unconfirmedFor(state, me.id, item.id) ? '미확정 ' + format(unconfirmedFor(state, me.id, item.id)) + ' P' : '연결됨') : partnerAvailable(state, me.id, item.id) === null ? '승인 시 확인' : format(partnerAvailable(state, me.id, item.id)) + ' P'}</b></li>`).join('')}</ul>` : blank('연결된 웹하드가 없습니다.', 'link'), button('관리', '#app/user/exchange', 'text-btn', 'chevron'))}
    </div>
    ${picks.length ? panel(affordable.length ? '지금 바꿀 수 있는 쿠폰' : '조금만 더 모으면 받을 수 있어요', `<div class="card-grid four product-grid">${picks.map(productCard).join('')}</div>`, button('쇼핑 전체 보기', '#app/user/shop', 'text-btn', 'chevron')) : ''}
    ${panel('공지사항', announcementList(state.announcements.slice(0, 3)))}`;
}

function trackCard(state, row) {
  return `<article class="track"><div class="track-head"><strong>${types[row.type]} · ${transactionLabel(state, row)}</strong><b>${format(row.points)} P</b></div>
    ${row.type === 'withdrawal' ? withdrawalFlow(row) : exchangeFlow(row)}
    <div class="track-foot"><small class="muted">${row.id}</small>${action('상세 보기', 'transaction', `data-id="${row.id}"`, 'text-btn')}</div></article>`;
}

function exchangePage(state, me) {
  const rows = visibleTransactions(state, me).filter(row => row.type === 'exchange');
  const bal = balances(state, me.id);
  const events = activeEvents(state);
  const mine = (state.confirmations ?? []).filter(item => item.userId === me.id);
  return `${events.map(event => `<div class="notice-bar">${icon('megaphone', 18)}<span><b>이벤트</b> ${escape(event.title)} · ${escape(state.partners.find(p => p.id === event.partner)?.name ?? '')} ${event.firstOnly ? '첫 확정' : '포인트 확정'}이 승인되면 자동으로 추가 적립돼요${event.until ? ` (${Number(event.until.slice(5, 7))}.${Number(event.until.slice(8))}까지)` : ''}</span></div>`).join('')}
    <div class="summary-strip"><div><span>미확정 포인트</span><strong class="${bal.unconfirmed ? 'minus' : ''}">${format(bal.unconfirmed)} P</strong></div><div><span>웹하드 승인 대기</span><strong>${format(bal.confirming)} P</strong></div><div><span>사용 가능</span><strong>${format(bal.available)} P</strong></div>
      <div class="strip-action">${bal.unconfirmed ? action('미확정 전액 확정', 'confirm-all', '', 'btn primary sm', 'check') : '<small class="muted">확정할 포인트가 없어요</small>'}</div></div>
    ${partnerExchangeCards(state, me)}
    ${unlinkedNote(state)}
    <div class="dash-grid two-one">
      ${panel('확정 요청 내역', confirmationTable(state, mine.slice(0, 10)))}
      ${convertGuide()}
    </div>
    ${panel('넘어온 포인트 내역', table(state, rows.slice(0, 10), me, { showUpdate: true, empty: '아직 넘어온 포인트가 없습니다.' }), button('전체 보기', '#app/user/activity', 'text-btn', 'chevron'))}`;
}

function withdrawalPage(state, me) {
  const bal = balances(state, me.id);
  const rate = feeRateFor(state, me.id);
  const level = grade(state, me.id);
  const history = visibleTransactions(state, me).filter(row => row.type === 'withdrawal');
  const limitLeft = Math.max(0, state.settings.dailyWithdrawLimit - withdrawnToday(state, me.id));
  if (me.bankRequest) return `${bankConfirm(state, me)}${panel('출금 내역', table(state, history, me))}`;
  if (!me.bank?.verified) return `${bankForm(me, false)}${panel('출금 내역', table(state, history, me))}`;
  const max = Math.min(bal.withdrawable, limitLeft);
  const api = state.settings.payoutMode === 'api';
  const auto = api ? state.settings.payoutAutoLimit : 0;
  const net = row => row.points - (row.fee ?? 0);
  const monthKey = kstDay().slice(0, 7);
  const paid = history.filter(row => row.status === 'complete');
  const paidMonth = paid.filter(row => kstDay(row.date).startsWith(monthKey));
  const active = history.filter(row => ['pending', 'processing'].includes(row.status));
  return `<div class="summary-strip"><div><span>이번 달 출금</span><strong>${paidMonth.length}건 · ${format(paidMonth.reduce((s, r) => s + net(r), 0))}원</strong></div><div><span>진행 중</span><strong>${active.length}건 · ${format(active.reduce((s, r) => s + r.points, 0))} P</strong></div><div><span>누적 실수령</span><strong>${format(paid.reduce((s, r) => s + net(r), 0))}원</strong></div><div><span>지급 방식</span><strong>${api ? '자동 이체' : '영업일 지급'}</strong></div></div>
    ${active.length ? panel('진행 중인 출금', `<div class="track-list">${active.map(row => trackCard(state, row)).join('')}</div>`, pill(active.length + '건', 'pending')) : ''}
    <div class="dash-grid two-one">
    <section class="panel"><div class="panel-head"><h2>출금 신청</h2>${pill('수수료 ' + percent(rate) + ' (부가세 포함)', 'complete')}</div>
      ${bal.unconfirmed ? `<div class="notice-bar warn">${icon('clock', 18)}<span>미확정 포인트 <b>${format(bal.unconfirmed)} P</b>는 확정해야 출금할 수 있어요.</span>${button('확정하기', '#app/user/exchange', 'btn outline sm', 'check')}</div>` : ''}
      <form class="stack" data-form="withdrawal"><label for="withdraw-amount">출금할 포인트</label>
        <div class="amount-field"><input id="withdraw-amount" name="amount" type="number" inputmode="numeric" required min="${state.settings.withdrawalMinimum}" max="${max}" step="1" placeholder="${format(state.settings.withdrawalMinimum)} 이상" data-rate="${rate}"><span>P</span></div>
        <div class="chips">${[10000, 30000, 50000].map(value => `<button type="button" class="chip" data-action="fill" data-target="withdraw-amount" data-value="${value}" ${value > max ? 'disabled' : ''}>${format(value)}</button>`).join('')}<button type="button" class="chip" data-action="fill" data-target="withdraw-amount" data-value="${max}" ${max < state.settings.withdrawalMinimum ? 'disabled' : ''}>전액</button></div>
        <div class="form-summary"><div><span>출금 가능</span><strong>${money(bal.withdrawable)}</strong></div>${bal.charged ? `<div><span>충전 포인트 (출금 불가)</span><strong>${money(bal.charged)}</strong></div>` : ''}${bal.bonus ? `<div><span>혜택 포인트 (쿠폰 전용)</span><strong>${money(bal.bonus)}</strong></div>` : ''}${bal.locked ? `<div><span>출금 대기 (확정 후 ${format(state.settings.withdrawHoldHours ?? 0)}시간)</span><strong>${money(bal.locked)}</strong></div>` : ''}<div><span>오늘 남은 한도</span><strong>${money(limitLeft)}</strong></div><div><span>출금 수수료 (${percent(rate)})</span><strong id="withdraw-fee">0 P</strong></div><div class="total"><span>예상 실수령액</span><strong id="withdraw-net">0원</strong></div></div>
        <button type="submit" class="btn primary block" ${max < state.settings.withdrawalMinimum ? 'disabled' : ''}>출금 신청 ${icon('arrow', 17)}</button>
        <p class="muted small">최소 ${format(state.settings.withdrawalMinimum)} P · 수수료 ${percent(rate)}(부가세 포함) · 충전 포인트${state.settings.rewardCashout ? '' : '·혜택 포인트(가입·추천·출석·이벤트)'}는 출금할 수 없어요 · ${api ? `${auto ? format(auto) + ' P 이하는 심사 없이, 그 외에는 ' : ''}승인 즉시 지급대행사를 통해 등록 계좌로 자동 이체` : '승인 후 다음 영업일 입금'} · 심사 대기 중에는 취소할 수 있어요.</p>
      </form></section>
    <div class="side-stack">
      <section class="panel bank-card"><span class="eyebrow">출금 계좌</span><h2>${escape(me.bank.bank)}</h2><p class="bank-number">${maskAccount(me.bank.number)}</p><p class="muted small">예금주 ${escape(me.bank.holder)} · ${pill('본인 확인 완료', 'complete')}</p>
        ${action('계좌 변경', 'bank-edit', '', 'btn outline sm', 'edit')}</section>
      <section class="panel"><h2>출금 수수료</h2>${memberFee(state, me.id, 'withdraw') !== null
        ? `<ul class="fee-list"><li class="on"><span>회원님께 적용되는 수수료</span><b>${percent(rate)}</b></li><li><span>부가세</span><b>포함</b></li><li><span>10,000 P 출금 시</span><b>실수령 ${format(10000 - Math.round(10000 * rate / 100))}원</b></li><li><span>최소 출금</span><b>${format(state.settings.withdrawalMinimum)} P</b></li></ul>`
        : state.settings.gradeFeeDiscount
        ? `<ul class="fee-list">${grades.map(g => `<li class="${g.id === level.id ? 'on' : ''}"><span>${g.name}</span><b>${g.feeRate ? percent(state.settings.withdrawFeeRate * g.feeRate) : '무료'}</b></li>`).join('')}</ul>`
        : `<ul class="fee-list"><li class="on"><span>출금 금액의</span><b>${percent(state.settings.withdrawFeeRate)}</b></li><li><span>부가세</span><b>포함</b></li><li><span>10,000 P 출금 시</span><b>실수령 ${format(10000 - Math.round(10000 * state.settings.withdrawFeeRate / 100))}원</b></li><li><span>최소 출금</span><b>${format(state.settings.withdrawalMinimum)} P</b></li></ul>`}</section>
      <section class="panel"><h2>출금 안내</h2><ul class="guide-list"><li>출금은 <b>본인 명의 계좌</b>로만 가능합니다.</li><li>${api ? '승인되면 지급대행사를 통해 <b>자동으로 이체</b>되고, 입금되면 알림을 보내 드립니다.' : '승인 후 <b>다음 영업일</b>에 입금됩니다.'}</li><li>은행 점검 시간(매일 23:30~00:30)에는 이체가 지연될 수 있습니다.</li><li>하루 최대 <b>${format(state.settings.dailyWithdrawLimit)} P</b>까지 신청할 수 있습니다.</li></ul></section>
    </div></div>
    ${panel('출금 내역', table(state, history, me, { showUpdate: true }))}`;
}

export function bankForm(me, editing) {
  return `<section class="panel max-form"><div class="panel-head"><h2>${editing ? '출금 계좌 변경' : '출금 계좌 등록'}</h2>${pill('본인 명의만 가능', 'pending')}</div>
    <p class="muted">${me.bank?.verified ? `예금주가 회원 이름(<b>${escape(me.name)}</b>)과 같아야 합니다.` : '예금주에는 <b>통장에 적힌 본인 실명</b>을 입력하세요. 인증이 끝나면 회원 이름이 예금주 이름으로 확정되고, 이후에는 바꿀 수 없습니다.'} 입력한 계좌로 <b>1원</b>을 보내 드리며, 입금자명에 적힌 숫자 4자리를 입력하면 인증이 끝납니다.</p>
    <form class="stack" data-form="bank"><label for="bank-name">은행</label><select id="bank-name" name="bank" required><option value="">은행 선택</option>${banks.map(item => `<option ${me.bank?.bank === item ? 'selected' : ''}>${item}</option>`).join('')}</select>
      <label for="bank-number">계좌번호</label><input id="bank-number" name="number" inputmode="numeric" required maxlength="20" placeholder="'-' 없이 숫자만">
      <label for="bank-holder">예금주 (실명)</label><input id="bank-holder" name="holder" required maxlength="20" autocomplete="name" placeholder="통장에 적힌 이름" value="${me.bank?.verified || me.provider === 'email' ? escape(me.name) : ''}" ${me.bank?.verified ? 'readonly' : ''}>
      <button class="btn primary" type="submit">1원 보내고 인증하기 ${icon('send', 17)}</button>
      ${editing ? action('취소', 'ui', 'data-key="bankEdit" data-value=""', 'btn outline') : ''}</form></section>`;
}
export function bankConfirm(state, me) {
  const request = me.bankRequest;
  const expired = request.expires < Date.now();
  const manual = state.server?.mode === 'server' && state.server?.demo === false && !state.server?.bankVerify;
  return `<section class="panel max-form"><div class="panel-head"><h2>출금 계좌 인증</h2>${pill(expired ? '시간 만료' : '인증 대기', expired ? 'rejected' : 'pending')}</div>
    <p><b>${escape(request.bank)}</b> ${escape(request.masked ?? '••••' + String(request.number ?? '').slice(-4))}${request.holder ? ` (예금주 ${escape(request.holder)})` : ''} 계좌로 ${request.delayed ? '1원 송금을 요청했습니다. 송금이 지연되어 운영팀이 명의를 확인한 뒤 승인할 수 있어요.' : '1원을 보냈습니다.'}</p>
    <p class="muted small">${manual ? '자동 1원 송금이 연결되지 않아 운영팀이 명의를 확인한 뒤 승인합니다. 승인되면 알림으로 알려 드려요. 운영팀 안내를 받은 경우 아래에 숫자를 입력할 수도 있습니다.' : '은행 앱의 입금 내역에서 입금자명 <b>스마일○○○○</b>의 숫자 4자리를 입력하세요. 30분 안에 입력해야 합니다.'}</p>
    ${expired ? '' : `<form class="stack" data-form="bank-confirm"><label for="bank-code">입금자명 숫자 4자리</label><input id="bank-code" name="code" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{4}" maxlength="4" placeholder="0000">
      <button class="btn primary" type="submit">인증 완료 ${icon('check', 17)}</button></form>`}
    <div class="dialog-actions">${action('다른 계좌로 다시 등록', 'bank-retry', '', 'btn outline sm', 'refresh')}</div></section>`;
}

function chargePage(state, me) {
  const s = state.settings;
  const bal = balances(state, me.id);
  const history = visibleTransactions(state, me).filter(row => row.type === 'charge');
  const left = Math.max(0, s.dailyChargeLimit - chargedToday(state, me.id));
  const pg = state.server?.pg; // 서버에 PG(토스페이먼츠)가 연결되어 있으면 실제 결제창으로 결제한다
  const ready = s.chargeEnabled && (demoMode(state) || !!pg);
  const notice = !s.chargeEnabled ? '지금은 포인트 충전을 이용할 수 없습니다.' : !ready ? '카드 결제(PG) 연동을 준비 중입니다. 연동이 끝나면 바로 충전할 수 있어요.' : pg?.mode === 'test' ? `${escape(pg.provider)} 테스트 결제입니다. 실제로 돈이 빠져나가지 않습니다.` : '';
  return `<div class="summary-strip"><div><span>남은 충전 포인트</span><strong>${format(bal.charged)} P</strong></div><div><span>사용 가능 (전체)</span><strong>${format(bal.available)} P</strong></div><div><span>오늘 남은 충전 한도</span><strong>${format(left)} P</strong></div></div>
    <div class="dash-grid two-one">
    <section class="panel"><div class="panel-head"><h2>포인트 충전</h2>${pill('1 P = 1원', 'complete')}</div>
      ${notice ? `<div class="notice-bar warn">${icon('alert', 18)}<span>${notice}</span></div>` : ''}
      <form class="stack" data-form="charge"><label for="charge-amount">충전할 포인트</label>
        <div class="amount-field"><input id="charge-amount" name="amount" type="number" inputmode="numeric" required min="${s.chargeMinimum}" max="${Math.min(s.chargeMaximum, left)}" step="100" placeholder="${format(s.chargeMinimum)} 이상"><span>P</span></div>
        <div class="chips">${[10000, 30000, 50000, 100000].map(value => `<button type="button" class="chip" data-action="fill" data-target="charge-amount" data-value="${value}" ${value > Math.min(s.chargeMaximum, left) || value < s.chargeMinimum ? 'disabled' : ''}>${format(value)}</button>`).join('')}</div>
        <fieldset class="pay-methods"><legend>결제 수단</legend>${Object.entries(chargeMethods).map(([id, label], i) => `<label class="pay-option"><input type="radio" name="method" value="${id}" ${i === 0 ? 'checked' : ''}><span>${icon(id === 'card' ? 'card' : id === 'easy' ? 'zap' : 'bank', 18)} ${label}</span></label>`).join('')}</fieldset>
        <div class="form-summary"><div class="total"><span>결제 금액</span><strong id="charge-total">0원</strong></div></div>
        <button class="btn primary block" type="submit" ${ready ? '' : 'disabled'}>결제하고 충전하기 ${icon('card', 17)}</button>
        <p class="muted small">1회 ${format(s.chargeMinimum)} ~ ${format(s.chargeMaximum)} P · 하루 ${format(s.dailyChargeLimit)} P까지${pg ? ` · ${escape(pg.provider)} 결제창에서 결제합니다` : demoMode(state) ? ' · 데모에서는 모의 결제로 바로 충전됩니다' : ''}</p></form></section>
    <section class="panel"><h2>충전 포인트 안내</h2><ul class="guide-list"><li>충전한 포인트는 <b>쿠폰·상품권 구매</b>에 사용할 수 있습니다.</li><li>충전한 포인트는 <b>현금으로 출금하거나 선물할 수 없습니다.</b></li><li>쿠폰·상품권을 살 때는 <b>충전 포인트가 먼저</b> 사용되고, 부족한 만큼 다른 포인트가 사용됩니다.</li><li>사용하지 않은 충전은 고객센터를 통해 결제를 취소할 수 있습니다.</li></ul>
      ${button('쇼핑하러 가기', '#app/user/shop', 'btn outline sm', 'shop')}</section></div>
    ${panel('충전 내역', table(state, history, me, { empty: '충전 내역이 없습니다.' }))}`;
}

function shopPage(state, me) {
  const bal = balances(state, me.id);
  const owned = visibleTransactions(state, me).filter(row => usableCoupon(row)).length;
  return `<div class="shop-bar"><div><span>사용 가능</span><strong>${money(bal.available)}</strong></div>${bal.charged ? `<div><span>충전 포인트</span><strong>${money(bal.charged)}</strong></div>` : ''}${bal.bonus ? `<div><span>혜택 포인트</span><strong>${money(bal.bonus)}</strong></div>` : ''}<div><span>보유 쿠폰</span><strong>${owned}장</strong></div>${button('충전하기', '#app/user/charge', 'btn outline sm', 'card')}${button('쿠폰함', '#app/user/coupons', 'btn outline sm', 'ticket')}</div>
    ${bal.unconfirmed ? `<div class="notice-bar warn">${icon('clock', 18)}<span>미확정 포인트 <b>${format(bal.unconfirmed)} P</b>는 확정해야 쇼핑에 사용할 수 있어요.</span>${button('확정하기', '#app/user/exchange', 'btn outline sm', 'check')}</div>` : ''}
    ${shopLocked(state) ? `<div class="notice-bar warn">${icon('alert', 18)}<span>모바일 쿠폰 발행 연동을 준비 중입니다. 연동이 끝나면 바로 구매할 수 있어요.</span></div>` : ''}
    ${productCards(state)}`;
}

function couponsPage(state, me, ui) {
  const tab = ui.couponTab ?? 'usable';
  const now = new Date().toISOString();
  const mine = visibleTransactions(state, me).filter(row => row.type === 'coupon');
  const all = mine.filter(row => row.status === 'complete');
  const pending = mine.filter(row => row.status === 'pending' && row.fulfillment);
  const groups = { usable: all.filter(row => usableCoupon(row)), used: all.filter(row => row.coupon.used), expired: all.filter(row => !row.coupon.used && row.coupon.expires <= now), canceled: mine.filter(row => row.status === 'canceled') };
  const labels = { usable: '사용 가능', used: '사용 완료', expired: '기간 만료', canceled: '취소·환불' };
  const list = groups[tab];
  const processing = pending.map(row => `<li>${escape(productName(state, row.product))} · ${row.fulfillment.review === 'expired' ? '공급사 유효기간 확인 중' : row.fulfillment.operation === 'cancel' ? '취소 확인 중' : '발행 대기'} · ${money(row.points)}</li>`).join('');
  return `${processing ? '<section class="panel"><h2>처리 중인 주문</h2><ul>' + processing + '</ul></section>' : ''}<div class="tabs" role="tablist">${Object.entries(labels).map(([id, label]) => `<button type="button" role="tab" class="tab ${tab === id ? 'active' : ''}" aria-selected="${tab === id}" data-action="ui" data-key="couponTab" data-value="${id}">${label} <b>${groups[id].length}</b></button>`).join('')}</div>
    ${list.length ? `<div class="card-grid coupon-grid">${list.map(row => {
      const product = state.products.find(item => item.id === row.product);
      const left = Math.ceil((new Date(row.coupon.expires) - Date.now()) / 86400000);
      const hidden = !row.coupon.revealed || !row.coupon.code;
      const code = hidden ? '' : `<button type="button" class="barcode-btn" data-action="barcode" data-id="${row.id}" aria-label="바코드 크게 보기">${row.fulfillment ? '' : barcode(row.coupon.code)}<code>${escape(row.coupon.code).replace(/(\d{4})(?=\d)/g, '$1 ')}</code></button>`;
      const reveal = `<button type="button" class="barcode-btn locked" data-action="coupon-reveal" data-id="${row.id}">${icon('eye', 22)}<span>쿠폰 번호 보기</span><small>번호를 확인하면 직접 취소할 수 없어요</small></button>`;
      const declined = row.fulfillment?.results.cancel === 'not_canceled';
      const canCancel = !declined && hidden && Date.now() - new Date(row.date) <= 7 * 86400000;
      return `<article class="coupon ${row.coupon.used ? 'used' : ''}"><div class="coupon-top"><span class="eyebrow">${escape(product?.brand ?? '')}</span>${tab === 'usable' ? pill('D-' + left, left < 15 ? 'pending' : 'complete') : pill(labels[tab])}</div>
        <h2>${escape(productName(state, row.product))}</h2>${tab === 'canceled' ? `<p class="canceled-note">취소된 쿠폰입니다${row.reason ? ' · ' + escape(row.reason) : ''}</p>` : hidden && tab !== 'expired' ? reveal : code}
        <div class="coupon-foot"><small>~ ${showDate(row.coupon.expires)} · ${format(row.points)} P</small>${tab === 'usable' ? `<span class="coupon-actions">${declined ? button('취소 거절 · 고객센터 문의', '#app/user/support', 'text-btn', 'chevron') : ''}${canCancel ? action('취소', 'coupon-cancel', `data-id="${row.id}"`, 'text-btn muted-btn') : ''}${hidden ? '' : action('사용 완료', 'coupon-used', `data-id="${row.id}"`, 'text-btn')}</span>` : tab === 'used' ? action('되돌리기', 'coupon-unused', `data-id="${row.id}"`, 'text-btn') : tab === 'canceled' ? `<small>${row.points.toLocaleString('ko-KR')} P 환불</small>` : ''}</div></article>`;
    }).join('')}</div>` : blank(tab === 'usable' ? '사용 가능한 쿠폰이 없습니다. 포인트 쇼핑에서 골라 보세요.' : labels[tab] + ' 쿠폰이 없습니다.', 'ticket')}
    ${tab === 'usable' ? `<p class="center">${button('쿠폰 쇼핑하기', '#app/user/shop', 'btn outline', 'shop')}</p>` : ''}`;
}

function attendancePage(state, me) {
  const today = kstDay();
  const [year, month] = today.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const set = new Set(state.attendance[me.id] ?? []);
  const attended = set.has(today);
  const monthCount = [...set].filter(key => key.startsWith(today.slice(0, 7))).length;
  const count = streak(state, me.id);
  const cells = [...Array(first).fill('<span class="empty-cell"></span>'), ...Array.from({ length: days }, (_, i) => {
    const key = `${year}-${String(month).padStart(2, '0')}-${String(i + 1).padStart(2, '0')}`;
    return `<span class="${set.has(key) ? 'on' : ''} ${key === today ? 'today' : ''} ${key > today ? 'future' : ''}"><b>${i + 1}</b>${set.has(key) ? `<i>${icon('check', 13)}</i>` : ''}</span>`;
  })];
  return `<div class="dash-grid two-one">
    <section class="panel"><div class="panel-head"><h2>${year}년 ${month}월</h2>${pill('이번 달 ' + monthCount + '회 출석', 'complete')}</div>
      <div class="calendar"><div class="cal-head">${['일', '월', '화', '수', '목', '금', '토'].map(d => `<span>${d}</span>`).join('')}</div><div class="cal-body">${cells.join('')}</div></div></section>
    <div class="side-stack"><section class="panel attend-hero"><span class="feature-icon tone-3">${icon('calendar', 26)}</span><h2>${count}일 연속 출석 중</h2>
        <p class="muted small">${state.settings.attendanceBonus ? `7일 연속 출석하면 보너스 ${format(state.settings.attendanceBonus)} P를 드려요. ${count && count % 7 === 0 ? '이번 주 보너스를 받았어요!' : `보너스까지 ${7 - (count % 7)}일 남았어요.`}` : '매일 출석을 기록해 보세요.'}</p>
        ${progress(count && count % 7 === 0 ? 100 : Math.round((count % 7) / 7 * 100))}
        ${attended ? '<button class="btn outline block" disabled>오늘 출석 완료</button>' : action(state.settings.attendancePoints ? `출석하고 ${state.settings.attendancePoints} P 받기` : '출석체크하기', 'attend', '', 'btn primary block', 'check')}</section>
      <section class="panel"><h2>출석 혜택</h2><ul class="fee-list"><li><span>매일 출석</span><b>${state.settings.attendancePoints} P</b></li><li><span>7일 연속 보너스</span><b>+${state.settings.attendanceBonus} P</b></li><li><span>누적 출석</span><b>${set.size}일</b></li></ul>${button('등급·이벤트 보기', '#app/user/benefits', 'btn outline block sm')}</section></div></div>`;
}

function giftPage(state, me) {
  const bal = balances(state, me.id);
  const history = visibleTransactions(state, me).filter(row => row.type === 'gift_out' || row.type === 'gift_in');
  const today = kstDay();
  const sentToday = history.filter(row => row.type === 'gift_out' && row.status === 'complete' && kstDay(row.date) === today).reduce((sum, row) => sum + row.points, 0);
  const limitLeft = Math.max(0, (state.settings.dailyGiftLimit ?? 100000) - sentToday);
  const max = Math.min(bal.withdrawable, limitLeft);
  const short = max < state.settings.giftMinimum;
  return `<div class="dash-grid two-one">
    <section class="panel"><div class="panel-head"><h2>포인트 선물하기</h2>${pill(giftFeeRateFor(state, me.id) ? '수수료 ' + percent(giftFeeRateFor(state, me.id)) : '수수료 무료', 'complete')}</div>
      <form class="stack" data-form="gift"><label for="gift-email">받는 분 이메일</label><input id="gift-email" name="email" type="email" required placeholder="friend@example.com">
        <label for="gift-amount">선물할 포인트</label><div class="amount-field"><input id="gift-amount" name="amount" type="number" inputmode="numeric" required min="${state.settings.giftMinimum}" ${short ? '' : `max="${max}"`} step="1" placeholder="${format(state.settings.giftMinimum)} 이상"><span>P</span></div>
        <div class="chips">${[1000, 3000, 5000, 10000].map(v => `<button type="button" class="chip" data-action="fill" data-target="gift-amount" data-value="${v}" ${v > max || v < state.settings.giftMinimum ? 'disabled' : ''}>${format(v)}</button>`).join('')}</div>
        <p class="muted small">선물 가능 ${format(bal.withdrawable)} P · 오늘 남은 한도 ${format(limitLeft)} P${bal.charged + bal.bonus ? ` · 충전·혜택 포인트 ${format(bal.charged + bal.bonus)} P는 선물할 수 없어요` : ''}${bal.locked ? ` · 출금 대기 ${format(bal.locked)} P` : ''}</p>
        <label for="gift-msg">메시지 <small class="muted">(선택, 40자)</small></label><input id="gift-msg" name="message" maxlength="40" placeholder="고마워요! 맛있는 거 사 먹어요 :)">
        <div class="form-summary"><div><span>사용 가능</span><strong>${money(bal.available)}</strong></div>${giftFeeRateFor(state, me.id) ? `<div><span>선물 수수료 (${percent(giftFeeRateFor(state, me.id))})</span><strong>보내는 금액에서 차감</strong></div>` : ''}</div>
        <button class="btn primary" type="submit" ${short ? 'disabled' : ''}>${short ? (limitLeft < state.settings.giftMinimum ? '오늘 선물 한도를 모두 썼어요' : '선물 가능 포인트가 부족해요') : '선물 보내기'} ${icon('send', 17)}</button>
        <p class="muted small">${state.server?.demo !== false ? '데모에서는 haneul@example.com, doyun@example.com 등에게 보낼 수 있어요. ' : ''}선물한 포인트는 되돌릴 수 없습니다.</p></form></section>
    <section class="panel invite-card big"><span class="eyebrow">친구 초대</span><h2>${state.settings.referralBonus ? `초대하고 함께 ${format(state.settings.referralBonus)} P 받기` : '친구를 초대해 보세요'}</h2><p class="muted small">${state.settings.referralBonus ? '친구가 가입할 때 아래 추천 코드를 입력하면 두 분 모두에게 포인트를 드려요.' : '친구가 가입할 때 아래 추천 코드를 입력하면 됩니다. 지금은 추천 보너스를 지급하지 않아요.'}</p>
      <div class="code-box"><code>${me.referral}</code>${action('복사', 'copy', `data-value="${me.referral}"`, 'btn outline sm', 'copy')}</div>
      <p class="muted small">초대로 받은 포인트 <b>${format(visibleTransactions(state, me).filter(row => row.type === 'reward' && row.status === 'complete' && !row.clawed && /추천/.test(row.memo ?? '')).reduce((s, r) => s + r.points, 0))} P</b></p></section></div>
    ${panel('선물 내역', table(state, history, me, { empty: '주고받은 선물이 없습니다.' }))}`;
}

export function activityFilters(ui, typeList, hint = '거래번호, 내용 검색') {
  return `<div class="filters"><label class="search-field">${icon('search', 18)}<span class="sr-only">검색</span><input type="search" data-ui="q" value="${escape(ui.q ?? '')}" placeholder="${escape(hint)}"></label>
    <select data-ui="type" aria-label="유형"><option value="">전체 유형</option>${typeList.map(t => `<option value="${t}" ${ui.type === t ? 'selected' : ''}>${types[t]}</option>`).join('')}</select>
    <select data-ui="status" aria-label="상태"><option value="">전체 상태</option>${[['held', '미확정'], ['confirming', '승인 대기'], ['pending', '처리 대기'], ['processing', '이체 중'], ['complete', '완료'], ['rejected', '반려'], ['canceled', '취소']].map(([v, l]) => `<option value="${v}" ${ui.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <select data-ui="period" aria-label="기간">${[['', '전체 기간'], ['7', '최근 7일'], ['30', '최근 30일'], ['90', '최근 90일']].map(([v, l]) => `<option value="${v}" ${(ui.period ?? '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    ${action('CSV', 'csv', 'data-name="거래내역"', 'btn outline sm', 'download')}</div>`;
}
export function applyFilters(state, rows, ui) {
  const q = (ui.q ?? '').trim().toLowerCase();
  const since = ui.period ? new Date(Date.now() - Number(ui.period) * 86400000).toISOString() : '';
  return rows.filter(row => (!ui.type || row.type === ui.type) && (!ui.status || row.status === ui.status) && (!since || row.date >= since)
    && (!q || (() => { const owner = state.accounts.find(a => a.id === row.userId); // 운영진 화면: 회원 이메일·웹하드 아이디·웹하드 거래번호로도 찾는다
      return [row.id, row.memo, state.partners.find(p => p.id === row.partner)?.name, state.products.find(p => p.id === row.product)?.name, owner?.name, owner?.email, row.member, row.transferId].join(' ').toLowerCase().includes(q); })()));
}

function activityPage(state, me, ui) {
  const rows = applyFilters(state, visibleTransactions(state, me), ui);
  const sum = dir => rows.filter(row => row.status === 'complete' && direction(row) === dir).reduce((s, r) => s + Math.abs(r.points), 0);
  return `${activityFilters(ui, Object.keys(types))}
    <div class="summary-strip"><div><span>조회 건수</span><strong>${rows.length}건</strong></div><div><span>적립 합계</span><strong class="plus">+${format(sum('in'))} P</strong></div><div><span>사용 합계</span><strong class="minus">−${format(sum('out'))} P</strong></div></div>
    <section class="panel" data-csv>${table(state, rows, me, { showUpdate: true })}</section>`;
}

export function supportPage(state, me, viewerIsAdmin = false, ui = {}) {
  const filter = ui.ticket ?? '';
  const tickets = (viewerIsAdmin ? state.tickets : state.tickets.filter(item => item.userId === me.id)).filter(item => !filter || item.status === filter);
  const list = tickets.length ? `<div class="ticket-list">${tickets.map(item => {
    const owner = state.accounts.find(a => a.id === item.userId);
    return `<article><div class="ticket-head"><div>${pill(escape(item.category))} ${item.transaction ? `<small>${escape(item.transaction)}</small>` : ''}</div>${pill(item.status === 'answered' ? '답변 완료' : '답변 대기', item.status === 'answered' ? 'complete' : 'pending')}</div>
      ${viewerIsAdmin ? `<p class="ticket-user">${avatar(owner, 'xs')} <b>${escape(owner?.name)}</b> <small>${escape(owner?.email)}</small></p>` : ''}
      <p>${escape(item.message)}</p><small class="muted">${showTime(item.date)}</small>
      ${item.reply ? `<div class="ticket-reply"><strong>${icon('check', 14)} 운영팀 답변</strong><p>${escape(item.reply)}</p><small>${showTime(item.repliedAt)}</small></div>` : viewerIsAdmin ? `<form class="stack reply-form" data-form="reply" data-id="${item.id}"><label for="reply-${item.id}" class="sr-only">답변</label><textarea rows="2" id="reply-${item.id}" name="reply" maxlength="500" required placeholder="답변을 입력하세요"></textarea><div class="chips">${['확인 후 처리해 드렸습니다. 이용에 불편을 드려 죄송합니다.', '내 프로필 > 출금 계좌에서 변경하실 수 있습니다.'].map(t => `<button type="button" class="chip" data-action="template" data-target="reply-${item.id}" data-value="${t}">${t.slice(0, 14)}…</button>`).join('')}</div><button type="submit" class="btn primary sm">답변 등록</button></form>` : ''}
    </article>`;
  }).join('')}</div>` : blank('문의 내역이 없습니다.');
  if (viewerIsAdmin) {
    return `<div class="tabs">${[['', '전체'], ['open', '답변 대기'], ['answered', '답변 완료']].map(([v, l]) => `<button type="button" class="tab ${filter === v ? 'active' : ''}" data-action="ui" data-key="ticket" data-value="${v}">${l} <b>${state.tickets.filter(t => !v || t.status === v).length}</b></button>`).join('')}</div>${panel('1:1 문의', list)}`;
  }
  return `<div class="dash-grid two-one">
    <section class="panel"><h2>1:1 문의하기</h2><form class="stack" data-form="ticket">
      <div class="field-grid"><div><label for="ticket-category">문의 유형</label><select name="category" id="ticket-category">${ticketCategories.map(c => `<option>${c}</option>`).join('')}</select></div>
      <div><label for="ticket-transaction">관련 거래 <small class="muted">(선택)</small></label><select name="transaction" id="ticket-transaction"><option value="">선택 안 함</option>${visibleTransactions(state, me).slice(0, 30).map(row => `<option value="${escape(row.id)}">${escape(row.id)} · ${types[row.type]}</option>`).join('')}</select></div></div>
      <label for="ticket-text">문의 내용</label><textarea id="ticket-text" name="message" maxlength="500" rows="5" required placeholder="문의하실 내용을 자세히 적어 주세요."></textarea>
      <button class="btn primary" type="submit">문의 등록 ${icon('send', 16)}</button></form></section>
    <section class="panel contact-card"><span class="feature-icon tone-1">${icon('help', 24)}</span><h2>고객센터 ${escape(state.settings.business?.phone || config.support)}</h2><p class="muted small">평일 10:00 ~ 18:00 (점심 12:00 ~ 13:00)<br>주말·공휴일 휴무 · 1:1 문의는 24시간 접수${state.settings.business?.email ? `<br>${escape(state.settings.business.email)}` : ''}</p></section></div>
    ${panel('내 문의 내역', list)}
    ${panel('자주 묻는 질문', faqList(faqFor(state.settings)))}`;
}

export function profilePage(state, me) {
  const isUser = me.role === 'user';
  return `<div class="dash-grid two-one">
    <section class="panel profile-panel"><div class="profile-current">${avatar(me, 'profile-avatar')}<div><h2>${escape(me.name)}</h2><p>${escape(shownEmail(me))} · ${providerName(me.provider)} 가입</p>
      <div class="profile-actions"><label class="btn outline sm" for="profile-photo">${icon('edit', 16)} 사진 올리기</label><input class="sr-only" id="profile-photo" type="file" accept="image/jpeg,image/png,image/webp">
      ${me.photo || me.photoUrl ? action('사진 삭제', 'remove-photo', '', 'text-btn') : ''}</div><p class="muted small">JPG·PNG·WebP, 8MB 이하. 직접 올린 사진이 캐릭터보다 우선 표시됩니다.</p></div></div>
      <div class="profile-character"><img src="./assets/animal-${animalIndex(me) + 1}.jpg" alt="" loading="lazy"><div><strong>내 캐릭터 · ${animals[animalIndex(me)]}</strong><small>가입할 때 무작위로 정해진 캐릭터예요. 사진을 올리면 사진이 먼저 보이고, 사진을 삭제하면 다시 이 캐릭터가 표시됩니다.</small></div>${me.photo || me.photoUrl ? pill('사진 사용 중', 'complete') : pill('캐릭터 사용 중')}</div>
    </section>
    <div class="side-stack">
      <section class="panel"><h2>기본 정보</h2><form class="stack" data-form="profile"><label for="profile-name">표시 이름</label><input id="profile-name" name="name" required maxlength="24" value="${escape(me.name)}">
        <label for="profile-phone">연락처</label><input id="profile-phone" name="phone" inputmode="tel" maxlength="20" value="${escape(me.phone ?? '')}">
        <label for="profile-email">이메일</label><input id="profile-email" value="${escape(shownEmail(me))}" disabled>
        ${isUser && (me.bank || me.bankRequest) ? '<p class="muted small">출금 계좌를 등록해 이름은 바꿀 수 없습니다.</p>' : ''}
        <button class="btn primary sm" type="submit">저장</button></form></section>
      ${isUser ? `<section class="panel"><h2>알림 설정</h2><form class="stack" data-form="notify">${notifyOptions(state).map(([k, l, note, off]) => `<label class="switch"><input type="checkbox" name="${k}" ${me.notify?.[k] && !off ? 'checked' : ''} ${off ? 'disabled' : ''} data-autosubmit><i></i><span class="switch-text"><span>${l}</span>${note ? `<small class="muted">${note}</small>` : ''}</span></label>`).join('')}</form>
        <p class="muted small">앱 안 알림(종 모양)은 설정과 관계없이 항상 받습니다.</p></section>
      <section class="panel"><h2>출금 계좌</h2>${me.bank ? `<p><b>${escape(me.bank.bank)}</b> ${maskAccount(me.bank.number)} ${pill('인증', 'complete')}</p>` : '<p class="muted small">등록된 계좌가 없습니다.</p>'}${button(me.bank ? '계좌 관리' : '계좌 등록', '#app/user/withdrawal', 'text-btn', 'chevron')}</section>` : ''}
      <section class="panel"><h2>로그인 · 보안</h2><p class="muted small">가입 방법 <b>${providerName(me.provider)}</b>${me.lastLogin ? ' · 최근 로그인 ' + showTime(me.lastLogin) : ''}</p>
        ${me.password ? `<form class="stack" data-form="password"><label for="pw-now">현재 비밀번호</label><input id="pw-now" name="before" type="password" autocomplete="current-password" required><label for="pw-new">새 비밀번호</label><input id="pw-new" name="after" type="password" autocomplete="new-password" required placeholder="영문+숫자 8자 이상"><button class="btn outline sm" type="submit">비밀번호 변경</button></form>` : `<p class="muted small">${escape(providers[me.provider]?.name ?? '')} 계정으로 로그인합니다.</p>`}</section>
      ${loginPanel(state, me)}
      ${!isUser && me.password ? totpPanel(state, me) : ''}
      ${isUser ? deletePanel(state, me) : ''}
    </div></div>`;
}

// 로그인 기록 · 기기 관리: 최근 로그인(시각·기기·IP 일부)과 다른 기기 모두 로그아웃
export const loginRows = (list, limit = 8) => `<ul class="login-list">${list.slice(0, limit).map((item, index) => `<li><span><b>${escape(item.device || '알 수 없는 기기')}</b>${index === 0 ? ' ' + pill('최근', 'complete') : ''}<small>${escape(loginMethodName(item.method))}${maskIp(item.ip) ? ' · ' + escape(maskIp(item.ip)) : ''}</small></span><time>${showTime(item.at)}</time></li>`).join('')}</ul>`;
function loginPanel(state, me) {
  const list = Array.isArray(me.logins) ? me.logins : [];
  const live = state.server?.mode === 'server';
  const others = Math.max(0, (state.sessionCount ?? 1) - 1);
  return `<section class="panel"><div class="panel-head"><h2>로그인 기록</h2>${live ? pill(others ? `다른 기기 ${others}곳 로그인 중` : '이 기기만 로그인 중', others ? 'pending' : 'complete') : ''}</div>
    ${list.length ? loginRows(list) : '<p class="muted small">아직 기록이 없습니다. 다음 로그인부터 기기와 시각이 남습니다.</p>'}
    <p class="muted small">처음 보는 기기에서 로그인하면 알림으로 알려 드려요. 모르는 기록이 있으면 비밀번호를 바꾸고 다른 기기를 모두 로그아웃해 주세요.</p>
    ${live ? action('다른 기기 모두 로그아웃', 'logout-others', others ? '' : 'disabled', 'btn outline sm', 'logout') : ''}</section>`;
}

// 운영진 2단계 인증 (Google Authenticator·Microsoft Authenticator 등 OTP 앱)
function totpPanel(state, me) {
  const live = state.server?.mode === 'server';
  return `<section class="panel"><div class="panel-head"><h2>2단계 인증</h2>${pill(me.totp ? '사용 중' : '꺼짐', me.totp ? 'complete' : 'pending')}</div>
    ${!live ? '<p class="muted small">서버를 실행한 환경(npm run dev)에서 설정할 수 있습니다.</p>'
      : me.totp ? `<p class="muted small">로그인할 때 비밀번호와 함께 인증 앱의 6자리 코드를 입력합니다.</p><form class="stack" data-form="totp-disable"><label for="totp-off">인증 앱 코드</label><input id="totp-off" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required><button class="btn outline sm" type="submit">2단계 인증 끄기</button></form>`
      : `<p class="muted small">비밀번호가 유출되어도 계정을 지킬 수 있도록 인증 앱 코드를 함께 확인합니다. ${me.role === 'admin' ? '<b>최고 관리자는 반드시 켜 두세요.</b>' : ''}</p>${action('2단계 인증 설정', 'totp-setup', '', 'btn primary sm', 'shield')}`}</section>`;
}
function deletePanel(state, me) {
  const left = balances(state, me.id).available;
  return `<details class="panel danger-zone"><summary>회원 탈퇴</summary>
    <p class="muted small">탈퇴하면 이름·이메일·연락처·계좌·웹하드 연결 정보가 즉시 파기되고 다시 되돌릴 수 없습니다. 거래 기록은 관련 법령에 따라 일정 기간 익명으로 보관됩니다.${left > 0 ? ` <b>남은 ${format(left)} P는 소멸됩니다.</b> 출금하거나 쿠폰으로 사용한 뒤 탈퇴해 주세요.` : ''}</p>
    <form class="stack" data-form="delete-account">${me.password ? '<label for="del-pw">비밀번호 확인</label><input id="del-pw" name="password" type="password" autocomplete="current-password" required>' : `<label for="del-confirm">확인을 위해 <b>탈퇴</b>를 입력하세요</label><input id="del-confirm" name="confirm" required>`}
      <label class="check"><input type="checkbox" name="agree" required> 안내 내용을 확인했으며 탈퇴에 동의합니다.</label>
      <button class="btn danger sm" type="submit">탈퇴하기</button></form></details>`;
}

export function notificationList(state, me, limit = 30) {
  const list = notificationsFor(state, me).slice(0, limit);
  return list.length ? `<ul class="notice-list">${list.map(item => `<li class="${item.read ? '' : 'unread'}"><a href="#${item.link}" data-action="close">${icon('bell', 16)}<span>${escape(item.text)}<small>${showTime(item.date)}</small></span></a></li>`).join('')}</ul>` : blank('새 알림이 없습니다.', 'bell');
}

function benefitsPage(state, me) {
  const level = grade(state, me.id);
  const events = activeEvents(state);
  const rewards = visibleTransactions(state, me).filter(row => row.status === 'complete' && !row.clawed && ['reward', 'attendance'].includes(row.type));
  const sum = test => rewards.filter(test).reduce((s, row) => s + row.points, 0);
  const s = state.settings;
  return `<section class="panel grade-hero"><div class="panel-head"><h2>내 등급</h2><span class="grade-badge" style="--c:${level.color}">${icon('trophy', 15)} ${level.name}</span></div>
      <p class="grade-line"><strong>${format(level.exchanged)} P</strong> 누적 교환</p>${progress(level.progress, '다음 등급까지 진행률')}
      <p class="muted small">${level.next ? `<b>${level.next.name}</b>까지 ${format(level.next.min - level.exchanged)} P 남았어요. 교환이 승인될 때마다 누적됩니다.` : (s.gradeFeeDiscount ? '최고 등급입니다. 출금 수수료가 무료예요!' : '최고 등급입니다!')}</p>
      <div class="table-scroll"><table><thead><tr><th>등급</th><th class="numeric">누적 교환 기준</th><th class="numeric">출금 수수료</th><th>상태</th></tr></thead><tbody>${grades.map(g => `<tr class="${g.id === level.id ? 'row-on' : ''}"><td><span class="grade-badge" style="--c:${g.color}">${g.name}</span></td><td class="numeric">${format(g.min)} P 이상</td><td class="numeric">${s.gradeFeeDiscount ? (g.feeRate ? percent(s.withdrawFeeRate * g.feeRate) : '무료') : percent(s.withdrawFeeRate)}</td><td>${g.id === level.id ? pill('현재 등급', 'complete') : g.min > level.exchanged ? `<small class="muted">${format(g.min - level.exchanged)} P 남음</small>` : pill('달성')}</td></tr>`).join('')}</tbody></table></div></section>
    ${panel('진행 중인 이벤트', events.length ? `<div class="card-grid event-grid">${events.map(event => `<article class="event-card"><span class="feature-icon tone-3">${icon('megaphone', 22)}</span><div><h3>${escape(event.title)}</h3><p class="muted small">${escape(state.partners.find(p => p.id === event.partner)?.name ?? '')} · ${event.firstOnly ? '첫 교환' : '모든 교환'} ${event.rate}% 추가 적립${event.until ? ` · ~${event.until.slice(5).replace('-', '.')}` : ''}</p></div>${button('교환하러 가기', '#app/user/exchange', 'btn outline sm', 'arrow')}</article>`).join('')}</div>` : blank('진행 중인 이벤트가 없습니다. 새 이벤트가 열리면 알림으로 알려 드릴게요.', 'megaphone'))}
    <div class="dash-grid two-one">
      <section class="panel"><h2>포인트 모으는 방법</h2><ul class="integration-list">
        <li><span class="feature-icon tone-0">${icon('exchange', 20)}</span><div><strong>웹하드 포인트 교환</strong><small>제휴 웹하드 포인트를 스마일 포인트로 교환 · 등급도 함께 올라요</small></div>${button('교환', '#app/user/exchange', 'text-btn', 'chevron')}</li>
        <li><span class="feature-icon tone-3">${icon('calendar', 20)}</span><div><strong>출석체크${s.attendancePoints ? ` ${format(s.attendancePoints)} P` : ''}</strong><small>${s.attendanceBonus ? `7일 연속 출석하면 보너스 ${format(s.attendanceBonus)} P` : '하루 한 번 출석을 기록해요'}</small></div>${button('출석', '#app/user/attendance', 'text-btn', 'chevron')}</li>
        <li><span class="feature-icon tone-1">${icon('users', 20)}</span><div><strong>친구 초대${s.referralBonus ? ` ${format(s.referralBonus)} P` : ''}</strong><small>${s.referralBonus ? `친구가 ${bonusWhen(s)} 적립${s.referralMonthlyCap ? ` · 한 달 ${format(s.referralMonthlyCap)}명까지` : ''} · ` : ''}내 코드 <code>${me.referral}</code></small></div>${action('코드 복사', 'copy', `data-value="${me.referral}"`, 'text-btn')}</li>
        <li><span class="feature-icon tone-2">${icon('megaphone', 20)}</span><div><strong>교환 이벤트</strong><small>이벤트 기간에 교환하면 승인과 함께 추가 포인트 자동 적립</small></div></li></ul></section>
      <section class="panel"><h2>내가 받은 혜택</h2><ul class="fee-list"><li><span>출석 적립</span><b>${format(sum(row => row.type === 'attendance' || /출석/.test(row.memo ?? '')))} P</b></li><li><span>친구 초대</span><b>${format(sum(row => /추천/.test(row.memo ?? '')))} P</b></li><li><span>가입·이벤트</span><b>${format(sum(row => row.type === 'reward' && !/추천|출석/.test(row.memo ?? '')))} P</b></li><li class="on"><span>혜택 합계</span><b>${format(sum(() => true))} P</b></li></ul></section>
    </div>`;
}

function alertsPage(state, me) {
  const all = notificationsFor(state, me);
  const unread = all.filter(item => !item.read).length;
  return `<div class="summary-strip"><div><span>전체 알림</span><strong>${all.length}건</strong></div><div><span>읽지 않음</span><strong class="${unread ? 'minus' : ''}">${unread}건</strong></div></div>
    ${panel('알림', notificationList(state, me, 100), unread ? action('모두 읽음', 'read-all', '', 'btn outline sm', 'check') : '')}
    <p class="muted small">알림 수신 방법(이메일·문자)은 ${button('내 프로필', '#app/user/profile', 'text-btn', '')}에서 바꿀 수 있습니다.</p>`;
}

// 알림 수신 항목: 메일은 서버에 메일 발송이 설정된 경우에만, 문자는 발송 연동 전이라 준비 중으로 표시한다.
function notifyOptions(state) {
  const server = state.server?.mode === 'server';
  const mail = !!state.server?.mail;
  return [
    ['email', '이메일 알림', server && !mail ? '(메일 발송 연동 준비 중 — 지금은 앱 안 알림만 받아요)' : '출금 완료·확정 승인·쿠폰 등 거래 알림', false],
    ['alimtalk', '거래 알림톡', '쿠폰 발행·출금 입금·출금 반려·충전 완료 안내 (연락처의 휴대폰 번호로 발송)', !state.server?.alimtalk],
    ['sms', '문자 알림', '(문자 발송 연동 준비 중)', true],
    ['marketing', '이벤트·혜택 수신', '광고성 정보 수신 동의', false],
  ];
}
// 이메일 인증 안내 (서버가 이메일 인증을 요구할 때만)
function verifyNotice(state, me) {
  if (!state.server?.emailVerify || me.emailVerified !== false) return '';
  return `<div class="notice-bar warn">${icon('mail', 18)}<span><b>이메일 인증이 필요해요.</b> ${escape(me.email)}로 받은 인증 메일의 링크를 누르면 출금·선물을 이용할 수 있어요.</span>${action('인증 메일 받기', 'verify-email', '', 'btn outline sm')}</div>`;
}
export function userPage(state, me, page, ui) {
  const notice = ['overview', 'withdrawal', 'gift'].includes(page) && !ui.bankEdit ? verifyNotice(state, me) : '';
  return notice + userBody(state, me, page, ui);
}
function userBody(state, me, page, ui) {
  switch (page) {
    case 'overview': return overview(state, me);
    case 'exchange': return exchangePage(state, me);
    case 'withdrawal': return ui.bankEdit ? bankForm(me, true) : withdrawalPage(state, me);
    case 'shop': return shopPage(state, me);
    case 'charge': return chargePage(state, me);
    case 'coupons': return couponsPage(state, me, ui);
    case 'attendance': return attendancePage(state, me);
    case 'gift': return giftPage(state, me);
    case 'benefits': return benefitsPage(state, me);
    case 'alerts': return alertsPage(state, me);
    case 'activity': return activityPage(state, me, ui);
    case 'support': return supportPage(state, me, false, ui);
    case 'profile': return profilePage(state, me);
    default: return '';
  }
}
