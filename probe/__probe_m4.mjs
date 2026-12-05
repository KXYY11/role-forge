// M4 探针：AI 提案 + diff。上游一律 mock，零真实 API 调用。
// node probe/__probe_m4.mjs           全量
// node probe/__probe_m4.mjs --no-mut  直测+HTTP（变异子进程用，带 RF_PROBE_NO_RECOVERY=1）
import { mkdtempSync, readFileSync, writeFileSync, existsSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const NO_MUT = process.argv.includes('--no-mut');
const MOCK_PORT = NO_MUT ? 7833 : 7832;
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
if (!process.env.RF_PROBE_NO_RECOVERY) for (const f of ['ai-edit.mjs']) {
  const p = path.join(ROOT, 'lib', f);
  if (existsSync(p + '.mutbak')) { copyFileSync(p + '.mutbak', p); rmSync(p + '.mutbak'); console.log(`!! 已从 .mutbak 还原 ${f}`); }
}

let mockReply = '';
let lastReq = null;
const mock = http.createServer(async (req, res) => {
  let text = '';
  for await (const c of req) text += c;
  try { lastReq = JSON.parse(text); } catch { lastReq = null; }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: mockReply } }] }));
});
await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));

const tmp = mkdtempSync(path.join(tmpdir(), 'roleforge-m4-'));
process.env.ROLEFORGE_DATA = tmp;
process.env.ROLEFORGE_API_FILE = path.join(tmp, 'api.local.json');
const store = await import(pathToFileURL(path.join(ROOT, 'lib', 'store.mjs')).href);
const ai = await import(pathToFileURL(path.join(ROOT, 'lib', 'ai.mjs')).href);
const edit = await import(pathToFileURL(path.join(ROOT, 'lib', 'ai-edit.mjs')).href);
ai.writeApiConfig({ baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, model: 'mock-model', apiKey: 'sk-test' });

const card = {
  meta: { name: '阿灯', summary: '旧书店', tags: ['a'] },
  blocks: [
    { id: 'b1', title: '身份', kind: 'identity', body: '旧身份', order: 0 },
    { id: 'b2', title: '性格', kind: 'personality', body: '旧性格', order: 1 },
  ],
};

await T('A01 合法提案出 diff，before=旧文 after=新文', async () => {
  mockReply = JSON.stringify({ proposals: [{ type: 'replace-block', blockId: 'b1', body: '新身份' }] });
  const diffs = await edit.proposeEdits(card, '改毒舌一点');
  return [diffs.length === 1 && diffs[0].ok && diffs[0].before === '旧身份' && diffs[0].after === '新身份', JSON.stringify(diffs)];
});
check('A02 提案不改原卡（缓冲由浏览器管）', card.blocks[0].body === '旧身份');
check('A08 改卡系统提示词带拟人+准确准则（真发给上游的 system）',
  !!lastReq && lastReq.messages[0].role === 'system'
  && lastReq.messages[0].content.includes('【拟人】')
  && lastReq.messages[0].content.includes('【准确】')
  && lastReq.messages[0].content.includes('禁 AI 腔')
  && lastReq.messages[0].content.includes('口癖'),
  lastReq ? `system 长度 ${lastReq.messages[0].content.length}` : 'mock 没收到请求体');
await T('A03 非 proposals 结构被拒', async () => {
  try { edit.parseProposals('{"foo":1}'); return [false, '没抛错']; }
  catch (e) { return [String(e.message).includes('proposals'), e.message]; }
});
await T('A04 指向不存在块的提案带原因被拒', async () => {
  const diffs = edit.buildDiffs(card, [{ type: 'replace-block', blockId: 'ghost', body: 'x' }]);
  return [diffs.length === 1 && diffs[0].ok === false && diffs[0].reason.includes('不存在的块')];
});
await T('A05 非法 JSON 提案作废并报标签', async () => {
  mockReply = '我不是JSON';
  try { await edit.proposeEdits(card, 'x'); return [false, '没抛错']; }
  catch (e) { return [String(e.message).includes('提案作废'), e.message]; }
});
await T('A06 insert-block / set-meta 也能出 diff', async () => {
  const diffs = edit.buildDiffs(card, [
    { type: 'insert-block', afterBlockId: 'b1', title: '口癖', kind: 'catchphrase', body: '哼' },
    { type: 'set-meta', summary: '新简介' },
  ]);
  return [diffs.length === 2 && diffs.every((d) => d.ok) && diffs[1].after.includes('新简介')];
});
await T('A07 提案全程不落盘（rev 数不变）', async () => {
  await store.importCard(card);
  mockReply = JSON.stringify({ proposals: [{ type: 'replace-block', blockId: 'b1', body: '又改' }] });
  await edit.proposeEdits(card, '再改');
  const revs = store.listRevs('阿灯');
  const cur = await store.readCard('阿灯');
  return [revs.length === 1 && cur.card.blocks[0].body === '旧身份'];
});

let tmp2 = null;
async function httpTests() {
  tmp2 = mkdtempSync(path.join(tmpdir(), 'roleforge-m4-http-'));
  const port = 7824;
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
  check('C01 M4 服务起来', up, boot);
  if (!up) { child.kill(); return; }
  const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
  await post('/api/card/create', { name: 'AI卡' });
  await post('/api/api-config', { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, model: 'mock-model', apiKey: 'sk-test' });
  mockReply = JSON.stringify({ proposals: [{ type: 'replace-block', blockId: 'b1', body: 'HTTP新文' }] });
  const out = await post('/api/ai/propose', { card, instruction: '改' });
  check('C02 propose 返回 diff', out.ok && out.diffs[0].after === 'HTTP新文');
  const revs = (await (await fetch(base + '/api/card?slug=' + encodeURIComponent('AI卡'))).json());
  check('C03 propose 后盘上 rev 仍只有 rev-001', revs.revs.length === 1);
  const apply = await post('/api/ai/apply', { card });
  check('C04 服务端没有 AI 落盘路由', apply.ok === false && apply.error.includes('没有这条路由'));
  const empty = await post('/api/ai/propose', { card, instruction: ' ' });
  check('C05 空修改要求被拒', empty.ok === false && empty.error.includes('空的'));
  child.kill();
}

const MUTS = [
  {
    file: 'lib/ai-edit.mjs', name: 'D1 删掉块存在校验', expect: 'A04',
    anchor: 'if (!blk) return out.push({ idx, ok: false, reason: `replace-block 指向不存在的块：${p.blockId}` });',
    repl: '// 块存在检查被变异删掉了',
  },
  {
    file: 'lib/ai-edit.mjs', name: 'D2 删掉 proposals 结构校验', expect: 'A03',
    anchor: "if (!data || !Array.isArray(data.proposals)) throw new Error('AI 返回缺 proposals 数组，提案作废');",
    repl: '// 结构校验被变异删掉了',
  },
  {
    file: 'lib/ai-edit.mjs', name: 'D3 删掉拟人准则段', expect: 'A08',
    anchor: '【拟人】',
    repl: '（拟人准则段被变异删掉了）',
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
console.log(`\n== M4 结果：PASS ${pass} / FAIL ${fail} ==`);
if (failures.length) console.log('失败项：' + failures.join(' | '));
process.exit(fail ? 1 : 0);
