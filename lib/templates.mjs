// 模板层：结构骨架 + 可逐块插入的素材；模板文件只是数据，不含可执行代码。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATES_DIR } from './conf.mjs';
import { assertWritable, checkSlug } from './store.mjs';
import { normalizeCard } from './render.mjs';

function readTemplate(file) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  if (!raw || typeof raw !== 'object') throw new Error('模板不是对象');
  if (!raw.name) throw new Error('模板缺 name');
  if (!Array.isArray(raw.blocks)) throw new Error('模板 blocks 必须是数组');
  return {
    id: path.basename(file, '.json'),
    name: String(raw.name),
    description: String(raw.description || ''),
    icon: String(raw.icon || '模').slice(0, 2),
    category: String(raw.category || '其他'),
    source: String(raw.source || ''),
    blocks: raw.blocks.map((b, i) => ({
      title: String(b.title || `块${i + 1}`),
      kind: String(b.kind || 'custom'),
      body: String(b.body || ''),
      assets: Array.isArray(b.assets) ? b.assets.map(String) : [],
    })),
  };
}

export function listTemplates() {
  mkdirSync(TEMPLATES_DIR, { recursive: true });
  return readdirSync(TEMPLATES_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      try { return readTemplate(path.join(TEMPLATES_DIR, f)); }
      catch (e) {
        // 朝多报倒：坏模板也要出现在清单里，带错误，不许静默跳过。
        return { id: path.basename(f, '.json'), name: f, description: '', blocks: [], error: String(e.message || e) };
      }
    });
}

export function getTemplate(id) {
  const safe = checkSlug(id);
  const file = path.join(TEMPLATES_DIR, safe + '.json');
  if (!existsSync(file)) throw new Error(`没有这个模板：${safe}`);
  return readTemplate(file);
}

export function cardFromTemplate(id, cardName) {
  const t = getTemplate(id);
  return normalizeCard({
    meta: { name: cardName, summary: t.description, tags: [] },
    blocks: t.blocks.map((b, i) => ({ id: `b${i + 1}`, title: b.title, kind: b.kind, body: b.body, order: i })),
  });
}

export function saveTemplateFromCard(slugCard, card, templateName) {
  const id = checkSlug(templateName);
  const file = assertWritable(path.join(TEMPLATES_DIR, id + '.json'), TEMPLATES_DIR);
  if (existsSync(file)) throw new Error(`模板已存在，拒绝覆盖：${id}`);
  mkdirSync(TEMPLATES_DIR, { recursive: true });
  const c = normalizeCard(card);
  const tpl = {
    name: templateName,
    description: `来自卡「${c.meta.name}」（${slugCard}）`,
    icon: '自',
    category: '我的模板',
    source: '本地角色卡',
    blocks: c.blocks.map((b) => ({ title: b.title, kind: b.kind, body: b.body, assets: [] })),
  };
  const text = JSON.stringify(tpl, null, 2) + '\n';
  writeFileSync(file, text, 'utf8');
  if (readFileSync(file, 'utf8') !== text) throw new Error(`模板写后回读不一致：${file}`);
  return { id, bytes: Buffer.byteLength(text, 'utf8') };
}

// 内置 12 套的 id。删了它们，这个包就不再是「12 套模板」——
// 所以默认拒绝，必须显式 force 才删（force 由 UI 二次确认后传入）。
const BUILTIN_TEMPLATES = new Set([
  'friend', 'general', 'motivational-coach', 'movie-critic', 'novelist',
  'philosophy-teacher', 'poet', 'screenwriter', 'stand-up-comedian',
  'storyteller', 'travel-guide', 'tsundere',
]);

export function deleteTemplate(id, { force = false } = {}) {
  const safe = checkSlug(id);
  const file = assertWritable(path.join(TEMPLATES_DIR, safe + '.json'), TEMPLATES_DIR);
  if (!existsSync(file)) throw new Error(`没有这个模板：${safe}`);
  if (BUILTIN_TEMPLATES.has(safe) && !force) {
    throw new Error(`「${safe}」是内置模板，删掉后包里就不再是完整的 12 套；确要删请二次确认`);
  }
  rmSync(file);
  if (existsSync(file)) throw new Error(`删除后文件仍在：${file}`);
  return { id: safe, deleted: true, builtin: BUILTIN_TEMPLATES.has(safe) };
}
