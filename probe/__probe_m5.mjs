// M5 探针：只填 baseUrl + key 拉模型列表。上游一律 mock，零真实 API 调用。
// node probe/__probe_m5.mjs           全量 + 三层变异负控
// node probe/__probe_m5.mjs --no-mut  直测+HTTP（变异子进程用，带 RF_PROBE_NO_RECOVERY=1）
import { mkdtempSync, readFileSync, writeFileSync, existsSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const NO_MUT = process.argv.includes('--no-mut');
const MOCK_PORT = NO_MUT ? 7841 : 7840;
const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}/v1`;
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
if (!process.env.RF_PROBE_NO_RECOVERY) for (const f of ['lib/ai.mjs', 'server.mjs', 'public/app.js']) {
  const p = path.join(ROOT, f);
  if (existsSync(p + '.mutbak')) { copyFileSync(p + '.mutbak', p); rmSync(p + '.mutbak'); console.log(`!! 已从 .mutbak 还原 ${f}`); }
}

let mode = 'ok';
let delayMs = 0;
let requestCount = 0;
let models = [{ id: 'model-a' }, { id: 'model-b' }, { id: 'model-c' }];
let lastReq = null;
const mock = http.createServer(async (req, res) => {
  requestCount++;
  lastReq = { method: req.method, url: req.url, auth: req.headers.authorization || '' };
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  const json = (code, value) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  if (mode === '401-echo-key') return json(401, { error: `bad credential ${lastReq.auth}` });
  if (mode === 'not-json') { res.writeHead(200); return res.end('<html>not json</html>'); }
  if (mode === 'no-data') return json(200, { object: 'list' });
  return json(200, { object: 'list', data: models });
});
await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));

const tmp = mkdtempSync(path.join(tmpdir(), 'roleforge-m5-'));
process.env.ROLEFORGE_DATA = tmp;
process.env.ROLEFORGE_API_FILE = path.join(tmp, 'api.local.json');
const ai = await import(pathToFileURL(path.join(ROOT, 'lib', 'ai.mjs')).href);
ai.writeApiConfig({ baseUrl: 'http://127.0.0.1:9/v1', model: 'saved-model', apiKey: 'sk-saved' });

await T('A01 只给新 baseUrl+key：GET /v1/models 且用新 key', async () => {
  const out = await ai.listModels({ baseUrl: MOCK_URL + '/', apiKey: 'sk-new' });
  return [out.join(',') === 'model-a,model-b,model-c' && lastReq.method === 'GET' && lastReq.url === '/v1/models' && lastReq.auth === 'Bearer sk-new', JSON.stringify(lastReq)];
});
check('A02 拉列表不改已保存配置、不落新 key', (() => {
  const c = ai.readApiConfig();
  const raw = readFileSync(process.env.ROLEFORGE_API_FILE, 'utf8');
  return c.baseUrl === 'http://127.0.0.1:9/v1' && c.model === 'saved-model' && !raw.includes('sk-new');
})());
await T('A03 id 去重、去空白、忽略坏项', async () => {
  models = [{ id: 'a' }, { id: 'a' }, { id: '  ' }, {}, { id: ' b ' }];
  const out = await ai.listModels({ baseUrl: MOCK_URL, apiKey: 'x' });
  return [out.join(',') === 'a,b', JSON.stringify(out)];
});
await T('A04 key 留空沿用已保存旧密钥', async () => {
  ai.writeApiConfig({ baseUrl: MOCK_URL, model: 'saved-model', apiKey: 'sk-saved' });
  await ai.listModels({ apiKey: '' });
  return [lastReq.url === '/v1/models' && lastReq.auth === 'Bearer sk-saved', JSON.stringify(lastReq)];
});
await T('A05 地址已带 /chat/completions 时正确换成 /models', async () => {
  await ai.listModels({ baseUrl: MOCK_URL + '/chat/completions/', apiKey: 'x' });
  return [lastReq.url === '/v1/models', lastReq.url];
});
await T('A06 地址已带 /models 时不重复拼接', async () => {
  await ai.listModels({ baseUrl: MOCK_URL + '/models', apiKey: 'x' });
  return [lastReq.url === '/v1/models', lastReq.url];
});
await T('A07 401 明说，且上游回显的 key 会被遮蔽', async () => {
  mode = '401-echo-key';
  try {
    await ai.listModels({ baseUrl: MOCK_URL, apiKey: 'sk-super-secret' });
    return [false, '没抛错'];
  } catch (e) {
    return [e.message.includes('上游 HTTP 401') && !e.message.includes('sk-super-secret') && e.message.includes('[已隐藏]'), e.message];
  } finally { mode = 'ok'; }
});
await T('A08 非 JSON 响应有明确错误', async () => {
  mode = 'not-json';
  try { await ai.listModels({ baseUrl: MOCK_URL, apiKey: 'x' }); return [false, '没抛错']; }
  catch (e) { return [e.message.includes('不是 JSON'), e.message]; }
  finally { mode = 'ok'; }
});
await T('A09 缺 data 数组有明确错误', async () => {
  mode = 'no-data';
  try { await ai.listModels({ baseUrl: MOCK_URL, apiKey: 'x' }); return [false, '没抛错']; }
  catch (e) { return [e.message.includes('data 数组'), e.message]; }
  finally { mode = 'ok'; }
});
await T('A10 超时主动断开并说明秒数', async () => {
  delayMs = 200;
  try { await ai.listModels({ baseUrl: MOCK_URL, apiKey: 'x', timeoutMs: 30 }); return [false, '没抛错']; }
  catch (e) { return [e.message.includes('上游 0.03 秒没回'), e.message]; }
  finally { delayMs = 0; }
});
await T('A11 空 baseUrl 在本地拒绝，不打上游', async () => {
  const before = requestCount;
  try { await ai.listModels({ baseUrl: '', apiKey: 'x' }); return [false, '没抛错']; }
  catch (e) { return [e.message.includes('未配置') && requestCount === before, e.message]; }
});

let tmp2 = null;
async function httpTests() {
  tmp2 = mkdtempSync(path.join(tmpdir(), 'roleforge-m5-http-'));
  const port = 7825;
  const apiFile = path.join(tmp2, 'api.local.json');
  const child = spawn(NODE, [path.join(ROOT, 'server.mjs')], {
    env: { ...process.env, ROLEFORGE_DATA: tmp2, ROLEFORGE_API_FILE: apiFile, PORT: String(port) },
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
  check('B01 M5 服务起来', up, boot);
  if (!up) { child.kill(); return; }
  const get = async (p) => (await fetch(base + p)).json();
  const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();

  models = [{ id: 'http-a' }, { id: 'http-b' }, { id: 'http-c' }];
  const out = await post('/api/models', { baseUrl: MOCK_URL, apiKey: 'sk-http-new' });
  check('B02 未保存的新 key 可经本机路由拉列表', out.ok && out.models.join(',') === 'http-a,http-b,http-c' && lastReq.auth === 'Bearer sk-http-new', JSON.stringify(out));
  check('B03 响应不带 key，路由也不落配置文件', !JSON.stringify(out).includes('sk-http-new') && !existsSync(apiFile));

  await post('/api/api-config', { baseUrl: MOCK_URL, model: 'chosen-model', apiKey: 'sk-http-saved' });
  const fallback = await post('/api/models', { baseUrl: MOCK_URL, apiKey: '' });
  check('B04 路由里 key 留空沿用旧密钥', fallback.ok && lastReq.auth === 'Bearer sk-http-saved');
  const cfg = await get('/api/api-config');
  check('B05 配置读取仍只有 hasKey，不回显 key', cfg.hasKey === true && cfg.model === 'chosen-model' && !('apiKey' in cfg));

  mode = '401-echo-key';
  const denied = await post('/api/models', { baseUrl: MOCK_URL, apiKey: 'sk-route-secret' });
  check('B06 401 变成可见失败且响应不含 key', denied.ok === false && denied.error.includes('上游 HTTP 401') && !JSON.stringify(denied).includes('sk-route-secret'), JSON.stringify(denied));
  mode = 'ok';
  const before = requestCount;
  const empty = await post('/api/models', { baseUrl: '', apiKey: 'x' });
  check('B07 空地址失败且不请求上游', empty.ok === false && empty.error.includes('未配置') && requestCount === before, JSON.stringify(empty));
  child.kill();
}

function staticTests() {
  const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const js = readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const css = readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');
  const handler = js.split("$('cfgModels').onclick = async () => {")[1]?.split('async function sendChat()')[0] || '';
  check('C01 设置面板有拉取按钮、model 输入框与 datalist', html.includes('id="cfgModels"') && html.includes('id="cfgModel" list="cfgModelList"') && html.includes('id="cfgModelList"'));
  check('C02 仍只有一个 model 编辑输入框', (html.match(/id="cfgModel"/g) || []).length === 1);
  check('C03 拉取请求带当前地址与当前 key', handler.includes("api('/api/models'") && handler.includes('baseUrl, apiKey:'));
  check('C04 拉取处理器不偷偷保存设置', !handler.includes('/api/api-config'));
  check('C05 模型项用 DOM value 写入，不拼 HTML', handler.includes("document.createElement('option')") && handler.includes('option.value = id') && !handler.includes('innerHTML'));
  check('C06 失败保留手填退路并显示错误', handler.includes('仍可手填模型名') && handler.includes('拉取失败'));
  check('C07 拉取后不替用户改 model 值', !handler.includes("$('cfgModel').value ="));
  check('C08 忙碌态禁用按钮且 finally 恢复', handler.includes("$('cfgModels').disabled = true") && handler.includes('finally') && handler.includes("$('cfgModels').disabled = false"));
  check('C09 设置区可内部滚动，不把发送区挤出抽屉', /\.chat-settings\s*\{[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/s.test(css));
  check('C10 发送区禁止被 flex 压缩', /\.chat-input\s*\{[^}]*flex-shrink:\s*0/s.test(css));
}

const MUTS = [
  {
    file: 'lib/ai.mjs', name: 'D1 拉列表丢掉 Authorization', expect: 'A01',
    anchor: 'headers: { Authorization: `Bearer ${key}` },',
    repl: 'headers: {},',
  },
  {
    file: 'server.mjs', name: 'D2 拉列表时偷偷保存配置', expect: 'B03',
    anchor: "'POST /api/models': async (body) => ({ models: await ai.listModels(body) }),",
    repl: "'POST /api/models': async (body) => { ai.writeApiConfig(body); return { models: await ai.listModels(body) }; },",
  },
  {
    file: 'public/app.js', name: 'D3 前端拉取后偷偷保存设置', expect: 'C04',
    anchor: "const out = await api('/api/models', { baseUrl, apiKey: $('cfgKey').value });",
    repl: "const out = await api('/api/models', { baseUrl, apiKey: $('cfgKey').value }); await api('/api/api-config', { baseUrl, model: $('cfgModel').value, apiKey: $('cfgKey').value });",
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
    check(m.name + ' → 子探针红', out.code !== 0 && out.text.includes('FAIL'), `exit=${out.code}`);
    const expectedLine = out.text.split('\n').find((l) => l.startsWith('FAIL  ' + m.expect));
    check(m.name + ` → 红的是 ${m.expect} 那条`, !!expectedLine, expectedLine || '没有对应 FAIL 行');
    if (!existsSync(bak)) { check(m.name + ' → 恢复', false, '.mutbak 不见了'); continue; }
    copyFileSync(bak, target);
    if (readFileSync(target, 'utf8') === orig) rmSync(bak);
    check(m.name + ' → 已逐字恢复', readFileSync(target, 'utf8') === orig && !existsSync(bak));
  }
}

try {
  await httpTests();
  staticTests();
  if (!NO_MUT) await mutations();
} finally {
  mock.close();
  for (const d of [tmp, tmp2]) { if (d) { try { rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }); } catch {} } }
}
console.log(`\n== M5 结果：PASS ${pass} / FAIL ${fail} ==`);
if (failures.length) console.log('失败项：' + failures.join(' | '));
process.exit(fail ? 1 : 0);
