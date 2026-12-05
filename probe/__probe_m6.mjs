// M6 探针：应用内使用说明。说明页零脚本、零状态读取；HTTP 只起临时实例。
// node probe/__probe_m6.mjs           全量 + 三层变异负控
// node probe/__probe_m6.mjs --no-mut  直测+HTTP（变异子进程用）
import { mkdtempSync, readFileSync, writeFileSync, existsSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const NO_MUT = process.argv.includes('--no-mut');
const PORT = 7844;
const BASE = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const failures = [];
function check(label, cond, detail = '') {
  if (cond) { pass++; console.log(`PASS  ${label}`); }
  else { fail++; failures.push(label); console.log(`FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
function T(label, fn) {
  try { check(label, ...fn()); } catch (e) { check(label, false, '异常：' + String(e.message || e)); }
}
if (!process.env.RF_PROBE_NO_RECOVERY) for (const f of ['server.mjs', 'public/index.html', 'public/help.html']) {
  const p = path.join(ROOT, f);
  if (existsSync(p + '.mutbak')) { copyFileSync(p + '.mutbak', p); rmSync(p + '.mutbak'); console.log(`!! 已从 .mutbak 还原 ${f}`); }
}

const read = (f) => readFileSync(path.join(ROOT, f), 'utf8');
function staticTests() {
  const html = read('public/help.html');
  const index = read('public/index.html');
  const css = read('public/help.css');
  const common = read('public/styles.css');
  const server = read('server.mjs');

  T('A01 独立说明页存在且中文语义完整', () => [html.includes('<html lang="zh-CN">') && html.includes('<title>使用说明 · 角色工坊</title>') && html.includes('<h1 id="helpTitle">使用说明</h1>')]);
  T('A02 主界面入口新开标签且带 noopener', () => [/<a class="help-link" href="\/help" target="_blank" rel="noopener">使用说明<\/a>/.test(index)]);
  T('A03 服务端把 /help 精确映射到 help.html', () => [server.includes("u.pathname === '/help'") && server.includes("u.pathname === '/help' ? 'help.html'")]);
  const sections = ['quickstart', 'editing', 'chat', 'ai', 'versions', 'data', 'faq'];
  T('A04 七章内容齐全且 id 唯一', () => [sections.every((id) => (html.match(new RegExp(`<section id="${id}"`, 'g')) || []).length === 1) && (html.match(/<section id=/g) || []).length === 7]);
  T('A05 说明页无脚本、无状态读取、无实时连接', () => [!/<script\b|fetch\s*\(|XMLHttpRequest|new\s+WebSocket|EventSource\s*\(/i.test(html)]);
  T('A06 页面资源全部为本机相对路径', () => [!/(?:src|href)="https?:\/\//i.test(html) && !/url\(\s*["']?https?:\/\//i.test(css)]);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  T('A07 全部 id 无重复', () => [ids.length > 0 && new Set(ids).size === ids.length, `ids=${ids.length}`]);
  const classes = [...html.matchAll(/\sclass="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/).filter(Boolean));
  const defined = new Set([...(`${common}\n${css}`.matchAll(/\.([_a-zA-Z]+[\w-]*)/g))].map((m) => m[1]));
  const missing = [...new Set(classes.filter((c) => !defined.has(c)))];
  T('A08 页面类名均有 CSS 定义', () => [missing.length === 0, missing.join(',')]);
  const brokenAnchors = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]).filter((id) => !ids.includes(id));
  T('A09 目录锚点全部有落点', () => [brokenAnchors.length === 0 && html.includes('href="#quickstart"'), brokenAnchors.join(',')]);
  const terms = ['当前缓冲', '拉取模型', '保存设置', '保存（写入新 rev）', '直接写成一个新 rev', '清除当前卡的试聊记录', 'model_not_found', 'api.local.json', 'cards /', 'templates /', 'exports /', '不支持模型列表'];
  const absent = terms.filter((t) => !html.includes(t));
  T('A10 说明覆盖缓冲/落盘、模型排错与数据目录', () => [absent.length === 0, absent.join(',')]);
  T('A11 说明页不含密钥样例或认证头', () => [!/sk-[A-Za-z0-9]|Bearer\s+/i.test(html)]);
  T('A12 卡片间距不小于内部留白', () => [/\.help-section\s*\{[^}]*margin-bottom:\s*28px[^}]*padding:\s*28px/s.test(css) && /\.help-grid\s*\{[^}]*gap:\s*20px/s.test(css) && /\.help-grid article\s*\{[^}]*padding:\s*20px/s.test(css)]);
  T('A13 有手机布局与减少动态效果适配', () => [css.includes('@media (max-width: 720px)') && css.includes('@media (prefers-reduced-motion: reduce)') && /\.help-grid,\s*\.help-grid\.three\s*\{\s*grid-template-columns:\s*1fr/s.test(css)]);
}

async function httpTests() {
  const tmp = mkdtempSync(path.join(tmpdir(), 'roleforge-m6-'));
  let child;
  try {
    child = spawn(NODE, ['server.mjs'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), ROLEFORGE_DATA: tmp, ROLEFORGE_API_FILE: path.join(tmp, 'api.local.json') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE + '/api/state'); if (r.ok) { ready = true; break; } } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    check('B01 临时 M6 服务启动', ready, output.slice(-600));
    if (!ready) return;

    const help = await fetch(BASE + '/help');
    const body = await help.text();
    check('B02 GET /help 返回 HTML 说明页', help.status === 200 && String(help.headers.get('content-type')).includes('text/html') && body.includes('使用说明') && !body.includes('"ok":false'));
    check('B03 HTTP 返回与磁盘 help.html 逐字一致', body === read('public/help.html'));
    const css = await fetch(BASE + '/static/help.css');
    check('B04 说明页样式可通过静态路由取得', css.status === 200 && String(css.headers.get('content-type')).includes('text/css') && (await css.text()).includes('.help-hero'));
    const home = await fetch(BASE + '/');
    const homeBody = await home.text();
    check('B05 首页真实带使用说明入口', home.status === 200 && homeBody.includes('href="/help"') && homeBody.includes('使用说明'));
    const state = await (await fetch(BASE + '/api/state')).json();
    check('B06 服务里程碑为 M6', state.milestone === 'M6', state.milestone);
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await Promise.race([new Promise((r) => child.once('close', r)), new Promise((r) => setTimeout(r, 1500))]);
    }
    rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
  }
}

const MUTS = [
  { file: 'public/help.html', name: 'D1 抽掉常见问题章节', expect: 'A04', anchor: '<section id="faq" class="help-section">', repl: '<section class="help-section">' },
  { file: 'server.mjs', name: 'D2 拆掉 /help 路由', expect: 'B02', anchor: "u.pathname === '/help' || ", repl: '' },
  { file: 'public/index.html', name: 'D3 入口不再新开标签', expect: 'A02', anchor: 'target="_blank" ', repl: '' },
];
async function mutations() {
  for (const m of MUTS) {
    const target = path.join(ROOT, m.file);
    const orig = readFileSync(target, 'utf8');
    const n = orig.split(m.anchor).length - 1;
    if (n !== 1) { check(m.name + '（锚点唯一）', false, `锚点出现 ${n} 次`); continue; }
    const bak = target + '.mutbak';
    let out;
    try {
      writeFileSync(bak, orig, 'utf8');
      writeFileSync(target, orig.replace(m.anchor, m.repl), 'utf8');
      out = await new Promise((resolve) => {
        const p = spawn(NODE, [fileURLToPath(import.meta.url), '--no-mut'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, RF_PROBE_NO_RECOVERY: '1' } });
        let text = '';
        p.stdout.on('data', (d) => { text += d; });
        p.stderr.on('data', (d) => { text += d; });
        p.on('close', (code) => resolve({ code, text }));
      });
    } finally {
      if (existsSync(bak)) copyFileSync(bak, target);
      if (existsSync(bak)) rmSync(bak);
    }
    check(m.name + ' → 子探针红', !!out && out.code !== 0 && out.text.includes('FAIL'), `exit=${out?.code}`);
    const expectedLine = out?.text.split('\n').find((l) => l.startsWith('FAIL  ' + m.expect));
    check(m.name + ` → 红的是 ${m.expect} 那条`, !!expectedLine, expectedLine || '没有对应 FAIL 行');
    check(m.name + ' → 已逐字恢复', readFileSync(target, 'utf8') === orig && !existsSync(bak));
  }
}

try {
  staticTests();
  await httpTests();
  if (!NO_MUT) await mutations();
} finally {
  // 所有临时数据都在系统临时目录；真实 cards/templates/exports 与 api.local.json 不参与。
}
console.log(`\n== M6 结果：PASS ${pass} / FAIL ${fail} ==`);
if (failures.length) console.log('失败项：' + failures.join(' | '));
process.exit(fail ? 1 : 0);
