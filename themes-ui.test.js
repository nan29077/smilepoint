import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { freshState } from './state.js';
import { themes } from './views/themes.js';
import { designPanel, themedHome, galleryPage, branded } from './views/design.js';
import { pages, dashboard } from './views/dashboard.js';
import { bannerSlides } from './views/site.js';

function asset(file) {
  assert.ok(existsSync(new URL(file,import.meta.url)),file);
}
test('디자인 선택과 미리보기는 운영 설정을 바꾸지 않으며 최고 관리자만 메뉴를 갖는다',()=>{
  const state=freshState();
  const original=structuredClone(state.settings);
  const gallery=galleryPage(state);
  assert.equal(gallery.match(/class="design-card"/g).length,20);
  for(const role of ['user','partner','admin']){
    assert.equal(pages(role).some(([id])=>id==='appearance'),role==='admin');
  }
  for(const t of themes){
    assert.ok(gallery.includes('?theme='+t.id));
    const panel=designPanel(state,{appearance:{theme:t.id,motion:'off'}});
    assert.equal(panel.match(/class="design-card"/g).length,10);
    assert.ok(panel.includes(`data-id="${t.id}" aria-pressed="true"`));
    const home=themedHome(state,{theme:t.id,motion:'off'});
    assert.ok(!home.includes('class="drift"'));
    assert.ok(themedHome(state,{theme:t.id,motion:'low'}).includes('class="drift"'));
    for(const [,src] of home.matchAll(/(?:src|srcset)="(\.\/assets\/[^"]+)"/g))asset(src);
    if(t.kind==='classic'){
      for(const slide of bannerSlides(t.id)){asset(slide.src);asset(slide.mobileSrc);}
      assert.ok(home.includes('id="hero"'));
    }else{
      assert.equal(home.match(/<nav class="tower-signs"[^>]*>(.*?)<\/nav>/s)[1].match(/<a href=/g).length,8);
      assert.match(home,/<h1><span>[^<]+<\/span> <span>[^<]*<em>[^<]+<\/em>[^<]*<\/span><\/h1>/);
      assert.match(home,/class="tower-legal"[\s\S]+href="#terms"[\s\S]+href="#privacy"[\s\S]+data-action="tower-business"/);
      for(const anchor of ['partners','shop','withdraw','guide','support']){
        const floor=themedHome(state,{theme:t.id,motion:'medium'},0,anchor);
        assert.ok(floor.includes(`id="${anchor}"`));
        assert.ok(floor.includes(`href="#${anchor}" aria-current="page"`));
        assert.ok(!floor.includes('class="tower"'));
        assert.ok(!floor.includes('class="tower-legal"'));
      }
    }
  }
  assert.deepEqual(state.settings,original);
});

test('테마별 로고, 모바일 아이콘, 공유 페이지와 세 계정의 대시보드 자산이 일치한다',()=>{
  const state=freshState();
  for(const t of themes){
    const icon=t.id==='original'?'smile-coin-v1.svg':`theme-${t.id}.svg`;
    asset('./assets/'+icon);
    if(t.id!=='original'){
      for(const suffix of ['-share.jpg','-touch.png','-thumb.webp']) asset('./assets/theme-'+t.id+suffix);
      const card=readFileSync(new URL(`./share/${t.id}.html`,import.meta.url),'utf8');
      assert.ok(card.includes(`/assets/theme-${t.id}-share.jpg`));
      assert.ok(card.includes(`?theme=${t.id}`));
      assert.ok(card.includes(t.slogan));
    }
    state.settings.appearance={theme:t.id,motion:'medium'};
    for(const id of ['a1','p1','u1']){
      state.session={accountId:id};
      const html=branded(dashboard(state,state.accounts.find(a=>a.id===id),'overview',{}),t);
      assert.ok(html.includes('./assets/'+icon));
    }
  }
});
