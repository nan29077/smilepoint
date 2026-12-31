import { escape, format, icon } from '../catalog.js';
import { account, callPoints, feePercent, kstDay, linkRequests, monthly, series, settleCycles, settlementStatus, unsettledFor, visibleTransactions } from '../state.js';
import { activityFilters, applyFilters, confirmationTable } from './user.js?v=r2701010039';
import { statementsPage } from './settle.js?v=r2701010039';
import { action, ago, avatar, barChart, blank, button, donut, metric, money, moreButton, pageSize, panel, pill, showTime, table, trend } from './ui.js?v=r2701010039';

export const partnerMenu = [
  ['업무', [['overview', 'home', '자사 개요'], ['confirms', 'check', '포인트 확정 요청'], ['requests', 'exchange', '회원 연결·교환'], ['activity', 'file', '거래 내역'], ['members', 'users', '회원 현황']]],
  ['정산·분석', [['statements', 'wallet', '정산서'], ['settlement', 'chart', '정산 및 대사'], ['report', 'activity', '통계 리포트']]],
  ['연동·정책', [['integration', 'key', 'API · 연동'], ['policy', 'settings', '교환 정책']]],
];
export const partnerDescriptions = {
  statements: '스마일 포인트가 발행한 정산서를 확인하고, 금액이 맞으면 확인을, 다르면 이의를 제기하세요.',
  confirms: '회원이 확정한 포인트의 사용 승인 요청을 처리하고, 스마일 포인트로 보낸 전환 내역을 확인하세요.',
  requests: '회원 연결 인증번호와 (이전 방식) 교환 신청을 처리하세요.',
  activity: '자사 교환 거래 전체를 기간·상태별로 조회하세요.',
  members: '자사 포인트를 교환한 회원별 신청·승인 현황을 확인하세요.',
  report: '월별 교환 추이, 승인율, 요일·시간대별 신청 분포를 확인하세요.',
  settlement: '일자별 교환 완료 내역과 정산 예정 금액을 대사하세요.',
  integration: 'API 키, 웹훅, 허용 IP와 최근 API 호출 기록을 관리하세요.',
  policy: '현재 적용 중인 교환 비율과 신청 조건을 확인하세요.',
  profile: '담당자 정보와 프로필 사진을 관리하세요.',
};

const elapsed = rows => {
  const done = rows.filter(row => row.status !== 'pending' && row.updated);
  if (!done.length) return '—';
  const minutes = done.reduce((sum, row) => sum + (new Date(row.updated) - new Date(row.date)) / 60000, 0) / done.length;
  return minutes < 60 ? Math.round(minutes) + '분' : (minutes / 60).toFixed(1) + '시간';
};

export function pendingQueue(state, viewer, rows, { showUser = true, approve = '선택 승인' } = {}) {
  const pending = rows.filter(row => row.status === 'pending');
  return `<section class="panel" data-bulk><div class="panel-head"><h2>처리 대기 ${pill(pending.length + '건', 'pending')}</h2>
      ${pending.length ? `<div class="bulk-actions"><span class="muted small" data-selected-count>0건 선택</span>${action(approve, 'bulk', 'data-value="complete"', 'btn primary sm', 'check')}${action('선택 반려', 'bulk', 'data-value="rejected"', 'btn outline sm', 'close')}</div>` : ''}</div>
      ${table(state, pending, viewer, { select: true, showUser, empty: '처리할 신청이 없습니다. 👏' })}</section>`;
}

function overview(state, me, partner) {
  const rows = visibleTransactions(state, me);
  const today = kstDay();
  const pending = rows.filter(row => row.status === 'pending' && !row.partnerApproved);
  const asks = (state.confirmations ?? []).filter(item => item.partner === partner.id && item.status === 'pending');
  const approvedToday = rows.filter(row => row.status === 'complete' && row.updated && kstDay(row.updated) === today);
  const daily = series(rows.filter(row => row.status !== 'canceled'), 14, row => row.source);
  const thisWeek = daily.slice(7).reduce((s, d) => s + d.value, 0), lastWeek = daily.slice(0, 7).reduce((s, d) => s + d.value, 0);
  const members = new Set(rows.map(row => row.userId)).size;
  const count = status => rows.filter(row => row.status === status).length;
  return `<section class="dash-banner partner-banner"><div><span class="eyebrow">웹하드 관리자 · ${escape(partner.name)}</span>
      <h1>${escape(me.name)}님, ${asks.length ? `사용 승인을 기다리는 포인트 확정 요청이 ${asks.length}건 있어요.` : '지금 처리할 포인트 확정 요청은 없어요.'}</h1><p>승인하면 회원의 사용 가능 포인트로 바뀌고, 그 금액이 스마일 포인트 정산 대상이 됩니다.</p>
      <div class="banner-actions">${button('확정 요청 처리', '#app/partner/confirms', 'btn lime sm', 'check')}${button('정산서 보기', '#app/partner/statements', 'btn ghost sm', 'wallet')}</div></div>
      <span class="partner-logo ${partner.color} xl">${escape(partner.initials)}</span></section>
    <div class="card-grid metrics four">
      ${metric('확정 승인 대기', asks.length + '건', 'clock', `${format(asks.reduce((s, r) => s + r.points, 0))} 스마일 P${pending.length ? ` · 교환 대기 ${pending.length}건` : ''}`, 2)}
      ${metric('오늘 승인', approvedToday.length + '건', 'check', `${format(approvedToday.reduce((s, r) => s + r.source, 0))} P 차감`, 0)}
      ${metric('최근 7일 신청액', format(thisWeek) + ' P', 'activity', '자사 포인트 기준', 1, trend(thisWeek, lastWeek))}
      ${(() => { const open = (state.statements ?? []).filter(item => item.status === 'issued'); const next = open.map(item => item.due).sort()[0]; return metric('입금할 정산금', format(open.reduce((s, r) => s + r.points, 0)) + '원', 'wallet', open.length ? `정산서 ${open.length}건 · 가장 빠른 기한 ${next}` : `평균 처리 ${elapsed(rows)} · 교환 회원 ${members}명`, 3); })()}
    </div>
    <div class="dash-grid two-one">
      ${panel('최근 14일 교환 신청액', barChart(daily, { tone: 'blue' }))}
      ${panel('처리 현황', donut([{ label: '확정 완료', value: count('complete'), color: '#18563e' }, { label: '승인 대기', value: count('confirming') + count('pending'), color: '#f0a43a' }, { label: '미확정', value: count('held'), color: '#6f86d6' }, { label: '반려', value: count('rejected'), color: '#d65a5a' }, { label: '취소', value: count('canceled'), color: '#a9b6af' }], `<strong>${rows.length}</strong><small>전체 건</small>`))}
    </div>
    <div class="dash-grid two-one">
      ${panel('사용 승인 대기', confirmationTable(state, asks.slice(0, 6), { actions: true }), button('전체 보기', '#app/partner/confirms', 'text-btn', 'chevron'))}
      ${apiStatus(state, partner)}
        ${button('API · 연동 관리', '#app/partner/integration', 'text-btn', 'chevron')}</section>
    </div>`;
}

const settleLabel = { match: ['일치', 'complete'], mismatch: ['불일치', 'rejected'], unconfirmed: ['미확인', 'pending'], empty: ['거래 없음', 'canceled'] };
function apiStatus(state, partner) {
  const logs = (state.apiLogs ?? []).filter(item => item.partner === partner.id);
  const call = partner.flow === 'call';
  // 호출 방식: 우리가 부른 조회·교환신청(call)과 상태 통지(webhook) 기준으로 본다. 응답 없음(0)은 실패로 표시한다.
  const api = logs.filter(item => item.source === (call ? 'call' : 'partner-api')), hooks = logs.filter(item => item.source === 'webhook');
  const avg = list => list.length ? Math.round(list.slice(0, 20).reduce((s, l) => s + (l.ms ?? 0), 0) / Math.min(list.length, 20)) + 'ms' : '';
  const ok = list => list.length && list[0].status >= 200 && list[0].status < 300;
  const line = (label, list) => `<li><i class="${!list.length ? 'idle' : ok(list) ? 'ok' : 'bad'}"></i>${label}<small>${list.length ? `${ok(list) ? '정상' : '실패'} · 평균 ${avg(list)} · ${ago(list[0].date)}` : '기록 없음'}</small></li>`;
  const overall = !api.length && !hooks.length ? pill('기록 없음') : (api.length && !ok(api)) || (hooks.length && !ok(hooks)) ? pill('확인 필요', 'pending') : pill('정상', 'complete');
  return `<section class="panel api-status"><div class="panel-head"><h2>연동 상태</h2>${overall}</div>
        <ul class="status-list">${call ? line('스마일 → 웹하드 조회·교환신청 호출', api) + line('스마일 → 웹하드 상태 통지', hooks) : line('제휴사 → 스마일 API 호출', api) + line('스마일 → 제휴사 웹훅', hooks)}</ul>
`;
}

export function settlementTable(state, partners, days, { canConfirm = false } = {}) {
  const dates = Array.from({ length: days }, (_, i) => kstDay(Date.now() - i * 86400000));
  const cells = partners.flatMap(partner => dates.map(date => ({ partner, date, ...settlementStatus(state, partner.id, date) })));
  const active = cells.filter(cell => cell.status !== 'empty' || cell.theirs);
  const byPartner = partners.map(partner => {
    const list = cells.filter(cell => cell.partner.id === partner.id);
    return { partner, count: list.reduce((s, c) => s + c.ours.count, 0), source: list.reduce((s, c) => s + c.ours.amount, 0), points: list.reduce((s, c) => s + c.ours.points, 0),
      mismatch: list.filter(c => c.status === 'mismatch').length, unconfirmed: list.filter(c => c.status === 'unconfirmed').length };
  });
  const total = byPartner.reduce((acc, row) => ({ count: acc.count + row.count, source: acc.source + row.source, points: acc.points + row.points, mismatch: acc.mismatch + row.mismatch }), { count: 0, source: 0, points: 0, mismatch: 0 });
  const result = row => row.mismatch ? pill(`불일치 ${row.mismatch}일`, 'rejected') : row.unconfirmed ? pill(`미확인 ${row.unconfirmed}일`, 'pending') : pill(row.count ? '일치' : '거래 없음', row.count ? 'complete' : 'canceled');
  return `<div class="summary-strip"><div><span>정산 기간</span><strong>최근 ${days}일</strong></div><div><span>완료 건수</span><strong>${total.count}건</strong></div><div><span>제휴 포인트 차감</span><strong>${format(total.source)} P</strong></div><div><span>정산 예정 금액</span><strong>${format(total.points)}원</strong></div><div><span>불일치</span><strong class="${total.mismatch ? 'minus' : ''}">${total.mismatch}일</strong></div></div>
    <section class="panel" data-csv><div class="panel-head"><h2>제휴사별 대사</h2>${action('CSV', 'csv', 'data-name="정산대사"', 'btn outline sm', 'download')}</div>
      <div class="table-scroll"><table><thead><tr><th>제휴사</th><th class="numeric">완료 건</th><th class="numeric">제휴 포인트 차감</th><th class="numeric">스마일 포인트 지급</th><th class="numeric">정산 금액(원)</th><th>대사 결과</th></tr></thead>
      <tbody>${byPartner.map(row => `<tr><td><strong>${escape(row.partner.name)}</strong><small>${row.partner.flow === 'call' ? '수수료 ' + feePercent(row.partner) + '%' : row.partner.divisor + ':1'}</small></td><td class="numeric">${row.count}</td><td class="numeric">${format(row.source)}</td><td class="numeric">${format(row.points)}</td><td class="numeric">${format(row.points)}</td><td>${result(row)}</td></tr>`).join('')}</tbody></table></div></section>
    <section class="panel" data-csv><div class="panel-head"><h2>일자별 대사</h2>${action('CSV', 'csv', 'data-name="일자별정산"', 'btn outline sm', 'download')}</div>
      <p class="muted small">제휴사가 자사 장부의 일자별 차감 합계를 확인(화면 또는 <code>POST /api/v1/settlements/{날짜}</code>)하면 스마일 포인트 원장과 비교합니다.</p>
      ${active.length ? `<div class="table-scroll"><table><thead><tr><th>일자</th>${partners.length > 1 ? '<th>제휴사</th>' : ''}<th class="numeric">우리 집계</th><th class="numeric">제휴사 확인</th><th>결과</th>${canConfirm ? '<th><span class="sr-only">확인</span></th>' : ''}</tr></thead><tbody>${active.map(cell => `<tr>
        <td>${cell.date}</td>${partners.length > 1 ? `<td>${escape(cell.partner.name)}</td>` : ''}<td class="numeric">${cell.ours.count}건 · ${format(cell.ours.amount)} P</td>
        <td class="numeric">${cell.theirs ? `${cell.theirs.count}건 · ${format(cell.theirs.amount)} P` : '—'}</td>
        <td>${pill(settleLabel[cell.status][0] + (cell.status === 'mismatch' ? ` (${cell.diff > 0 ? '+' : ''}${format(cell.diff)} P)` : ''), settleLabel[cell.status][1])}</td>
        ${canConfirm ? `<td>${cell.date === kstDay() ? '<small class="muted">집계 중</small>' : action(cell.theirs ? '다시 확인' : '확인', 'settle', `data-id="${cell.date}" data-count="${cell.ours.count}" data-amount="${cell.ours.amount}"`, 'text-btn')}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : blank('대사할 거래가 없습니다.')}</section>`;
}

// 호출 방식(포인트리 호환 규격 등) 웹하드의 연동 화면: 우리 서버가 웹하드의 호출 주소를 부르므로, API 키·웹훅 대신 호출 규격과 기록을 보여 준다.
function callIntegration(state, partner) {
  const live = state.server?.mode === 'server';
  const base = live ? (globalThis.location?.origin ?? '') : 'https://api.smilepoint.kr';
  const logs = (state.apiLogs ?? []).filter(item => item.partner === partner.id).slice(0, 20);
  const hooks = (state.webhooks ?? []).filter(item => item.partner === partner.id && item.event.startsWith('transfer.')).slice(0, 10);
  const label = { 'transfer.approved': '매체승인 (S)', 'transfer.completed': '교환완료 (Y)', 'transfer.canceled': '신청취소 (C)' };
  const hookPill = h => pill({ delivered: '전달 완료', failed: '전달 실패', retry: '재시도 대기', queued: live ? '전송 대기' : '데모: 전송 안 함', skipped: '보내지 않음' }[h.status] ?? h.status, { delivered: 'complete', failed: 'rejected', retry: 'pending', queued: 'pending' }[h.status] ?? 'canceled');
  const calls = [['포인트 조회', 'user_id, user_pass', 'user_op=C · user_mode=U', '보유 포인트 응답'], ['교환신청', 'user_id, user_pass, user_point, ex_code', 'ex_status=N · user_op=M · user_mode=U', 'user_point만큼 차감'],
    ['매체승인', 'ex_code', 'ex_status=S · user_op=D · user_mode=A', '상태 기록'], ['신청취소', 'ex_code', 'ex_status=C · user_op=P · user_mode=A', '차감한 포인트 복원'], ['교환완료', 'ex_code', 'ex_status=Y · user_op=D · user_mode=A', '상태 기록']];
  return `<div class="notice-bar ok">${icon('link', 18)}<span><b>포인트리 호환 규격</b> 스마일 포인트 서버가 귀사의 호출 주소를 직접 부르는 방식입니다. 귀사에서 스마일 포인트 API를 호출하거나 웹훅을 받을 필요가 없습니다.</span></div>
    <div class="dash-grid two-one">
    <section class="panel"><div class="panel-head"><h2>연동 설정</h2>${pill(partner.callUrl ? '호출 주소 등록됨' : '호출 주소 미등록', partner.callUrl ? 'complete' : 'rejected')}</div>
      <dl class="mini-dl"><div><dt>호출 주소</dt><dd>${partner.callUrl ? `<code>${escape(partner.callUrl)}</code>` : '운영팀에 전달해 주세요'}</dd></div><div><dt>디코딩 주소</dt><dd><code>${escape(base)}/api/v1/dec</code></dd></div><div><dt>허용 IP (귀사 서버)</dt><dd>${partner.ip ? escape(partner.ip) : '미등록 — 디코딩 주소가 응답하지 않습니다'}</dd></div><div><dt>전환 수수료</dt><dd>${feePercent(partner)}%</dd></div><div><dt>포인트 확정</dt><dd>${partner.autoApprove ? '자동 승인' : '이 대시보드에서 승인'}</dd></div></dl>
      <p class="muted small">호출 주소·허용 IP·수수료는 스마일 포인트 운영팀이 등록합니다. 변경이 필요하면 운영팀에 알려 주세요.</p></section>
    <section class="panel"><h2>귀사에서 준비할 것</h2><ul class="guide-list"><li>스마일 포인트 서버 IP를 호출 주소의 <b>접근 허용 IP</b>에 추가 (IP는 운영팀이 안내)</li><li><code>user_id</code> · <code>user_pass</code> · <code>ex_code</code>는 암호화되어 전달됩니다. 위 <b>디코딩 주소</b>에 <code>data</code>(여러 값이면 <code>dlm</code> 구분자와 함께)로 보내 풀어 쓰세요. 값은 10분 동안만 풀립니다.</li><li>모든 호출에 XML로 응답: <code>&lt;information&gt;&lt;result&gt;00&lt;/result&gt;&lt;point&gt;잔여 포인트&lt;/point&gt;&lt;/information&gt;</code></li><li>같은 <code>ex_code</code>의 교환신청이 다시 오면 한 번만 차감</li></ul></section>
    </div>
    <section class="panel"><h2>호출 종류</h2><div class="table-scroll"><table><thead><tr><th>구분</th><th>보내는 값</th><th>고정 값</th><th>귀사 처리</th></tr></thead><tbody>${calls.map(([name, values, fixed, todo]) => `<tr><td><strong>${name}</strong></td><td><code>${values}</code></td><td><code>${fixed}</code></td><td>${todo}</td></tr>`).join('')}</tbody></table></div></section>
    <div class="dash-grid two-one">
      ${panel('최근 호출 기록', logs.length ? `<div class="table-scroll"><table><thead><tr><th>시각</th><th>구분</th><th>호출</th><th>HTTP</th><th class="numeric">응답 시간</th></tr></thead><tbody>${logs.map(item => `<tr><td>${showTime(item.date)}</td><td>${item.source === 'partner-api' ? '귀사 → 스마일' : '스마일 → 귀사'}</td><td><code>${escape(item.path)}</code></td><td>${item.status || '응답 없음'}</td><td class="numeric">${item.ms} ms</td></tr>`).join('')}</tbody></table></div>` : blank('호출 기록이 없습니다.', 'send'))}
      ${panel('최근 상태 통지', hooks.length ? `<ul class="link-list">${hooks.map(h => `<li><div><strong>${label[h.event] ?? escape(h.event)}</strong><small>교환 고유키 ${escape(h.data?.transferId ?? '')} · ${showTime(h.date)}${h.error ? ' · ' + escape(h.error) : ''}</small></div>${hookPill(h)}</li>`).join('')}</ul>` : blank('보낸 통지가 없습니다.', 'send'))}
    </div>`;
}
function integration(state, me, partner, ui) {
  if (partner.flow === 'call') return callIntegration(state, partner);
  // 운영 모드에서 2단계 인증을 켜기 전에는 서버가 키를 보내지 않는다 (keyLocked).
  const locked = !!partner.keyLocked;
  if (locked) ui = { ...ui, reveal: '' };
  const key = locked ? escape(partner.apiKeyHint ?? '') + '•'.repeat(16) : ui.reveal ? partner.apiKey : partner.apiKey.slice(0, 12) + '•'.repeat(16) + partner.apiKey.slice(-4);
  const logs = (state.apiLogs ?? []).filter(item => item.partner === partner.id).slice(0, 15);
  const hooks = (state.webhooks ?? []).filter(item => item.partner === partner.id).slice(0, 8);
  const live = state.server?.mode === 'server';
  const base = live ? (globalThis.location?.origin ?? '') : 'https://api.smilepoint.kr';
  const hookPill = h => pill({ delivered: '전송 완료', failed: '전송 실패', retry: '재시도 대기', queued: live ? '전송 대기' : '데모: 전송 안 함', skipped: '보내지 않음' }[h.status] ?? h.status, { delivered: 'complete', failed: 'rejected', retry: 'pending', queued: 'pending' }[h.status] ?? 'canceled');
  return `<div class="notice-bar ${live ? 'ok' : ''}">${icon(live ? 'check' : 'alert', 18)}<span>${live ? `<b>서버 연결됨</b> 아래 API는 지금 이 서버(${escape(globalThis.location?.host ?? '')})에서 실제로 호출할 수 있습니다.` : '<b>데모 모드</b> 브라우저 저장소로 동작 중입니다. <code>npm run dev</code>로 서버를 실행하면 실제 API와 웹훅이 동작합니다.'}</span></div>
    <div class="dash-grid two-one">
    <section class="panel"><div class="panel-head"><h2>API 키</h2>${pill('운영 키', 'complete')}</div>
      <div class="code-box wide"><code>${key}</code>${locked ? '' : action(ui.reveal ? '숨기기' : '보기', 'ui', `data-key="reveal" data-value="${ui.reveal ? '' : '1'}"`, 'btn outline sm', 'eye') + action('복사', 'copy', `data-value="${partner.apiKey}"`, 'btn outline sm', 'copy')}</div>
      ${locked ? `<p class="small warn-text">${icon('lock', 14)} 2단계 인증을 켜면 API 키와 웹훅 서명 키를 보고 복사할 수 있습니다. <a href="#app/partner/profile">인증 설정하기</a></p>` : ''}
      <p class="muted small">키는 서버 간 통신에만 사용하고 외부에 노출하지 마세요. 재발급하면 이전 API 키와 웹훅 서명 키가 함께 즉시 폐기됩니다.${partner.ip ? ` 허용 IP: <code>${escape(partner.ip)}</code>` : ''}</p>
      ${action('키 재발급', 'regen-key', '', 'btn outline sm', 'refresh')}
      <hr><form class="stack" data-form="webhook"><label for="webhook">웹훅 수신 URL</label><div class="inline-field"><input id="webhook" name="url" value="${escape(partner.webhook)}" required placeholder="https://"><button class="btn primary sm" type="submit">저장</button></div></form>
      <div class="stack" style="margin-top:12px"><label>웹훅 서명 키</label><div class="code-box wide"><code>${locked ? 'whsec_' + '•'.repeat(16) : ui.reveal ? escape(partner.webhookSecret ?? '') : escape(String(partner.webhookSecret ?? '').slice(0, 10)) + '•'.repeat(16)}</code>${locked ? '' : action('복사', 'copy', `data-value="${escape(partner.webhookSecret ?? '')}"`, 'btn outline sm', 'copy')}</div></div>
      <div class="hook-actions">${action('웹훅 테스트 전송', 'test-webhook', '', 'btn outline sm', 'send')}<span class="muted small">헤더 <code>X-SmilePoint-Timestamp</code>(초) · <code>X-SmilePoint-Signature: sha256=HMAC(서명 키, 타임스탬프 + "." + 본문)</code> — 시각이 5분 넘게 차이 나면 버리세요</span></div></section>
    <section class="panel"><h2>API 명세</h2><ul class="endpoint-list">
      <li><b class="post">POST</b><code>/api/v1/transfers</code><small>포인트 전환 전송 · 본문 <code>{"transferId":"자사 거래번호","member":"회원 아이디","source":10000,"points":5000}</code> (source=회원 차감 포인트, points=수수료를 뺀 전환 포인트) · 같은 transferId는 한 번만 적립</small></li>
      <li><b class="get">GET</b><code>/api/v1/transfers?status=unconfirmed</code><small>전환 목록 (unconfirmed · confirming · confirmed · canceled) · <code>GET /api/v1/transfers/{transferId}</code> 단건</small></li>
      <li><b class="post">POST</b><code>/api/v1/transfers/{transferId}/cancel</code><small>아직 확정하지 않은 미확정 포인트 취소 · 본문 <code>{"reason":"사유"}</code></small></li>
      <li><b class="get">GET</b><code>/api/v1/confirmations?status=pending&amp;limit=100&amp;offset=0</code><small>회원이 확정한 포인트의 사용 승인 요청 목록 (웹훅 <code>points.confirm_requested</code>로도 전달) · 응답의 <code>next</code>로 다음 페이지</small></li>
      <li><b class="post">POST</b><code>/api/v1/confirmations/{id}/approve</code><small>사용 승인 · 회원 사용 가능 포인트로 전환 (다시 호출해도 한 번만 반영)</small></li>
      <li><b class="post">POST</b><code>/api/v1/confirmations/{id}/reject</code><small>사용 거절 · 포인트는 회원의 미확정으로 복귀 · 본문 <code>{"reason":"사유"}</code></small></li>
      <li><b class="get">GET</b><code>/api/v1/exchanges?status=pending&amp;limit=100&amp;offset=0</code><small>자사 교환 신청 목록 · 응답의 <code>next</code>로 다음 페이지</small></li>
      <li><b class="post">POST</b><code>/api/v1/exchanges/{id}/approve</code><small>승인 · 회원 포인트 적립 (고액·일일 한도 초과 건은 <code>review.status=admin_review</code>로 2차 승인 대기)</small></li>
      <li><b class="post">POST</b><code>/api/v1/exchanges/{id}/reject</code><small>반려 · 본문 <code>{"reason":"사유"}</code></small></li>
      <li><b class="post">POST</b><code>/api/v1/exchanges/{id}/reverse</code><small>완료 30일 이내 교환 회수 · 본문 <code>{"reason":"사유"}</code></small></li>
      <li><b class="get">GET</b><code>/api/v1/link-requests</code><small>회원 연결 인증번호 목록 (웹하드 쪽지 등으로 해당 회원에게만 전달)</small></li>
      <li><b class="get">GET</b><code>/api/v1/statements</code><small>정산서 목록 (발행·입금·취소 상태 · 웹훅 <code>settlement.*</code>로도 전달)</small></li>
      <li><b class="post">POST</b><code>/api/v1/statements/{id}/confirm</code><small>정산서 확인 · 금액에 이의가 있으면 <code>/dispute</code>에 본문 <code>{"message":"내용"}</code></small></li>
      <li><b class="get">GET</b><code>/api/v1/settlements?date=YYYY-MM-DD</code><small>일자별 대사 자료</small></li>
      <li><b class="post">POST</b><code>/api/v1/settlements/{YYYY-MM-DD}</code><small>자사 합계 제출 <code>{"count":0,"amount":0}</code> → 일치/불일치</small></li></ul>
      <p class="muted small">웹훅 이벤트: <code>points.confirm_requested</code> <code>points.confirm_approved</code> <code>points.confirm_rejected</code> <code>member.link_requested</code> <code>member.linked</code> <code>member.unlinked</code> <code>exchange.requested</code> <code>exchange.canceled</code> <code>exchange.completed</code> <code>exchange.rejected</code> <code>exchange.reversed</code> <code>settlement.issued</code> <code>settlement.adjusted</code> <code>settlement.paid</code> <code>settlement.canceled</code> <code>ping</code> · 본문 <code>{id, event, data, createdAt, sentAt}</code> · 먼저 생긴 이벤트부터 전송, 재시도로 늦게 올 수 있으니 <code>id</code>로 중복을 거르고 <code>createdAt</code>으로 순서 판단 · 실패하면 30초·2분·10분·30분 뒤 다시 보내 모두 5번 시도 · 못 받은 이벤트는 조회 API로 확인</p>
      <p class="muted small"><b>웹훅 응답으로 바로 승인·거절${partner.instantReply ? ' (사용 중)' : ' (선택 · 운영팀에 요청)'}</b>: <code>points.confirm_requested</code>·<code>exchange.requested</code> 웹훅에 <code>{"result":"approved"}</code> 또는 <code>{"result":"rejected","reason":"사유"}</code>로 답하면 승인 API를 따로 호출하지 않아도 됩니다. 켜지 않은 상태에서는 응답 본문을 보지 않고 2xx 여부만 확인합니다.</p>
      <p class="muted small"><b>요청 서명${partner.signedRequests ? ' (필수로 설정됨)' : ' (선택)'}</b>: <code>X-SmilePoint-Timestamp</code>(유닉스 초)와 <code>X-SmilePoint-Signature: sha256=HMAC(서명 키, 타임스탬프.메서드.경로?쿼리.본문)</code>을 함께 보내면 키가 유출돼도 요청을 위조할 수 없습니다. 같은 서명은 한 번만 받으므로(<code>409 replayed_request</code>) 재시도할 때는 타임스탬프를 새로 만들어 다시 서명하세요. 같은 <code>transferId</code>를 다른 회원·금액으로 다시 보내면 <code>409 transfer_conflict</code>로 거절합니다.</p>
      <pre class="code-sample">curl -H "X-Api-Key: ${ui.reveal ? partner.apiKey : 'sp_live_…'}" \\
  -H "Content-Type: application/json" \\
  -d '{"transferId":"GF-1001","member":"회원아이디","source":10000,"points":5000}' \\
  "${base}/api/v1/transfers"</pre></section></div>
    <div class="dash-grid two-one">
    <section class="panel"><div class="panel-head"><h2>최근 API 호출</h2>${pill(live ? '실시간 기록' : '샘플 기록', live ? 'complete' : 'pending')}</div>
      ${logs.length ? `<div class="table-scroll"><table><thead><tr><th>시각</th><th>구분</th><th>요청</th><th>응답</th><th class="numeric">지연</th></tr></thead><tbody>${logs.map(log => `<tr><td>${showTime(log.date)}</td><td>${pill(log.source === 'webhook' ? '웹훅' : 'API', log.source === 'webhook' ? 'pending' : 'plain')}</td><td><code>${escape(log.method)} ${escape(log.path)}</code></td><td>${pill(log.status ? String(log.status) : '연결 실패', log.status >= 200 && log.status < 300 ? 'complete' : 'rejected')}</td><td class="numeric">${log.ms ?? '—'}ms</td></tr>`).join('')}</tbody></table></div>` : blank('호출 기록이 없습니다.')}</section>
    <section class="panel"><h2>웹훅 전송</h2>${hooks.length ? `<ul class="hook-list">${hooks.map(h => `<li><div><code>${escape(h.event)}</code><small>${showTime(h.date)} · ${h.attempts ?? 0}회 시도${h.error ? ' · ' + escape(h.error) : ''}</small></div>${hookPill(h)}</li>`).join('')}</ul>` : blank('전송 기록이 없습니다.', 'send')}</section></div>`;
}

function policy(state, partner) {
  return `<div class="dash-grid two-one"><section class="panel"><div class="panel-head"><h2>${escape(partner.name)} 교환 정책</h2>${pill(partner.active ? '운영 중' : '일시 중지', partner.active ? 'complete' : 'rejected')}</div>
    <div class="form-summary"><div><span>연동 방식</span><strong>${partner.flow === 'call' ? '회원이 스마일 포인트에서 전환 신청 → 웹하드 차감 → 회원 확정' : partner.flow === 'pull' ? '스마일 포인트에서 교환 신청 → 웹하드 승인' : '웹하드에서 전환 → 회원 확정 → 웹하드 사용 승인'}</strong></div><div><span>전환 수수료</span><strong>${feePercent(partner)}% ${partner.flow === 'call' ? '(웹하드는 신청 금액을 그대로 차감, 스마일 포인트가 수수료를 빼고 적립)' : '(웹하드에서 차감 후 전송)'}</strong></div>${partner.flow === 'call' ? `<div><span>포인트 확정</span><strong>${partner.autoApprove ? '자동 승인' : '담당자 승인'}</strong></div>` : `<div><span>교환 비율</span><strong>${partner.divisor} P → 1 스마일 P</strong></div>`}<div><span>최소 신청 금액</span><strong>${format(partner.min)} P</strong></div><div><span>교환 대상</span><strong>${escape(partner.type)}</strong></div><div><span>안내 승인 시간</span><strong>${escape(partner.approval)}</strong></div><div><span>일일 승인 한도</span><strong>${partner.dailyLimit ? format(partner.dailyLimit) + ' 스마일 P' : '제한 없음'}</strong></div><div><span>2차 승인 기준</span><strong>${partner.reviewOver ? format(partner.reviewOver) + ' 스마일 P 초과' : '없음'}</strong></div><div><span>신용 한도 (미입금 정산금)</span><strong>${partner.creditLimit ? `${format(unsettledFor(state, partner.id))} / ${format(partner.creditLimit)}원` : '제한 없음'}</strong></div><div><span>정산 기준</span><strong>사용 승인된 스마일 1 P = 1원</strong></div><div><span>정산 주기 · 입금 기한</span><strong>${escape(settleCycles[partner.settleCycle ?? 'monthly'] ?? '월 1회')} · 정산서 발행일로부터 ${partner.settleDue ?? 10}일</strong></div></div>
    <p class="muted small">고액이거나 하루 승인 합계가 한도를 넘는 교환·포인트 확정, 미입금 정산금이 신용 한도를 넘는 승인은 스마일 포인트 운영팀의 2차 승인 후 적립됩니다. 정산금이 입금되면 신용 한도가 다시 늘어납니다.</p>
    <p class="muted small">정책 변경은 계약 조건에 따라 최고 관리자가 반영합니다. 변경이 필요하면 운영팀(partner@smilepoint.kr)에 요청해 주세요.</p></section>
    <section class="panel"><h2>교환 예시</h2><ul class="fee-list">${[10000, 50000, 100000].map(v => `<li><span>${format(v)} P 교환</span><b>${format(partner.flow === 'call' ? callPoints(partner, v) : Math.floor(v / partner.divisor))} 스마일 P</b></li>`).join('')}</ul></section></div>`;
}

function memberStats(rows) {
  const map = new Map();
  for (const row of rows) {
    const item = map.get(row.userId) ?? { userId: row.userId, member: row.member ?? '', count: 0, done: 0, rejected: 0, pending: 0, source: 0, first: row.date, last: row.date };
    item.count++;
    if (row.status === 'complete') { item.done++; if (!row.reversed) item.source += row.source; }
    if (row.status === 'rejected') item.rejected++;
    if (row.status === 'pending') item.pending++;
    if (row.date > item.last) item.last = row.date;
    if (row.date < item.first) item.first = row.date;
    if (!item.member && row.member) item.member = row.member;
    map.set(row.userId, item);
  }
  return [...map.values()].sort((a, b) => b.source - a.source || b.last.localeCompare(a.last));
}

function membersPage(state, me, ui) {
  const all = memberStats(visibleTransactions(state, me));
  const q = (ui.q ?? '').trim().toLowerCase();
  const list = all.filter(item => !q || ((account(state, item.userId)?.name ?? '') + item.member).toLowerCase().includes(q));
  const month = kstDay().slice(0, 7);
  const total = all.reduce((sum, item) => sum + item.source, 0);
  const limit = pageSize(ui);
  return `<div class="summary-strip"><div><span>교환 회원</span><strong>${all.length}명</strong></div><div><span>이번 달 신규</span><strong>${all.filter(item => kstDay(item.first).startsWith(month)).length}명</strong></div><div><span>재교환 회원</span><strong>${all.filter(item => item.count > 1).length}명</strong></div><div><span>회원당 평균 차감</span><strong>${format(all.length ? Math.round(total / all.length) : 0)} P</strong></div></div>
    <div class="filters"><label class="search-field">${icon('search', 18)}<span class="sr-only">회원 검색</span><input type="search" data-ui="q" value="${escape(ui.q ?? '')}" placeholder="회원 이름, 웹하드 아이디"></label>${action('CSV', 'csv', 'data-name="교환회원"', 'btn outline sm', 'download')}</div>
    <section class="panel" data-csv>${list.length ? `<div class="table-scroll"><table><thead><tr><th>회원</th><th>웹하드 아이디</th><th class="numeric">신청</th><th class="numeric">승인</th><th class="numeric">반려</th><th class="numeric">누적 차감</th><th>최근 신청</th></tr></thead>
      <tbody>${list.slice(0, limit).map(item => { const a = account(state, item.userId); return `<tr><td><div class="cell-user">${a ? avatar(a, 'sm') : ''}<span><strong>${escape(a?.name ?? '탈퇴 회원')}</strong>${item.pending ? `<small>대기 ${item.pending}건</small>` : ''}</span></div></td><td><code>${escape(item.member || '—')}</code></td><td class="numeric">${item.count}</td><td class="numeric">${item.done}</td><td class="numeric ${item.rejected ? 'minus' : ''}">${item.rejected}</td><td class="numeric">${format(item.source)} P</td><td>${showTime(item.last)}</td></tr>`; }).join('')}</tbody></table></div>${moreButton(list.length, limit)}` : blank('조건에 맞는 회원이 없습니다.', 'users')}</section>`;
}

const kst = value => new Date(Date.parse(value) + 9 * 3600000);
function reportPage(state, me, partner) {
  const rows = visibleTransactions(state, me);
  const done = rows.filter(row => row.status === 'complete');
  const rejected = rows.filter(row => row.status === 'rejected').length;
  const decided = done.length + rejected;
  // 금액은 회수된 교환을 빼고, 승인된 날의 달로 나눈다. 정산 금액은 실제로 적립한 스마일 포인트 합계(정산서와 같은 기준)다.
  const billed = done.filter(row => !row.reversed).map(row => ({ ...row, date: row.updated ?? row.date }));
  const byMonth = monthly(billed, 6, row => row.source);
  const payMonth = monthly(billed, 6, row => row.points);
  const countMonth = monthly(rows, 6, () => 1);
  const days = ['일', '월', '화', '수', '목', '금', '토'].map((label, i) => ({ label, value: rows.filter(row => kst(row.date).getUTCDay() === i).length }));
  const slots = [['새벽 (0~6시)', 0], ['오전 (6~12시)', 6], ['오후 (12~18시)', 12], ['저녁 (18~24시)', 18]].map(([label, from]) => [label, rows.filter(row => { const h = kst(row.date).getUTCHours(); return h >= from && h < from + 6; }).length]);
  const busiest = Math.max(1, ...slots.map(([, count]) => count));
  const top = memberStats(rows).slice(0, 5);
  return `<div class="summary-strip"><div><span>누적 신청</span><strong>${rows.length}건</strong></div><div><span>승인율</span><strong>${decided ? Math.round(done.length / decided * 100) : 0}%</strong></div><div><span>평균 처리 시간</span><strong>${elapsed(rows)}</strong></div><div><span>누적 차감 포인트</span><strong>${format(billed.reduce((s, r) => s + r.source, 0))} P</strong></div><div><span>누적 정산 금액</span><strong>${format(billed.reduce((s, r) => s + r.points, 0))}원</strong></div></div>
    <div class="dash-grid two-one">
      ${panel('월별 승인 포인트 (최근 6개월)', barChart(byMonth, { tone: 'blue' }))}
      ${panel('요일별 신청 건수', barChart(days, { unit: '건', height: 150 }))}
    </div>
    <div class="dash-grid two-one">
      <section class="panel" data-csv><div class="panel-head"><h2>월별 집계</h2>${action('CSV', 'csv', 'data-name="월별집계"', 'btn outline sm', 'download')}</div><div class="table-scroll"><table><thead><tr><th>월</th><th class="numeric">신청 건</th><th class="numeric">승인 차감 포인트</th><th class="numeric">정산 금액(원)</th></tr></thead><tbody>${byMonth.map((m, i) => `<tr><td>${m.key}</td><td class="numeric">${countMonth[i].value}</td><td class="numeric">${format(m.value)}</td><td class="numeric">${format(payMonth[i].value)}</td></tr>`).reverse().join('')}</tbody></table></div></section>
      <div class="side-stack">
        <section class="panel"><h2>시간대별 신청</h2><ul class="bar-list">${slots.map(([label, count]) => `<li><span>${label}</span><i><b style="width:${count / busiest * 100}%"></b></i><strong>${count}건</strong></li>`).join('')}</ul></section>
        ${panel('교환 상위 회원', top.length ? `<ul class="link-list">${top.map(item => { const a = account(state, item.userId); return `<li>${a ? avatar(a, 'sm') : ''}<div><strong>${escape(a?.name ?? '탈퇴 회원')}</strong><small>${escape(item.member)} · ${item.done}건</small></div><b>${format(item.source)} P</b></li>`; }).join('')}</ul>` : blank('교환 내역이 없습니다.'), button('회원 현황', '#app/partner/members', 'text-btn', 'chevron'))}
      </div>
    </div>`;
}

function confirmsPage(state, me, partner, ui) {
  const list = (state.confirmations ?? []).filter(item => item.partner === partner.id);
  const pending = list.filter(item => item.status === 'pending');
  const rows = visibleTransactions(state, me).filter(row => row.flow === 'push');
  const sum = status => rows.filter(row => row.status === status).reduce((s, row) => s + row.points, 0);
  const demo = state.server?.demo !== false;
  return `<div class="summary-strip"><div><span>승인 대기</span><strong class="${pending.length ? 'minus' : ''}">${pending.length}건 · ${format(pending.reduce((s, r) => s + r.points, 0))} P</strong></div><div><span>회원 미확정 보유</span><strong>${format(sum('held'))} P</strong></div><div><span>확정 완료(정산 대상)</span><strong>${format(sum('complete'))} P</strong></div><div><span>승인 방식</span><strong>${partner.flow === 'call' ? (partner.autoApprove ? '자동 승인' : '담당자 승인') : demo ? (partner.demoAutoApprove ? '자동 승인(데모)' : '담당자 승인') : 'API 승인'}</strong></div></div>
    ${panel('사용 승인 대기', confirmationTable(state, pending, { actions: true }), pending.length > 1 ? action(`${pending.length}건 모두 승인`, 'confirm-approve-all', `data-ids="${pending.map(c => c.id).join(',')}"`, 'btn outline sm', 'check') : pill(pending.length + '건', pending.length ? 'pending' : 'complete'))}
    <p class="muted small">${partner.flow === 'call' ? (partner.autoApprove ? '회원이 확정을 누르면 <b>자동으로 승인</b>되고, 고액·한도 초과 건만 운영팀 2차 승인을 거칩니다. 승인 결과는 귀사 호출 주소로 매체승인·교환완료 통지가 갑니다.' : '회원이 확정을 누르면 이 화면에서 승인해 주세요. 승인하면 귀사 호출 주소로 매체승인·교환완료 통지가 갑니다.') : '보통은 자사 서버가 웹훅 <code>points.confirm_requested</code>를 받아 <code>POST /api/v1/confirmations/{id}/approve</code>로 자동 승인합니다. 이 화면은 수동 확인·장애 대응용입니다.'}</p>
    <section class="panel" data-csv><div class="panel-head"><h2>확정 처리 내역</h2>${action('CSV', 'csv', 'data-name="확정처리내역"', 'btn outline sm', 'download')}</div>${confirmationTable(state, list.filter(item => item.status !== 'pending'))}</section>
    <div class="dash-grid two-one roomy">
      ${panel('스마일 포인트로 보낸 전환', table(state, rows.slice(0, 30), me, { showUser: true, showUpdate: true, empty: '보낸 전환이 없습니다.' }))}
      <details class="panel create-box" ${partner.flow === 'call' ? 'hidden' : ''} ${ui.transferOpen ? 'open' : ''}><summary>${icon('plus', 18)} 전환 직접 등록</summary><form class="stack" data-form="partner-transfer">
        <p class="muted small">API 대신 화면에서 전환을 등록합니다. 회원 포인트를 자사에서 먼저 차감한 뒤 등록하세요.</p>
        <label for="pt-member">회원 웹하드 아이디</label><input id="pt-member" name="member" required maxlength="20" placeholder="스마일 포인트에 연결된 아이디">
        <label for="pt-id">자사 거래번호</label><input id="pt-id" name="transferId" required maxlength="64" pattern="[A-Za-z0-9_.:\\-]{1,64}" placeholder="예: GF-20261120-0001">
        <div class="field-grid"><div><label for="pt-source">차감 포인트</label><input id="pt-source" name="source" type="number" min="1" required></div><div><label for="pt-points">전환 포인트 (수수료 ${feePercent(partner)}% 차감 후)</label><input id="pt-points" name="points" type="number" min="1" required></div></div>
        <button class="btn primary sm" type="submit">전환 등록</button></form></details>
    </div>`;
}

export function partnerPage(state, me, page, ui, profilePage) {
  const partner = state.partners.find(item => item.id === me.partnerId);
  const rows = visibleTransactions(state, me);
  switch (page) {
    case 'overview': return overview(state, me, partner);
    case 'confirms': return confirmsPage(state, me, partner, ui);
    case 'statements': return statementsPage(state, me, ui);
    case 'requests': return `${linkPanel(state, me.partnerId)}${pendingQueue(state, me, rows)}${panel('처리 내역', table(state, rows.filter(row => row.status !== 'pending'), me, { showUser: true, showUpdate: true }))}`;
    case 'activity': return `${activityFilters(ui, ['exchange'], '거래번호, 웹하드 아이디·거래번호')}<section class="panel" data-csv>${table(state, applyFilters(state, rows, ui), me, { showUser: true, showUpdate: true })}</section>`;
    case 'members': return membersPage(state, me, ui);
    case 'report': return reportPage(state, me, partner);
    case 'settlement': return `<div class="tabs">${[7, 14, 30].map(d => `<button type="button" class="tab ${(Number(ui.days) || 14) === d ? 'active' : ''}" data-action="ui" data-key="days" data-value="${d}">최근 ${d}일</button>`).join('')}</div>${settlementTable(state, [partner], Number(ui.days) || 14, { canConfirm: true })}`;
    case 'integration': return integration(state, me, partner, ui);
    case 'policy': return policy(state, partner);
    case 'profile': return profilePage(state, me);
    default: return '';
  }
}

// 회원 연결 인증번호: API로 가져가지 않는 제휴사는 이 화면에서 확인해 해당 웹하드 회원에게 전달한다.
function linkPanel(state, partnerId) {
  const list = state.linkRequests ?? linkRequests(state, partnerId); // 서버는 목록을 보내 주고, 브라우저 데모는 직접 계산
  if (!list.length) return '';
  return `<section class="panel"><div class="panel-head"><h2>회원 연결 인증 ${pill(list.length + '건', 'pending')}</h2></div>
    <p class="muted small">아래 아이디의 웹하드 회원에게만 인증번호를 전달하세요 (웹하드 쪽지·알림 등). 번호는 10분 뒤 만료됩니다.</p>
    <div class="table-scroll"><table><thead><tr><th>웹하드 아이디</th><th>인증번호</th><th>요청</th><th>만료</th></tr></thead><tbody>${list.map(item => `<tr><td><strong>${escape(item.member)}</strong></td><td><code>${escape(item.code)}</code></td><td>${showTime(item.requestedAt)}</td><td>${showTime(item.expiresAt)}</td></tr>`).join('')}</tbody></table></div></section>`;
}

export const memberCell = (state, id) => { const a = account(state, id); return a ? `${avatar(a, 'xs')} ${escape(a.name)}` : '—'; };
export { money };
