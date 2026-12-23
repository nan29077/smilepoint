import { icon } from '../catalog.js';
import { current } from '../state.js';
import { appearance, findTheme, themes, motionLevels } from './themes.js?v=themes-261223c';
import { header, footer, landing, hero } from './site.js?v=themes-261223c';

const kindNames = { classic: '일반형', building: '건물형' };
const intensities = { off:'끄기', low:'약하게', medium:'보통', high:'강하게' };
const effects = { leaf:'나뭇잎', spark:'빛 입자', petal:'벚꽃잎', confetti:'꽃종이', bubble:'비눗방울', snow:'눈송이', star:'별빛', maple:'단풍잎', twinkle:'눈과 별빛', heart:'하트', candy:'사탕' };
const thumbnail = t => t.id === 'original' ? t.photo : `./assets/theme-${t.id}-thumb.webp`;
const logo = t => t.id === 'original' ? './assets/smile-coin-v1.svg' : `./assets/theme-${t.id}.svg`;
const label = t => kindNames[t.kind] + ' · ' + t.name;
export const selected = (state, ui) => appearance(ui.appearance ?? state.settings.appearance);

function card(t, active, picked, gallery) {
  const preview = `<span class="design-art"><img alt="" src="${thumbnail(t)}" width="490" height="290" loading="lazy">
    ${active ? '<span class="design-live">적용 중</span>' : ''}${gallery ? '' : `<span class="design-check">${icon('check',15)}</span>`}</span>
    <span class="design-copy"><b>${t.name}</b><small>${t.description}</small></span>`;
  if (gallery) return `<a class="design-card" href="?theme=${t.id}" aria-label="${label(t)} 열기">${preview}</a>`;
  return `<button class="design-card" data-action="pick-theme" data-id="${t.id}" aria-pressed="${picked}" type="button">${preview}</button>`;
}

export function galleryPage(state) {
  const active = appearance(state.settings.appearance).theme;
  return header(state, {stickyOnMobile:true}) + `<main id="main" class="container design-gallery">
    <h1>홈페이지 미리보기</h1><p>원하는 디자인을 누르면 해당 테마로 사이트를 둘러볼 수 있어요. 저장된 설정은 바뀌지 않아요.</p>
    ${Object.entries(kindNames).map(([kind,name])=>`<section><h2>${name} <small>10종</small></h2><div class="design-grid">
      ${themes.filter(t=>t.kind===kind).map(t=>card(t,t.id===active,false,true)).join('')}</div></section>`).join('')}</main>` + footer(state);
}

export function designPanel(state, ui) {
  const saved = appearance(state.settings.appearance);
  const active = findTheme(saved.theme);
  const choice = selected(state,ui);
  const picked = findTheme(choice.theme);
  const changed = picked !== active || saved.motion !== choice.motion;
  const live = state.server?.mode === 'server';
  return `<div class="designer">
    <section class="design-status">
      <img src="${thumbnail(active)}" alt=""><div><small>현재 적용 중</small><b>${label(active)}</b>
      <span>${live ? '사이트 전체에 적용됩니다.' : '데모 설정은 이 브라우저에 저장됩니다.'}</span></div>
      <button type="button" class="btn outline sm" data-action="pick-theme" data-id="original">${icon('refresh',16)}기본 디자인 선택</button>
    </section>
    <section class="design-options">
      <div class="design-switch" role="group" aria-label="홈페이지 형태">
        ${Object.entries(kindNames).map(([key,value])=>`<button type="button" data-action="theme-kind" data-id="${key}" aria-pressed="${key===picked.kind}">${icon(key==='classic'?'home':'layers',19)}${value} <small>10종</small></button>`).join('')}
      </div>
      <div class="design-grid" aria-label="${kindNames[picked.kind]} 디자인">
        ${themes.filter(t=>t.kind===picked.kind).map(t=>card(t,t===active,t===picked,false)).join('')}
      </div>
    </section>
    <section class="design-motion"><div><b>메인 화면 애니메이션</b><small>${effects[picked.effect]} · 기기의 동작 줄이기 설정을 따릅니다.</small></div>
      <div role="group" aria-label="애니메이션 강도">${motionLevels.map(level=>`<button type="button" data-action="theme-motion" data-id="${level}" aria-pressed="${choice.motion===level}">${intensities[level]}</button>`).join('')}</div>
    </section>
    <div class="design-bar">
      <div class="design-summary" aria-live="polite"><b>${picked.name}</b><small>${effects[picked.effect]} · ${intensities[choice.motion]}</small></div>
      <div class="design-tools">
        <button type="button" data-action="theme-copy" class="btn outline sm" aria-label="선택한 테마의 공유 링크 복사" title="공유 링크 복사">${icon('link',17)}<span>공유 링크</span></button>
        <button type="button" data-action="theme-preview" data-id="desktop" class="btn outline sm">PC 미리보기</button>
        <button type="button" data-action="theme-preview" data-id="mobile" class="btn outline sm">모바일 미리보기</button>
        <button type="button" data-action="theme-apply" class="btn primary sm" ${changed?'':'disabled'}>${live?'사이트에 적용':'데모에 적용'}</button>
      </div>
    </div></div>`;
}

// 층의 순서와 링크는 건물의 안내판과 각 층의 가로 메뉴가 공유한다.
function floors(state) {
  const role = current(state)?.role || 'user';
  return [
    ['RF','출석·이벤트','calendar','app/user/attendance'],
    ['7F','마이페이지','user',`app/${role}/overview`],
    ['6F','고객센터','help','support'],
    ['5F','이용 안내','file','guide'],
    ['4F','포인트 쇼핑','gift','shop'],
    ['3F','계좌 출금','bank','withdraw'],
    ['2F','포인트 교환','exchange','app/user/exchange'],
    ['1F','웹하드 업체','layers','partners'],
  ];
}
export function floorNav(state, here = '') {
  const directory = !here;
  const levels = floors(state);
  if (!directory) levels.push(['','메인으로','home','home']);
  return `<nav class="${directory?'tower-signs':'floor-tabs'}" aria-label="층별 안내">
    ${levels.map(([floor,name,glyph,path])=>`<a href="#${path}" ${here===path?'aria-current="page"':''}><b>${floor}</b>${icon(glyph,18)}<span>${name}</span>${directory?icon('chevron',15):''}</a>`).join('')}</nav>`;
}

function particles(theme,motion) {
  const count = { off:0, low:10, medium:22, high:38 }[motion];
  if (!count) return '';
  return `<div class="drift" data-effect="${theme.effect}" aria-hidden="true">${Array.from({length:count},(_,i)=>{
    const x = (17 + i*61.8) % 100;
    return `<i style="left:${x.toFixed(2)}%;--delay:-${(i*3.71%14).toFixed(2)}s;--duration:${9 + i*5%8}s;--size:${6+i*7%10}px;--sway:${i%2 ? 1 : -1}"><s></s></i>`;
  }).join('')}</div>`;
}
export function classicHero(index,choice) {
  const t=findTheme(choice.theme);
  return hero(index,t.id)+particles(t,choice.motion);
}
// 첫 줄과 둘째 줄의 강조 어구를 분리해 작은 노트북에서도 두 줄로 정렬한다.
const towerCopy = {
  blossom: ['모은 포인트로', '일상에 ', '봄', '을.'],
  ocean: ['포인트 모아,', '', '가볍게', ' 떠나요.'],
  maple: ['쌓인 포인트로', '', '풍성한', ' 하루.'],
  snow: ['포인트는 쌓고,', '', '미소', '는 나누고.'],
  christmas: ['모은 포인트가', '', '선물', '이 되는 밤.'],
  valentine: ['포인트에 담아', '', '마음', '을 전해요.'],
  candy: ['내 포인트로', '', '달콤한', ' 한 입.'],
  forest: ['포인트가 자라', '', '여유', '가 돼요.'],
  city: ['나의 포인트,', '', '나다운', ' 선택.'],
  fantasy: ['별처럼 모은', '나만의 ', '포인트', '.'],
};
function tower(state,t,motion) {
  const [first,lead,accent,tail] = towerCopy[t.id];
  return `<section class="tower" aria-label="${t.name} 층별 서비스">
    <img class="tower-scene" width="1536" height="1024" fetchpriority="high" src="${t.photo}" alt="${t.description}">
    <div class="tower-title"><span><img src="${logo(t)}" width="28" height="28" alt="">SMILE POINT</span>
      <h1><span>${first}</span> <span>${lead}<em>${accent}</em>${tail}</span></h1>
      <p>웹하드 포인트를 한곳에 모아<br>계좌 출금부터 쿠폰 쇼핑까지.</p>
      <a href="#guide">포인트 이용 안내 ${icon('arrow',17)}</a></div>
    ${floorNav(state)}${particles(t,motion)}
  </section>
  <nav class="tower-legal" aria-label="약관 및 사업자 정보">
    <a href="#terms">이용약관</a><i aria-hidden="true"></i>
    <a href="#privacy"><b>개인정보처리방침</b></a><i aria-hidden="true"></i>
    <button type="button" data-action="tower-business" aria-haspopup="dialog">사업자 정보</button>
  </nav>`;
}
export function themedHome(state,choice,index=0,anchor='') {
  const t=findTheme(choice.theme);
  if (t.kind === 'classic') {
    return landing(state,index,t.id,`<section id="hero" aria-label="스마일 포인트 소개">${classicHero(index,choice)}</section>`);
  }
  const intro = anchor ? `<div class="floor-head"><div class="container">${floorNav(state,anchor)}</div></div>` : tower(state,t,choice.motion);
  return landing(state,index,t.id,intro,anchor);
}

function themeVars(t) {
  return [...['main','deep','light','pop','ink'].map(key=>['--theme-'+key,t[key]]),
    ['--theme-photo',`url("${new URL(t.photo,document.baseURI).href}")`]];
}
export function paintTheme(t,anchor) {
  const root = document.documentElement;
  root.dataset.floor = t.kind==='building' ? anchor || '' : '';
  if (root.dataset.theme === t.id) return;
  root.dataset.theme = t.id;
  root.dataset.kind = t.kind;
  for (const [key,val] of themeVars(t)) root.style.setProperty(key,val);
  const iconLink = document.querySelector('link[rel=icon][type="image/svg+xml"]');
  iconLink.href = logo(t);
  const png = document.querySelector('link[rel=icon][type="image/png"]');
  if (png) png.media = t.id==='original' ? 'all' : 'not all';
  document.querySelector('link[rel=apple-touch-icon]').href = t.id==='original'?'./assets/smile-coin-touch.png':`./assets/theme-${t.id}-touch.png`;
}
export function branded(html,t) {
  return t.id==='original' ? html : html.replaceAll('src="./assets/smile-coin-v1.svg"', `src="${logo(t)}"`);
}

// 실제 페이지와 같은 마크업과 스타일을 쓰되, 폼 제출이나 스크립트 실행이 없는 독립된 미리보기.
export function showDesignPreview(state,choice,device,modal,dialog) {
  const t=findTheme(choice.theme);
  const width = device==='mobile' ? 390 : 1366;
  const style = themeVars(t).map(([k,v])=>k+':'+v).join(';');
  const css = [...document.querySelectorAll('link[rel=stylesheet]')].map(link=>link.outerHTML).join('');
  const html = branded(themedHome({...state,session:null},choice),t);
  dialog(label(t), `<div class="preview-controls"><span>${width}px</span>
    <a class="text-btn" target="_blank" rel="noopener" href="?theme=${t.id}">새 창에서 둘러보기 ${icon('external',15)}</a></div>
    <div class="design-stage"><iframe title="${label(t)} 미리보기" sandbox="allow-same-origin" tabindex="-1"></iframe></div>`,'design-preview');
  const frame=modal.querySelector('iframe');
  frame.srcdoc=`<!doctype html><html lang="ko" data-kind="${t.kind}" data-theme="${t.id}"><head><meta charset="utf-8">${css}<style>:root{${style}}#app{pointer-events:none}</style></head><body><div id="app" inert>${html}</div></body></html>`;
  const resize = () => {
    const scale=Math.min(frame.parentElement.clientWidth/width,1);
    frame.style.width=width+'px';
    frame.style.height=frame.parentElement.clientHeight/scale+'px';
    frame.style.transform=`translateX(-50%) scale(${scale})`;
  };
  const observer = new ResizeObserver(resize);
  observer.observe(frame.parentElement);
  modal.addEventListener('close',()=>{observer.disconnect();frame.remove();},{once:true});
  resize();
}
