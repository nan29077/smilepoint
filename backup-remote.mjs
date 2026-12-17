// 외부 백업 — 하루 한 번 만드는 백업 파일을 서버 밖 저장소(S3 호환)에 한 부 더 올린다.
// 서버 디스크가 고장 나거나 서버를 지워도 데이터를 되살릴 수 있게 하기 위함이다.
//
// S3 호환 저장소면 어디든 된다: AWS S3, 네이버 클라우드 Object Storage, Cloudflare R2, MinIO 등 (추가 패키지 없이 서명 v4 직접 구현).
//   BACKUP_S3_ENDPOINT    예) https://s3.ap-northeast-2.amazonaws.com · https://kr.object.ncloudstorage.com · https://<계정>.r2.cloudflarestorage.com
//   BACKUP_S3_BUCKET      버킷 이름
//   BACKUP_S3_REGION      예) ap-northeast-2 · kr-standard(네이버) · auto(R2). 비우면 us-east-1
//   BACKUP_S3_ACCESS_KEY / BACKUP_S3_SECRET_KEY   이 버킷에 올리기(PutObject)만 허용한 키를 권장
//   BACKUP_S3_PREFIX      저장 경로 앞부분 (기본 smilepoint/)
//   BACKUP_ENCRYPTION_KEY 암호화 키 (64자리 16진수 = 32바이트). 있으면 올리기 전에 서버에서 AES-256-GCM으로 암호화한다.
//                         백업에는 회원 이메일·계좌 등 개인정보가 들어 있으므로 반드시 넣고, 키는 서버와 다른 곳에도 따로 보관한다.
//                         (키를 잃으면 외부 백업을 풀 수 없다)  만들기: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
//
// 올리는 파일: {접두어}db-YYYY-MM-DD.json.gz(.enc) — gzip 압축, 암호화 시 .enc
// 복구: tools/backup-restore.mjs 로 풀고(복호화·압축 해제) 원장 점검까지 한 뒤 db.json으로 바꾼다 (README '백업과 복구').
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

const MAGIC = Buffer.from('SPB1'); // 스마일포인트 백업 암호화 형식 1: MAGIC(4) + IV(12) + TAG(16) + 암호문
const sha256 = data => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
// RFC 3986 인코딩 (경로 구분자 /는 그대로)
const encodePath = path => path.split('/').map(part => encodeURIComponent(part).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');

export function encryptionKey(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (!/^[0-9a-fA-F]{64}$/.test(text)) throw new Error('BACKUP_ENCRYPTION_KEY는 64자리 16진수(32바이트)여야 합니다. 만들기: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  return Buffer.from(text, 'hex');
}
export function encrypt(data, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}
export function decrypt(data, key) {
  if (!data.subarray(0, 4).equals(MAGIC)) throw new Error('스마일포인트 암호화 백업 파일이 아닙니다.');
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(4, 16));
  decipher.setAuthTag(data.subarray(16, 32));
  try { return Buffer.concat([decipher.update(data.subarray(32)), decipher.final()]); }
  catch { throw new Error('암호화 키가 맞지 않거나 파일이 손상되었습니다.'); }
}
// 백업 파일 내용(db.json 텍스트) → 올릴 바이트. 복구 도구는 이 반대 순서로 푼다.
export function pack(text, key) {
  const zipped = gzipSync(Buffer.from(text));
  return key ? encrypt(zipped, key) : zipped;
}
export function unpack(data, key) {
  if (data.subarray(0, 4).equals(MAGIC)) {
    if (!key) throw new Error('암호화된 백업입니다. BACKUP_ENCRYPTION_KEY를 지정해 주세요.');
    data = decrypt(data, key);
  }
  return (data[0] === 0x1f && data[1] === 0x8b ? gunzipSync(data) : data).toString('utf8');
}

// AWS 서명 v4로 서명한 PUT 요청 정보를 만든다 (경로 방식 주소: endpoint/bucket/key).
export function signPut({ endpoint, bucket, region, accessKey, secretKey }, key, body, now = new Date()) {
  const base = new URL(endpoint);
  const path = `${base.pathname.replace(/\/$/, '')}/${encodePath(bucket)}/${encodePath(key)}`;
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const headers = { host: base.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const signed = Object.keys(headers).sort();
  const canonical = ['PUT', path, '', ...signed.map(name => `${name}:${headers[name]}`), '', signed.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const signingKey = ['s3', 'aws4_request'].reduce((k, part) => hmac(k, part), hmac(hmac('AWS4' + secretKey, day), region));
  const signature = createHmac('sha256', signingKey).update(toSign).digest('hex');
  return {
    url: `${base.protocol}//${base.host}${path}`,
    headers: { ...headers, Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signed.join(';')}, Signature=${signature}`, 'Content-Length': String(body.length) },
  };
}

// 설정을 읽는다. 하나도 없으면 null(외부 백업 끔), 일부만 있으면 시작하지 않도록 오류를 던진다.
export function createRemoteBackup(env) {
  const keys = ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY', 'BACKUP_S3_SECRET_KEY'];
  const set = keys.filter(name => env[name]);
  const encryption = encryptionKey(env.BACKUP_ENCRYPTION_KEY);
  if (!set.length) return null;
  if (set.length < keys.length) throw new Error(`외부 백업 설정이 일부만 있습니다. ${keys.filter(name => !env[name]).join(', ')}도 넣어 주세요.`);
  let endpoint;
  try { endpoint = new URL(env.BACKUP_S3_ENDPOINT); } catch { throw new Error('BACKUP_S3_ENDPOINT 값이 올바른 주소가 아닙니다.'); }
  const local = /^(localhost|127\.|\[::1\])/.test(endpoint.hostname);
  if (endpoint.protocol !== 'https:' && !local) throw new Error('BACKUP_S3_ENDPOINT는 https 주소여야 합니다 (백업에는 개인정보가 들어 있습니다).');
  const config = { endpoint: endpoint.href, bucket: env.BACKUP_S3_BUCKET, region: env.BACKUP_S3_REGION || 'us-east-1', accessKey: env.BACKUP_S3_ACCESS_KEY, secretKey: env.BACKUP_S3_SECRET_KEY };
  const prefix = (env.BACKUP_S3_PREFIX ?? 'smilepoint/').replace(/^\/+/, '');
  return {
    name: `${endpoint.host}/${config.bucket}`,
    encrypted: !!encryption,
    keyFor: day => `${prefix}db-${day}.json.gz${encryption ? '.enc' : ''}`,
    // 백업 파일 내용을 올린다. 성공하면 { key, bytes }, 실패하면 오류(메시지에 저장소 응답 일부)
    async upload(day, text) {
      const key = this.keyFor(day);
      const body = pack(text, encryption);
      const { url, headers } = signPut(config, key, body);
      const response = await fetch(url, { method: 'PUT', headers, body, signal: AbortSignal.timeout(120000) });
      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
        throw new Error(`저장소 응답 ${response.status}${detail ? ' · ' + detail : ''}`);
      }
      return { key, bytes: body.length };
    },
  };
}
