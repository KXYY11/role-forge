// 角色工坊 role-forge · 本地编辑器/试聊工具，不是上线器。
// 只监听 127.0.0.1；写盘只走 lib/store.mjs。
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  APP_HOME, CONFIG_FILE, CARDS_DIR, TEMPLATES_DIR, EXPORTS_DIR,
  PORT_DEFAULT, PORT_AUTO_SHIFT, ISOLATION, preflight,
} from './lib/conf.mjs';
import * as store from './lib/store.mjs';
import * as templates from './lib/templates.mjs';
import * as ai from './lib/ai.mjs';
import { proposeEdits } from './lib/ai-edit.mjs';
import { normalizeCard, renderMarkdown, PRESET_KINDS } from './lib/render.mjs';

const PUBLIC = path.join(APP_HOME, 'public');
const libSha = (name) => createHash('sha256').update(readFileSync(path.join(APP_HOME, 'lib', name))).digest('hex').slice(0, 16).toUpperCase();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  if (Buffer.isBuffer(body)) return res.end(body); // 静态文件必须原样吐字节，不能 JSON.stringify(Buffer)
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 8 * 1024 * 1024) throw new Error('请求体超过 8MB，拒绝');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const routes = {
  'GET /api/state': () => ({
    app: 'role-forge', milestone: 'M6',
    appHome: APP_HOME, configFile: CONFIG_FILE,
    cardsDir: CARDS_DIR, templatesDir: TEMPLATES_DIR, exportsDir: EXPORTS_DIR,
    isolation: ISOLATION,
    kinds: PRESET_KINDS,
    lib: { store: libSha('store.mjs'), render: libSha('render.mjs'), conf: libSha('conf.mjs'), templates: libSha('templates.mjs') },
    cards: store.listCards(),
    templates: templates.listTemplates(),
  }),
  'GET /api/card': (q) => {
    const data = store.readCard(q.get('slug'));
    return { ...data, markdown: renderMarkdown(data.card) };
  },
  'GET /api/rev': (q) => store.readRev(q.get('slug'), q.get('rev')),
  'POST /api/preview': (body) => ({ markdown: renderMarkdown(normalizeCard(body.card)) }), // 只渲染，不写盘
  'POST /api/card/create': (body) => body.templateId
    ? store.importCard(templates.cardFromTemplate(body.templateId, body.name))
    : store.createCard(body.name),
  'POST /api/card/save': (body) => store.saveCard(body.slug, body.card, body.note),
  'POST /api/card/restore': (body) => store.restoreRev(body.slug, body.rev),
  'POST /api/card/duplicate': (body) => store.duplicateCard(body.slug, body.name),
  'POST /api/card/delete': (body) => store.deleteCard(body.slug),
  'POST /api/card/import': (body) => store.importCard(body.card, body.name),
  'POST /api/export': (body) => store.exportCard(body.slug, body.format),
  'POST /api/template/save': (body) => templates.saveTemplateFromCard(body.slug, body.card, body.name),
  // 删模板：只删本机 templates\ 下的这一个文件；内置 12 套需 force=true（UI 二次确认后传）。
  'POST /api/template/delete': (body) => templates.deleteTemplate(body.id, { force: !!body.force }),
  'GET /api/chat': (q) => ({ messages: store.readChat(q.get('slug')), config: ai.readApiConfig() }),
  'POST /api/chat/send': async (body) => {
    const slug = body.slug;
    const message = String(body.message || '').trim();
    if (!message) throw new Error('消息是空的');
    const card = normalizeCard(body.card); // 当前缓冲，不读盘上 rev
    const history = [...store.readChat(slug), { role: 'user', content: message }];
    const reply = await ai.chatCompletion(card, history);
    const messages = store.appendChat(slug, [{ role: 'user', content: message }, { role: 'assistant', content: reply }]);
    return { reply, messages };
  },
  'POST /api/chat/clear': (body) => ({ messages: store.clearChat(body.slug) }),
  'GET /api/api-config': () => ai.readApiConfig(),
  'POST /api/api-config': (body) => ai.writeApiConfig(body),
  // 拉列表不等于保存设置：key 可来自本次表单，只经本机请求体使用，不回显、不落盘。
  'POST /api/models': async (body) => ({ models: await ai.listModels(body) }),
  // AI 只能提案：这条路由返回 diff，不落盘；服务端不存在 /api/ai/apply。
  'POST /api/ai/propose': async (body) => {
    const instruction = String(body.instruction || '').trim();
    if (!instruction) throw new Error('修改要求是空的');
    const diffs = await proposeEdits(normalizeCard(body.card), instruction);
    return { diffs };
  },
};

async function handle(req, res) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const key = `${req.method} ${u.pathname}`;
  try {
    if (routes[key]) {
      const out = await (req.method === 'POST' ? routes[key](await readBody(req)) : routes[key](u.searchParams));
      return send(res, 200, { ok: true, ...out });
    }
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/help' || u.pathname.startsWith('/static/'))) {
      const rel = u.pathname === '/' ? 'index.html' : u.pathname === '/help' ? 'help.html' : u.pathname.slice('/static/'.length);
      const file = path.resolve(PUBLIC, rel);
      if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return send(res, 403, { ok: false, error: '越界' });
      if (!existsSync(file) || !statSync(file).isFile()) return send(res, 404, { ok: false, error: `没有这个静态文件：${rel}` });
      return send(res, 200, readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    }
    return send(res, 404, { ok: false, error: `没有这条路由：${key}` });
  } catch (e) {
    return send(res, 400, { ok: false, error: String(e.message || e) });
  }
}

const pre = preflight();
if (!pre.ok) {
  console.error('预检不过，不启动：');
  for (const p of pre.problems) console.error('  - ' + p);
  process.exit(1);
}

async function listen(port, attempts) {
  const server = http.createServer(handle);
  server.on('error', async (e) => {
    if (e.code === 'EADDRINUSE' && PORT_AUTO_SHIFT && attempts < 20) {
      console.log(`端口 ${port} 被占，往后移一个`);
      await listen(port + 1, attempts + 1);
    } else {
      console.error(`起不来：${e.message}`);
      process.exit(1);
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`角色工坊 role-forge · M1`);
    console.log(`地址：http://127.0.0.1:${port}`);
    console.log(`读：${CARDS_DIR}`);
    console.log(`写：${CARDS_DIR} 与 ${EXPORTS_DIR}（只追加 rev，永不覆盖）`);
    console.log(`隔离：${JSON.stringify(ISOLATION)}`);
  });
}

listen(PORT_DEFAULT, 0);
