import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dispatch } from './actions.js';
import * as S from './state.js';
import { findTheme, themes } from './views/themes.js';

const fallback = { theme: 'original', motion: 'medium' };
test('홈페이지 디자인 · 이전 데이터는 기존 디자인으로 열리고 20종 모두 저장·조회된다', () => {
  const state = S.freshState();
  assert.deepEqual(state.settings.appearance, fallback);
  delete state.settings.appearance;
  assert.deepEqual(S.normalize(state).settings.appearance, fallback);
  state.settings.appearance = { theme: '../wrong', motion: 'fast', extra: '제외' };
  assert.deepEqual(S.normalize(state).settings.appearance, fallback);
  assert.equal(new Set(themes.map(item => item.id)).size, 20);
  for (const kind of ['classic', 'building']) assert.equal(themes.filter(item => item.kind === kind).length, 10);
  const original = structuredClone(state);
  const storage = new Map();
  for (const [i, item] of themes.entries()) {
    const choice = { theme: item.id, motion: ['off', 'low', 'medium', 'high'][i % 4] };
    dispatch(state, 'a1', 'setAppearance', { ...choice, maintenance: true, extra: '저장 금지' });
    assert.equal(state.audit[0].actor, 'a1');
    assert.ok(state.audit[0].target.endsWith(item.name));
    for (const id of [null, 'u1', 'p1', 'a1']) {
      const view = S.snapshot(state, S.account(state, id));
      assert.deepEqual(view.settings.appearance, choice);
      if (!id) assert.ok(!('payoutAutoLimit' in view.settings));
    }
    S.save(state, { setItem: (key, value) => storage.set(key, value) });
    assert.deepEqual(S.load({ getItem: key => storage.get(key) }).settings.appearance, choice);
  }
  dispatch(state, 'a1', 'setAppearance', fallback);
  assert.deepEqual(state.settings, original.settings);
  assert.deepEqual(state.transactions, original.transactions);
  assert.deepEqual(state.accounts, original.accounts);
});

test('홈페이지 디자인 · 권한·운영 모드 2단계 인증·잘못된 입력을 검사하고 기존 설정을 지킨다', () => {
  const state = S.freshState();
  const original = structuredClone(state);
  const choose = (actor, payload = fallback, demo = true) => dispatch(state, actor, 'setAppearance', payload, { demo });
  for (const id of ['u1', 'p1', null]) assert.throws(() => choose(id), { status: id ? 403 : 401 });
  assert.throws(() => choose('a1', fallback, false), { status: 403, need: 'totp' });
  assert.throws(() => S.setAppearance(state, 'p1', fallback), /최고 관리자/);
  for (const payload of [{}, null, { theme: 'blue' }, { theme: 'maple', motion: 1 }, { theme: '__proto__', motion: 'off' }, { theme: ['gold'], motion: 'high' }]) {
    assert.throws(() => choose('a1', payload), { status: 400 });
  }
  assert.deepEqual(state, original);
});

test('홈페이지 디자인 · 실행 중인 서버에서 즉시 적용, 미리보기 격리, 공유 카드와 캐시 갱신', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'smilepoint-theme-'));
  const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: dir, DEMO_MODE: 'on', PUBLIC_URL: 'https://example.org/site', WEBHOOK_DELIVERY: 'off' };
  const server = spawn(process.execPath, ['server.mjs'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const root = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('테스트 서버 대기 시간 초과')), 10000);
    server.once('exit', () => { clearTimeout(timer); reject(new Error('서버 종료')); });
    server.stdout.on('data', data => {
      const port = String(data).match(/서버 http:\/\/localhost:(\d+)\//)?.[1];
      if (port) { clearTimeout(timer); resolve(`http://127.0.0.1:${port}/`); }
    });
  });
  const call = (op, payload, cookie = '') => fetch(root + 'api/action', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', cookie }, body: JSON.stringify({ op, payload }),
  });
  const html = await fetch(root);
  const before = html.headers.get('etag');
  assert.ok((await html.text()).includes('https://example.org/site/assets/share-card-social-v3.jpg'));
  const chosen = { theme: 'snow', motion: 'high' };
  const login = await call('loginAs', { id: 'a1' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('setAppearance', chosen, cookie)).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'db.json'), 'utf8')).settings.appearance, chosen);
  const active = await fetch(root, { headers: { 'If-None-Match': before } });
  assert.equal(active.status, 200);
  assert.notEqual(active.headers.get('etag'), before);
  const markup = await active.text();
  assert.equal(markup.split('https://example.org/site/assets/theme-snow-share.jpg').length, 3);
  assert.ok(markup.includes(findTheme('snow').slogan));
  assert.ok(markup.includes('theme-snow.svg') && markup.includes('theme-snow-touch.png'));
  assert.ok(!markup.includes('smile-coin-32.png'));
  const preview = await (await fetch(root + '?theme=blue&unknown=0')).text();
  assert.ok(preview.includes('https://example.org/site/?theme=blue"'));
  assert.ok(preview.includes('theme-blue-share.jpg'));
  assert.equal(await (await fetch(root + '?theme=invalid')).text(), markup);
  const direct = await fetch(root + 'index.html?v=1', { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(direct.headers.get('cache-control'), 'no-cache');
  assert.equal(await direct.text(), markup);
  assert.deepEqual((await (await fetch(root + 'api/state')).json()).state.settings.appearance, chosen);
});
