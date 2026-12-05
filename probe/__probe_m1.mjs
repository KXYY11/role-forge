// M1 探针：真实 import + 真实磁盘 + 真 HTTP，不 mock 被测逻辑。
// 用法：
//   node probe/__probe_m1.mjs              全量（直测 + HTTP + 负控变异）
//   node probe/__probe_m1.mjs --lib-only   只跑直测（变异实验的子进程用这个）
// 变异纪律：改坏前先落 .mutbak，恢复成功才删；进程启动先扫 .mutbak 自动救现场。
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const sha = (s) => createHash('sha256').update(s).digest('hex');

// 启动自动救现场：任何 .mutbak 存在就先还原并大声打印。
// 变异实验的子进程必须带 RF_PROBE_NO_RECOVERY=1，否则它会把父进程刚打进去的变异还原掉（已实测踩到）。
if (!process.env.RF_PROBE_NO_RECOVERY) for (const f of ['store.mjs', 'render.mjs']) {
  const bak = path.join(ROOT, 'lib', f + '.mutbak');
  const target = path.join(ROOT, 'lib', f);
  if (existsSync(bak)) {
    copyFileSync(bak, target);
    rmSync(bak);
    console.log(`!! 发现上次没恢复的变异，已从 .mutbak 还原 ${f}`);
  }
}

const tmp = mkdtempSync(path.join(tmpdir(), 'roleforge-m1-'));
process.env.ROLEFORGE_DATA = tmp;
const store = await import(pathToFileURL(path.join(ROOT, 'lib', 'store.mjs')).href);
const render = await import(pathToFileURL(path.join(ROOT, 'lib', 'render.mjs')).href);
const CARDS = path.join(tmp, 'cards');

// ---------- A 组：直测真实 store/render ----------
const cardA = {
  meta: { name: '测试卡A', summary: '简介', tags: ['t1'] },
  blocks: [
    { id: 'z', title: '第二块', kind: 'custom', body: '后写的', order: 5 },
    { id: 'a', title: '第一块', kind: 'identity', body: '先写的', order: 1 },
  ],
};
// 异常必须转成挂着本标签的 FAIL，不许让 Traceback 冒充「断言变红」。
async function T(label, fn) {
  try { const [cond, detail] = await fn(); check(label, cond, detail); }
  catch (e) { check(label, false, '异常：' + String(e.message || e)); }
}

const r1 = await store.importCard(cardA);
check('A01 导入生成 rev-001', r1.rev === 'rev-001');
const rev1Path = path.join(CARDS, '测试卡A', 'rev-001.json');
const rev1Hash = sha(readFileSync(rev1Path));
const md = render.renderMarkdown(render.normalizeCard(cardA));
check('A02 渲染按 order 排序', md.indexOf('## 第一块') < md.indexOf('## 第二块'), md);
const exported = render.exportShape(cardA);
check('A03 导出形状只有 schema/meta/blocks', JSON.stringify(Object.keys(exported).sort()) === '["blocks","meta","schema"]');
await T('A04 保存生成 rev-002', async () => {
  const s2 = await store.saveCard('测试卡A', { ...cardA, meta: { ...cardA.meta, summary: '改过的简介' } }, '第二次');
  return [s2.rev === 'rev-002', s2.rev];
});
await T('A05 保存后 card.json head 前进到 rev-002', async () => {
  const after = await store.readCard('测试卡A');
  return [after.head === 'rev-002', after.head];
});
check('A06 rev-001 字节未变（只追加）', sha(readFileSync(rev1Path)) === rev1Hash);
await T('A07 回滚新增 rev-003', async () => [(await store.restoreRev('测试卡A', 'rev-001')).rev === 'rev-003']);
await T('A08 回滚内容等于 rev-001', async () => [(await store.readCard('测试卡A')).card.meta.summary === '简介']);
check('A09 rev-001 仍未被覆盖', sha(readFileSync(rev1Path)) === rev1Hash);
await T('A10 复制生成新卡 rev-001', async () => {
  const dup = await store.duplicateCard('测试卡A', '测试卡B');
  return [dup.slug === '测试卡B' && dup.rev === 'rev-001'];
});
await T('A11 删除保留 rev 历史', async () => {
  const del = await store.deleteCard('测试卡B');
  return [del.revsKept === 1 && existsSync(path.join(CARDS, '测试卡B', 'rev-001.json'))];
});
check('A12 删除后不再出现在卡库', !store.listCards().some((c) => c.slug === '测试卡B'));
await T('A13 JSON 导出无 rev/密钥字段', async () => {
  const ex = await store.exportCard('测试卡A', 'json');
  const exObj = JSON.parse(readFileSync(ex.file, 'utf8'));
  return [!('head' in exObj) && !('apiKey' in exObj) && exObj.schema === 'role-forge/1'];
});
await T('A14 MD 导出与预览渲染器逐字一致', async () => {
  const exm = await store.exportCard('测试卡A', 'md');
  return [readFileSync(exm.file, 'utf8') === render.renderMarkdown((await store.readCard('测试卡A')).card)];
});

// ---------- B 组：错误标签负控（每条都要指定那句错误文案） ----------
async function expectThrow(label, fn, needle) {
  try { await fn(); check(label, false, '没抛错'); }
  catch (e) { check(label, String(e.message).includes(needle), e.message); }
}
await expectThrow('B01 卡名 .. 被拒', () => store.readCard('../x'), '卡名');
await expectThrow('B02 卡名带斜杠被拒', () => store.createCard('a/b'), '非法字符');
await expectThrow('B03 assertWritable 越界抛错', () => store.assertWritable(path.join(tmp, 'outside.txt'), CARDS), '越界写入被拒绝');
await expectThrow('B04 缺名卡导入被拒', () => store.importCard({ meta: {}, blocks: [] }), '卡没有名字');
await expectThrow('B05 块 id 重复被拒', () => render.normalizeCard({ meta: { name: 'x' }, blocks: [{ id: 'a' }, { id: 'a' }] }), '块 id 重复');
await expectThrow('B06 保存不存在的卡被拒', () => store.saveCard('不存在', cardA), '卡不存在');
await expectThrow('B07 非法 rev 名被拒', () => store.readRev('测试卡A', '../../etc'), 'rev 名非法');
await expectThrow('B08 未知导出格式被拒', () => store.exportCard('测试卡A', 'png'), '未知导出格式');

// ---------- C 组：真 HTTP ----------
let tmp2 = null;
async function httpTests() {
  tmp2 = mkdtempSync(path.join(tmpdir(), 'roleforge-m1-http-'));
  const port = 7821;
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
  check('C01 服务起来', up, boot);
  if (!up) { child.kill(); return; }
  const get = async (p) => (await fetch(base + p)).json();
  const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
  const st = await get('/api/state');
  check('C02 state 报隔离与路径', st.isolation.cardsInsideApp === false && st.cardsDir.includes(tmp2), JSON.stringify(st.isolation));
  const c = await post('/api/card/create', { name: '网页卡' });
  check('C03 网页新建 rev-001', c.ok && c.rev === 'rev-001');
  const detail = await get('/api/card?slug=' + encodeURIComponent('网页卡'));
  check('C04 读卡带 markdown', detail.ok && detail.markdown.includes('# 网页卡'));
  const prev = await post('/api/preview', { card: { meta: { name: '缓冲卡' }, blocks: [{ id: 'x', title: 'T', kind: 'custom', body: 'B' }] } });
  check('C05 预览吃缓冲且不落盘', prev.ok && prev.markdown.includes('## T') && !existsSync(path.join(tmp2, 'cards', '缓冲卡')));
  const bad = await post('/api/card/import', { card: { meta: {}, blocks: [] } });
  check('C06 坏导入返回 400 级错误', bad.ok === false && bad.error.includes('卡没有名字'));
  const trav = await fetch(base + '/static/../server.mjs');
  check('C07 静态路径穿越拿不到源码', trav.status !== 200 || !(await trav.text()).includes('createServer'), 'status=' + trav.status);
  const ex2 = await post('/api/export', { slug: '网页卡', format: 'md' });
  check('C08 HTTP 导出落盘在 exports', ex2.ok && ex2.file.includes(tmp2));
  const noRoute = await get('/api/nope');
  check('C09 未知路由报 404 错误', noRoute.ok === false);
  const home = await fetch(base + '/');
  const homeText = await home.text();
  check('C10 首页是真 HTML 而不是 Buffer 的 JSON', homeText.trimStart().startsWith('<!doctype html') || homeText.trimStart().startsWith('<!DOCTYPE html'), homeText.slice(0, 60));
  const js = await fetch(base + '/static/app.js');
  check('C11 静态 JS 原样返回', (await js.text()).includes('单页编辑器'));
  child.kill();
}

// ---------- D 组：变异负控（改坏真文件 → 子探针必须红 → 恢复） ----------
const MUTS = [
  {
    file: 'render.mjs', name: 'D1 删掉 order 排序', expect: 'A02',
    anchor: 'blocks.sort((a, b) => a.order - b.order);', repl: '// 排序被变异删掉了',
  },
  {
    file: 'store.mjs', name: 'D2 拆掉越界断言', expect: 'B03',
    anchor: 'if (t !== r && !t.startsWith(r + path.sep)) {', repl: 'if (false) {',
  },
  {
    file: 'render.mjs', name: 'D3 导出形状泄漏整卡', expect: 'A03',
    anchor: 'return { schema: c.schema, meta: c.meta, blocks: c.blocks };', repl: 'return { ...c, leak: true };',
  },
  {
    file: 'store.mjs', name: 'D4 保存不写当前稿', expect: 'A05',
    anchor: "writeJsonVerified(currentFile(slug), { head: rev, savedAt, note: String(note || ''), card: normalized });", repl: '// 当前稿写入被变异删掉了',
  },
];

async function mutations() {
  for (const m of MUTS) {
    const target = path.join(ROOT, 'lib', m.file);
    const orig = readFileSync(target, 'utf8');
    const n = orig.split(m.anchor).length - 1;
    if (n !== 1) { check(m.name + '（锚点唯一）', false, `锚点出现 ${n} 次`); continue; }
    if (orig.includes(m.repl) && m.repl.length > 5) { check(m.name + '（坏串原本不在）', false, '坏串已存在'); continue; }
    const bak = target + '.mutbak';
    writeFileSync(bak, orig, 'utf8');
    writeFileSync(target, orig.replace(m.anchor, m.repl), 'utf8');
    const back = readFileSync(target, 'utf8');
    if (!back.includes(m.repl)) { check(m.name + '（落盘校验）', false, '坏串没落盘'); copyFileSync(bak, target); rmSync(bak); continue; }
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
    if (!existsSync(bak)) { check(m.name + ' → 恢复', false, '.mutbak 不见了，目标文件可能仍处于变异状态'); continue; }
    copyFileSync(bak, target);
    if (readFileSync(target, 'utf8') === orig) rmSync(bak);
    check(m.name + ' → 已逐字恢复', readFileSync(target, 'utf8') === orig && !existsSync(bak));
  }
}

try {
  if (LIB_ONLY) {
    // A/B 已在上面跑完
  } else {
    await httpTests();
    await mutations();
  }
} finally {
  for (const d of [tmp, tmp2]) { if (d) { try { rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }); } catch {} } }
}

console.log(`\n== M1 ${LIB_ONLY ? '(lib-only)' : ''} 结果：PASS ${pass} / FAIL ${fail} ==`);
if (failures.length) console.log('失败项：' + failures.join(' | '));
process.exit(fail ? 1 : 0);
