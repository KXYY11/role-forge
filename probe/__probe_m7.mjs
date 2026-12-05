// M7 探针：12 套内置模板 + 卡片式模板库的静态结构与数据闭环。
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templates = await import(pathToFileURL(path.join(ROOT, 'lib', 'templates.mjs')).href);
const { renderMarkdown } = await import(pathToFileURL(path.join(ROOT, 'lib', 'render.mjs')).href);
let pass = 0, fail = 0;
function check(label, cond, detail = '') {
  if (cond) { pass++; console.log(`PASS  ${label}`); }
  else { fail++; console.log(`FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

const expected = ['friend', 'general', 'motivational-coach', 'movie-critic', 'novelist', 'philosophy-teacher', 'poet', 'screenwriter', 'stand-up-comedian', 'storyteller', 'travel-guide', 'tsundere'];
const files = readdirSync(path.join(ROOT, 'templates')).filter((f) => f.endsWith('.json')).sort();
check('T01 恰好 12 套指定 JSON 模板', JSON.stringify(files.map((f) => f.slice(0, -5))) === JSON.stringify(expected), files.join(','));
const list = templates.listTemplates();
check('T02 模板层读出 12 套且零错误', list.length === 12 && list.every((t) => !t.error));
check('T03 每套都有卡片元数据', list.every((t) => t.icon && t.category && t.source));
check('T04 每套至少四块与六条素材', list.every((t) => t.blocks.length >= 4 && t.blocks.reduce((n, b) => n + b.assets.length, 0) >= 6));
check('T05 十套公开改编均有 CC0 来源', list.filter((t) => t.source.includes('prompts.chat')).length === 10);
check('T06 两套原创模板仍在', ['general', 'tsundere'].every((id) => list.some((t) => t.id === id && t.source === 'role-forge 原创模板')));
check('T07 分类覆盖七个方向', new Set(list.map((t) => t.category)).size === 7);
// 本机用户名是隐私，不写进仓库：动态取，且长度 >2 才用作判据（避免空串把所有模板判脏）。
const localUser = (process.env.USERNAME || process.env.USER || '').trim();
const leaksTemplate = (t) => {
  const s = JSON.stringify(t);
  if (/(?:[A-Za-z]:\\|sk-[A-Za-z0-9]|api\.local)/.test(s)) return true;
  return localUser.length > 2 && s.includes(localUser);
};
check('T08 不含本机绝对路径或密钥形状', list.every((t) => !leaksTemplate(t)));
for (const t of list) {
  const card = templates.cardFromTemplate(t.id, `验收-${t.id}`);
  const md = renderMarkdown(card);
  check(`T09-${t.id} 模板可建卡并渲染`, card.meta.name === `验收-${t.id}` && card.blocks.length === t.blocks.length && md.includes(`# 验收-${t.id}`) && md.includes(t.description));
}

const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const js = readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const css = readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
check('U01 HTML 元素 id 唯一', new Set(ids).size === ids.length);
const refs = [...new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];
check('U02 JS 引用的静态 id 全部存在', refs.every((id) => ids.includes(id)), refs.filter((id) => !ids.includes(id)).join(','));
for (const [label, needle] of [
  ['U03 原生模态模板库', '<dialog id="templateGallery"'],
  ['U04 搜索框', 'id="tplSearch"'],
  ['U05 分类筛选容器', 'id="tplFilters"'],
  ['U06 卡片网格容器', 'id="tplList" class="tpl-grid"'],
  ['U07 空结果提示', 'id="tplEmpty"'],
]) check(label, html.includes(needle));
for (const [label, needle] of [
  ['U08 打开模板库走 showModal', 'dlg.showModal()'],
  ['U09 卡片有语义化 article', "document.createElement('article')"],
  ['U10 保留模板新建调用', "api('/api/card/create', { name: cardName, templateId: t.id })"],
  ['U11 保留素材插入', '素材已落缓冲，保存后才会写盘'],
  ['U12 搜索覆盖正文与素材', '...t.blocks.flatMap'],
]) check(label, js.includes(needle));
check('U13 桌面三列卡片网格', css.includes('grid-template-columns: repeat(3, minmax(0, 1fr))'));
check('U14 中屏两列与手机单列', css.includes('grid-template-columns: repeat(2, minmax(0, 1fr))') && css.includes('.tpl-grid { grid-template-columns: 1fr;'));
check('U15 对话框有背景遮罩', css.includes('.template-gallery::backdrop'));
const sources = readFileSync(path.join(ROOT, 'templates', 'SOURCES.md'), 'utf8');
check('S01 来源文档含许可与原始 CSV 链接', sources.includes('CC0 1.0 Universal') && sources.includes('prompts.csv') && sources.includes('/LICENSE'));
check('S02 来源文档覆盖十套改编', list.filter((t) => t.source.includes('prompts.chat')).every((t) => sources.includes(`\`${t.id}.json\``)));

console.log(`\n== M7 结果：PASS ${pass} / FAIL ${fail} ==`);
process.exitCode = fail ? 1 : 0;
