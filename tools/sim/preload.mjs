// 연동 모의 점검 전용 — `npm run sim`이 서버를 띄울 때만 --import로 불러온다. 운영 서버에서는 쓰지 않는다.
// 서버 코드는 그대로 두고, 바깥으로 나가는 요청만 가짜 외부 서버(tools/sim/world.mjs)로 돌린다.
//   · 소셜 로그인(카카오·네이버·Google·Apple) 토큰·프로필 주소  → SIM_WORLD/oauth/<호스트>/<경로>
//   · 웹하드 웹훅 주소 중 *.sim.test (https)                      → SIM_WORLD/hook/<호스트>/<경로>
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

const world = process.env.SIM_WORLD;
if (!world) throw new Error('SIM_WORLD가 없습니다. 이 파일은 tools/integration-sim.mjs가 서버를 띄울 때만 씁니다.');
const target = new URL(world);
const oauthHosts = new Set(['kauth.kakao.com', 'kapi.kakao.com', 'nid.naver.com', 'openapi.naver.com', 'oauth2.googleapis.com', 'openidconnect.googleapis.com', 'appleid.apple.com']);

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  let url;
  try { url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url); } catch { return realFetch(input, init); }
  if (url.protocol === 'https:' && oauthHosts.has(url.hostname)) return realFetch(`${world}/oauth/${url.hostname}${url.pathname}${url.search}`, init);
  return realFetch(input, init);
};

const realRequest = https.request;
https.request = function request(input, options, callback) {
  const url = input instanceof URL ? input : typeof input === 'string' ? new URL(input) : null;
  if (url && url.hostname.endsWith('.sim.test')) {
    const { lookup, ...rest } = typeof options === 'object' && options ? options : {};
    return http.request({ ...rest, protocol: 'http:', host: target.hostname, port: target.port, path: `/hook/${url.hostname}${url.pathname}${url.search}`, headers: { ...rest.headers, 'X-Sim-Host': url.hostname } }, typeof options === 'function' ? options : callback);
  }
  return realRequest.call(this, input, options, callback);
};
syncBuiltinESMExports();
