// M2 探针：模板层。真实 import + 真磁盘 + 真 HTTP + 变异负控。
// node probe/__probe_m2.mjs            全量
// node probe/__probe_m2.mjs --lib-only 只直测（变异子进程用，必须带 RF_PROBE_NO_RECOVERY=1）
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const LIB_ONLY = process.argv.includes('--lib-only');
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

if (!process.env.RF_PROBE_NO_RECOVERY) for (const f of ['templates.mjs']) {
  const bak = path.join(ROOT, 'lib', f + '.mutbak');
  const target = path.join(ROOT, 'lib', f);
  if (existsSync(bak)) { copyFileSync(bak, target); rmSync(bak); console.log(`!! 已从 .mutbak 还原 ${f}`); }
}

const tmp = mkdtempSync(path.join(tmpdir(), 'roleforge-m2-'));
process.env.ROLEFORGE_DATA = tmp;
const store = await import(pathToFileURL(path.join(ROOT, 'lib', 'store.mjs')).href);
const templates = await import(pathToFileURL(path.join(ROOT, 'lib', 'templates.mjs')).href);
const TPL = path.join(tmp, 'templates');

// A 组：模板骨架 → 卡
const tplRaw = {
  name: '测试模板',
  description: '骨架两块',
  icon: '测',
  category: '测试分类',
  source: '本地测试',
  blocks: [
    { title: '身份', kind: 'identity', body: '', assets: ['素材一', '素材二'] },
    { title: '性格', kind: 'personality', body: '', assets: [] },
  ],
};
// TEMPLATES_DIR 由 preflight 建，但直测没跑 preflight：这里自己建，和 store 同规矩。
mkdirSync(TPL, { recursive: true });
writeFileSync(path.join(TPL, 'demo.json'), JSON.stringify(tplRaw), 'utf8');

const list = templates.listTemplates();
check('A01 模板被列出且带素材', list.length === 1 && list[0].blocks[0].assets.length === 2);
await T('A02 模板建卡 rev-001 且块顺序一致', async () => {
  const card = templates.cardFromTemplate('demo', '模板卡');
  const out = await store.importCard(card);
  const back = await store.readCard('模板卡');
  return [out.rev === 'rev-001' && back.card.blocks.map((b) => b.title).join(',') === '身份,性格'];
});
await T('A03 存卡为模板，再读回来结构一致', async () => {
  const cur = await store.readCard('模板卡');
  const out = templates.saveTemplateFromCard('模板卡', cur.card, 'fromcard');
  const t = templates.getTemplate('fromcard');
  return [out.bytes > 0 && t.blocks.length === 2 && t.blocks[0].kind === 'identity'];
});
await expectThrow('A04 重复存模板被拒（不覆盖）', () => templates.saveTemplateFromCard('模板卡', { meta: { name: 'x' }, blocks: [] }, 'fromcard'), '模板已存在');
await expectThrow('A05 未知模板报错标签', () => templates.getTemplate('nope'), '没有这个模板');
await expectThrow('A06 模板名路径穿越被拒', () => templates.getTemplate('../x'), '卡名');
await T('A07 坏模板出现在清单里而不是被跳过', async () => {
  writeFileSync(path.join(TPL, 'broken.json'), '{不是JSON', 'utf8');
  const l = templates.listTemplates();
  const b = l.find((x) => x.id === 'broken');
  return [!!b && !!b.error, JSON.stringify(b || null)];
});
await T('A08 模板建卡与手工建同结构卡渲染一致', async () => {
  const { renderMarkdown } = await import(pathToFileURL(path.join(ROOT, 'lib', 'render.mjs')).href);
  const a = templates.cardFromTemplate('demo', '同结构');
  const b = { meta: { name: '同结构', summary: '骨架两块', tags: [] }, blocks: [
    { id: 'b1', title: '身份', kind: 'identity', body: '', order: 0 },
    { id: 'b2', title: '性格', kind: 'personality', body: '', order: 1 },
  ] };
  return [renderMarkdown(a) === renderMarkdown(b)];
});

check('A09 卡片元数据原样透传', list[0].icon === '测' && list[0].category === '测试分类' && list[0].source === '本地测试');
check('A10 本地存模板带卡片库默认分类', templates.getTemplate('fromcard').category === '我的模板' && templates.getTemplate('fromcard').icon === '自');

// C 组：真 HTTP 走新路由
let tmp2 = null;
async function httpTests() {
  tmp2 = mkdtempSync(path.join(tmpdir(), 'roleforge-m2-http-'));
  // 把测试模板复制进 HTTP 实例的数据面
  mkdirSync(path.join(tmp2, 'templates'), { recursive: true });
  writeFileSync(path.join(tmp2, 'templates', 'demo.json'), JSON.stringify(tplRaw), 'utf8');
  const port = 7822;
  const child = spawn(NODE, [path.join(ROOT, 'server.mjs')], {
    env: { ...process.env, ROLEFORGE_DATA: tmp2, PORT: String(port) },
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
  check('C01 M2 服务起来', up, boot);
  if (!up) { child.kill(); return; }
  const get = async (p) => (await fetch(base + p)).json();
  const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
  const st = await get('/api/state');
  check('C02 state 带模板清单', Array.isArray(st.templates) && st.templates.length === 1 && st.templates[0].id === 'demo');
  const c = await post('/api/card/create', { name: 'HTTP模板卡', templateId: 'demo' });
  check('C03 用模板建卡成功', c.ok && c.rev === 'rev-001');
  const bad = await post('/api/card/create', { name: '坏模板卡', templateId: 'nope' });
  check('C04 未知模板走错误通道', bad.ok === false && bad.error.includes('没有这个模板'));
  const detail = await get('/api/card?slug=' + encodeURIComponent('HTTP模板卡'));
  const sv = await post('/api/template/save', { slug: 'HTTP模板卡', card: detail.card, name: 'httptpl' });
  check('C05 HTTP 存模板落盘', sv.ok && existsSync(path.join(tmp2, 'templates', 'httptpl.json')));
  const dup = await post('/api/template/save', { slug: 'HTTP模板卡', card: detail.card, name: 'httptpl' });
  check('C06 重复存模板 400 且不覆盖', dup.ok === false && dup.error.includes('模板已存在'));
  child.kill();
}

// D 组：变异负控
const MUTS = [
  {
    file: 'templates.mjs', name: 'D1 删掉模板缺失检查', expect: 'A05',
    // 2026-12-05 加了 deleteTemplate 之后，「没有这个模板」那行在文件里出现两处（getTemplate / deleteTemplate）。
    // 把锚点补上紧随的 return（只有 getTemplate 里才有），重新做到唯一，负控才不会删错地方。
    anchor: "if (!existsSync(file)) throw new Error(`没有这个模板：${safe}`);\n  return readTemplate(file);", repl: '// 缺失检查被变异删掉了',
  },
  {
    file: 'templates.mjs', name: 'D2 拆掉模板覆盖保护', expect: 'A04',
    anchor: "if (existsSync(file)) throw new Error(`模板已存在，拒绝覆盖：${id}`);", repl: '// 覆盖检查被变异删掉了',
  },
  {
    file: 'templates.mjs', name: 'D3 抹掉卡片图标元数据', expect: 'A09',
    anchor: "icon: String(raw.icon || '模').slice(0, 2),", repl: "icon: '坏',",
  },
];
async function mutations() {
  for (const m of MUTS) {
    const target = path.join(ROOT, 'lib', m.file);
    const orig = readFileSync(target, 'utf8');
    const n = orig.split(m.anchor).length - 1;
    if (n !== 1) { check(m.name + '（锚点唯一）', false, `锚点出现 ${n} 次`); continue; }
    const bak = target + '.mutbak';
    writeFileSync(bak, orig, 'utf8');
    writeFileSync(target, orig.replace(m.anchor, m.repl), 'utf8');
    if (!readFileSync(target, 'utf8').includes(m.repl)) { check(m.name + '（落盘校验）', false); copyFileSync(bak, target); rmSync(bak); continue; }
    const out = await new Promise((resolve) => {
      const p = spawn(NODE, [fileURLToPath(import.meta.url), '--lib-only'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, RF_PROBE_NO_RECOVERY: '1' } });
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
  if (!LIB_ONLY) { await httpTests(); await mutations(); }
} finally {
  for (const d of [tmp, tmp2]) { if (d) { try { rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }); } catch {} } }
}
console.log(`\n== M2 ${LIB_ONLY ? '(lib-only)' : ''} 结果：PASS ${pass} / FAIL ${fail} ==`);
if (failures.length) console.log('失败项：' + failures.join(' | '));
process.exit(fail ? 1 : 0);
