// M3 探针：试聊。上游一律 mock，本探针零真实 API 调用。
// node probe/__probe_m3.mjs           全量
// node probe/__probe_m3.mjs --no-mut  直测+HTTP，不变异（变异子进程用，带 RF_PROBE_NO_RECOVERY=1）
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const NO_MUT = process.argv.includes('--no-mut');
let pass = 0, fail = 0;
const failures = [];
function check(label, cond, detail = '') {
  if (cond) { pass++; console.log(`PASS  ${label}`); }
  else { fail++; failures.push(label); console.log(`FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
async function T(label, fn) {
  try { const [cond, detail] = await fn(); check(label, cond, detail); }
  catch (e) { check(label, false, '异常：' + String(e.message || e)); }
}
async function expectThrow(label, fn, needle) {
  try { await fn(); check(label, false, '没抛错'); }
  catch (e) { check(label, String(e.message).includes(needle), e.message); }
}
if (!process.env.RF_PROBE_NO_RECOVERY) for (const f of ['ai.mjs', 'server.mjs']) {
  const p = path.join(ROOT, f === 'server.mjs' ? '' : 'lib', f);
  if (existsSync(p + '.mutbak')) { copyFileSync(p + '.mutbak', p); rmSync(p + '.mutbak'); console.log(`!! 已从 .mutbak 还原 ${f}`); }
}

// mock 上游：记下每次请求体，返回固定台词
let lastReq = null;
let mockMode = 'ok';
const mock = http.createServer(async (req, res) => {
  let text = '';
  for await (const c of req) text += c;
  lastReq = { url: req.url, auth: req.headers.authorization, body: JSON.parse(text) };
  if (mockMode === '500') { res.writeHead(500); return res.end('boom'); }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '阿灯：哼，知道了。' } }] }));
});
await new Promise((r) => mock.listen(NO_MUT ? 7831 : 7830, '127.0.0.1', r)); // 变异子进程换端口：父进程的 mock 还占着 7830
const MOCK_URL = `http://127.0.0.1:${NO_MUT ? 7831 : 7830}/v1`;

const tmp = mkdtempSync(path.join(tmpdir(), 'roleforge-m3-'));
process.env.ROLEFORGE_DATA = tmp;
process.env.ROLEFORGE_API_FILE = path.join(tmp, 'api.local.json');
const store = await import(pathToFileURL(path.join(ROOT, 'lib', 'store.mjs')).href);
const ai = await import(pathToFileURL(path.join(ROOT, 'lib', 'ai.mjs')).href);

const MARK = '缓冲标记XYZ';
const bufferCard = { meta: { name: '阿灯', summary: '' }, blocks: [{ id: 'b1', title: '身份', kind: 'identity', body: MARK, order: 0 }] };

await T('A01 未配置时报「未配置」而不是瞎打', async () => {
  try { await ai.chatCompletion(bufferCard, []); return [false, '居然成功了']; }
  catch (e) { return [String(e.message).includes('未配置'), e.message]; }
});
ai.writeApiConfig({ baseUrl: MOCK_URL, model: 'mock-model', apiKey: 'sk-test' });
check('A02 配置回读不回显密钥', (() => { const c = ai.readApiConfig(); return c.hasKey === true && !('apiKey' in c); })());
await T('A03 system 带当前缓冲标记', async () => {
  const out = await ai.chatCompletion(bufferCard, [{ role: 'user', content: '在吗' }]);
  const sys = lastReq.body.messages[0];
  return [out === '阿灯：哼，知道了。' && sys.role === 'system' && sys.content.includes(MARK) && lastReq.body.stream === false && lastReq.auth === 'Bearer sk-test', JSON.stringify(sys).slice(0, 200)];
});
check('A04 历史按序接在 system 后', lastReq.body.messages[1].content === '在吗');
await T('A05 上游 500 被翻译成明确错误', async () => {
  mockMode = '500';
  try { await ai.chatCompletion(bufferCard, []); return [false, '没抛错']; }
  catch (e) { return [String(e.message).includes('上游 HTTP 500'), e.message]; }
  finally { mockMode = 'ok'; }
});
await T('A06 会话落盘并追加', async () => {
  await store.createCard('阿灯');
  const all = store.appendChat('阿灯', [{ role: 'user', content: '一' }, { role: 'assistant', content: '二' }]);
  const back = store.readChat('阿灯');
  return [all.length === 2 && back.length === 2 && existsSync(path.join(tmp, 'cards', '阿灯', 'chat.json'))];
});
await T('A07 清空会话不动 rev', async () => {
  store.clearChat('阿灯');
  return [store.readChat('阿灯').length === 0 && store.listRevs('阿灯').length === 1];
});
await expectThrow('A08 给不存在的卡写会话被拒', () => store.appendChat('没有这张卡', [{ role: 'user', content: 'x' }]), '卡不存在');

// C 组：真 HTTP + mock 上游
let tmp2 = null;
async function httpTests() {
  tmp2 = mkdtempSync(path.join(tmpdir(), 'roleforge-m3-http-'));
  const port = 7823;
  const child = spawn(NODE, [path.join(ROOT, 'server.mjs')], {
    env: { ...process.env, ROLEFORGE_DATA: tmp2, ROLEFORGE_API_FILE: path.join(tmp2, 'api.local.json'), PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let boot = '';
  child.stdout.on('data', (d) => { boot += d; });
  child.stderr.on('data', (d) => { boot += d; });
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + '/api/state'); if (r.ok) { up = true; break; } } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  check('C01 M3 服务起来', up, boot);
  if (!up) { child.kill(); return; }
  const get = async (p) => (await fetch(base + p)).json();
  const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
  await post('/api/card/create', { name: '网页阿灯' });
  await post('/api/api-config', { baseUrl: MOCK_URL, model: 'mock-model', apiKey: 'sk-test' });
  const cfg = await get('/api/api-config');
  check('C02 配置接口不回显密钥', cfg.hasKey === true && !('apiKey' in cfg));
  const send = await post('/api/chat/send', { slug: '网页阿灯', card: bufferCard, message: '说句话' });
  check('C03 试聊吃当前缓冲（含未保存标记）', send.ok && lastReq.body.messages[0].content.includes(MARK), JSON.stringify(lastReq.body.messages[0]).slice(0, 160));
  check('C04 回复进会话且落盘', send.reply === '阿灯：哼，知道了。' && send.messages.length === 2 && existsSync(path.join(tmp2, 'cards', '网页阿灯', 'chat.json')));
  const hist = await get('/api/chat?slug=' + encodeURIComponent('网页阿灯'));
  check('C05 历史可读回', hist.messages.length === 2);
  await post('/api/chat/clear', { slug: '网页阿灯' });
  const cleared = await get('/api/chat?slug=' + encodeURIComponent('网页阿灯'));
  check('C06 清空生效', cleared.messages.length === 0);
  const empty = await post('/api/chat/send', { slug: '网页阿灯', card: bufferCard, message: '  ' });
  check('C07 空消息被拒', empty.ok === false && empty.error.includes('空的'));
  child.kill();
}

const MUTS = [
  {
    file: 'server.mjs', name: 'D1 试聊改成读盘上 rev（不吃缓冲）', expect: 'C03',
    anchor: 'const card = normalizeCard(body.card); // 当前缓冲，不读盘上 rev',
    repl: 'const card = store.readCard(slug).card;',
  },
  {
    file: 'lib/ai.mjs', name: 'D2 丢掉 system（卡不进请求）', expect: 'A03',
    anchor: 'return [{ role: \'system\', content: system }, ...history];',
    repl: 'return [...history];',
  },
];
async function mutations() {
  for (const m of MUTS) {
    const target = path.join(ROOT, m.file);
    const orig = readFileSync(target, 'utf8');
    const n = orig.split(m.anchor).length - 1;
    if (n !== 1) { check(m.name + '（锚点唯一）', false, `锚点出现 ${n} 次`); continue; }
    const bak = target + '.mutbak';
    writeFileSync(bak, orig, 'utf8');
    writeFileSync(target, orig.replace(m.anchor, m.repl), 'utf8');
    if (!readFileSync(target, 'utf8').includes(m.repl)) { check(m.name + '（落盘校验）', false); copyFileSync(bak, target); rmSync(bak); continue; }
    const out = await new Promise((resolve) => {
      const p = spawn(NODE, [fileURLToPath(import.meta.url), '--no-mut'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, RF_PROBE_NO_RECOVERY: '1' } });
      let text = '';
      p.stdout.on('data', (d) => { text += d; });
      p.stderr.on('data', (d) => { text += d; });
      p.on('close', (code) => resolve({ code, text }));
    });
    const redLine = out.text.split('\n').find((l) => l.startsWith('FAIL'));
    check(m.name + ' → 子探针红', out.code !== 0 && out.text.includes('FAIL'), redLine || `exit=${out.code}`);
    check(m.name + ` → 红的是 ${m.expect} 那条`, out.text.includes('FAIL  ' + m.expect), redLine || '没有 FAIL 行');
    if (!existsSync(bak)) { check(m.name + ' → 恢复', false, '.mutbak 不见了'); continue; }
    copyFileSync(bak, target);
    if (readFileSync(target, 'utf8') === orig) rmSync(bak);
    check(m.name + ' → 已逐字恢复', readFileSync(target, 'utf8') === orig && !existsSync(bak));
  }
}

try {
  await httpTests();
  if (!NO_MUT) await mutations();
} finally {
  mock.close();
  for (const d of [tmp, tmp2]) { if (d) { try { rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }); } catch {} } }
}
console.log(`\n== M3 结果：PASS ${pass} / FAIL ${fail} ==`);
if (failures.length) console.log('失败项：' + failures.join(' | '));
process.exit(fail ? 1 : 0);
