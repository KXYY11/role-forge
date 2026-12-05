// 唯一写盘层：所有对 cards/ 与 exports/ 的写入都必须过这里。
// 两条硬断言（不靠自觉）：
//   ① 目标路径必须在允许根之下（cards / exports）
//   ② rev 文件只追加，已存在就抛错，永不覆盖历史
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, renameSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { CARDS_DIR, EXPORTS_DIR } from './conf.mjs';
import { normalizeCard, emptyCard, exportShape, renderMarkdown } from './render.mjs';

export function assertWritable(target, root) {
  const t = path.resolve(target);
  const r = path.resolve(root);
  if (t !== r && !t.startsWith(r + path.sep)) {
    throw new Error(`越界写入被拒绝：${t} 不在 ${r} 之下`);
  }
  return t;
}

export function checkSlug(slug) {
  const s = String(slug || '');
  if (!s || s.length > 64) throw new Error('卡名非法：空或超过 64 字');
  if (/[\\/:*?"<>|]/.test(s)) throw new Error(`卡名含非法字符：${s}`);
  if (s === '.' || s === '..' || s.includes('..')) throw new Error(`卡名不许含 ..：${s}`);
  if (s !== s.trim()) throw new Error('卡名首尾不许带空格');
  return s;
}

const cardDir = (slug) => assertWritable(path.join(CARDS_DIR, checkSlug(slug)), CARDS_DIR);
const currentFile = (slug) => path.join(cardDir(slug), 'card.json');
const revFile = (slug, rev) => path.join(cardDir(slug), `${rev}.json`);
const sha16 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16).toUpperCase();

function writeJsonVerified(file, obj) {
  const text = JSON.stringify(obj, null, 2) + '\n';
  writeFileSync(file, text, 'utf8');
  const back = readFileSync(file, 'utf8');
  if (back !== text) throw new Error(`写后回读不一致：${file}`);
  return Buffer.byteLength(text, 'utf8');
}

export function listRevs(slug) {
  const dir = cardDir(slug);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^rev-\d{3,}\.json$/.test(f))
    .sort()
    .map((f) => {
      const rec = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
      return { rev: f.replace(/\.json$/, ''), savedAt: rec.savedAt, note: rec.note || '', sha16: sha16(JSON.stringify(rec.card)) };
    });
}

export function readCard(slug) {
  const f = currentFile(slug);
  if (!existsSync(f)) throw new Error(`卡不存在：${slug}`);
  const cur = JSON.parse(readFileSync(f, 'utf8'));
  return { slug, card: normalizeCard(cur.card), head: cur.head, savedAt: cur.savedAt, revs: listRevs(slug) };
}

export function readRev(slug, rev) {
  if (!/^rev-\d{3,}$/.test(String(rev))) throw new Error(`rev 名非法：${rev}`);
  const f = revFile(slug, rev);
  if (!existsSync(f)) throw new Error(`没有这个版本：${rev}`);
  return JSON.parse(readFileSync(f, 'utf8'));
}

export function listCards() {
  if (!existsSync(CARDS_DIR)) return [];
  return readdirSync(CARDS_DIR)
    .filter((d) => {
      try { return statSync(path.join(CARDS_DIR, d)).isDirectory() && existsSync(path.join(CARDS_DIR, d, 'card.json')); }
      catch { return false; }
    })
    .sort()
    .map((slug) => {
      try {
        const cur = JSON.parse(readFileSync(currentFile(slug), 'utf8'));
        return { slug, name: cur.card?.meta?.name || slug, head: cur.head, savedAt: cur.savedAt, revCount: listRevs(slug).length };
      } catch (e) {
        // 失败方向朝多报：读不出来也要出现在清单里，不许静默漏掉。
        return { slug, name: slug, head: null, savedAt: null, revCount: -1, error: String(e.message || e) };
      }
    });
}

// 唯一「落一个新版本」入口。create / save / restore / duplicate / import 全走它。
export function writeRev(slug, card, note) {
  const dir = cardDir(slug);
  mkdirSync(dir, { recursive: true });
  const normalized = normalizeCard(card);
  const revs = listRevs(slug).map((r) => r.rev);
  const next = revs.length === 0 ? 1 : Math.max(...revs.map((r) => Number(r.slice(4)))) + 1;
  const rev = `rev-${String(next).padStart(3, '0')}`;
  const savedAt = new Date().toISOString();
  const rf = assertWritable(revFile(slug, rev), CARDS_DIR);
  if (existsSync(rf)) throw new Error(`rev 已存在，拒绝覆盖：${rf}`); // 只追加硬闸
  const bytes = writeJsonVerified(rf, { rev, savedAt, note: String(note || ''), card: normalized });
  writeJsonVerified(currentFile(slug), { head: rev, savedAt, note: String(note || ''), card: normalized });
  return { slug, rev, savedAt, bytes, sha16: sha16(JSON.stringify(normalized)) };
}

export function createCard(name) {
  const slug = checkSlug(name);
  if (existsSync(currentFile(slug))) throw new Error(`已存在同名卡：${slug}`);
  return writeRev(slug, emptyCard(name), '新建');
}

export function saveCard(slug, card, note) {
  if (!existsSync(currentFile(slug))) throw new Error(`卡不存在，先新建：${slug}`);
  return writeRev(slug, card, note || '编辑');
}

export function restoreRev(slug, rev) {
  const rec = readRev(slug, rev);
  return writeRev(slug, rec.card, `回滚自 ${rev}（历史不覆盖，新增一版）`);
}

export function duplicateCard(slug, newName) {
  const { card } = readCard(slug);
  const copy = normalizeCard({ ...card, meta: { ...card.meta, name: newName } });
  const target = checkSlug(newName);
  if (existsSync(currentFile(target))) throw new Error(`已存在同名卡：${target}`);
  return writeRev(target, copy, `复制自 ${slug}`);
}

// 删除＝把 card.json 改名存档，rev 历史一个不动；绝不做 rm。
export function deleteCard(slug) {
  const f = currentFile(slug);
  if (!existsSync(f)) throw new Error(`卡不存在：${slug}`);
  const tomb = path.join(cardDir(slug), `deleted-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  renameSync(f, assertWritable(tomb, CARDS_DIR));
  return { slug, tombstone: path.basename(tomb), revsKept: listRevs(slug).length };
}

export function importCard(raw, newName) {
  const card = normalizeCard(raw);
  if (newName) card.meta.name = newName;
  const slug = checkSlug(card.meta.name);
  if (existsSync(currentFile(slug))) throw new Error(`已存在同名卡：${slug}`);
  return writeRev(slug, card, '导入');
}

export function exportCard(slug, format) {
  const { card } = readCard(slug);
  mkdirSync(EXPORTS_DIR, { recursive: true });
  const safe = checkSlug(slug);
  if (format === 'json') {
    const file = assertWritable(path.join(EXPORTS_DIR, `${safe}.json`), EXPORTS_DIR);
    // 导出形状只有 schema/meta/blocks：密钥、路径、rev 元信息一律不进。
    const bytes = writeJsonVerified(file, exportShape(card));
    return { file, bytes, format };
  }
  if (format === 'md') {
    const file = assertWritable(path.join(EXPORTS_DIR, `${safe}.md`), EXPORTS_DIR);
    const text = renderMarkdown(card);
    writeFileSync(file, text, 'utf8');
    if (readFileSync(file, 'utf8') !== text) throw new Error(`写后回读不一致：${file}`);
    return { file, bytes: Buffer.byteLength(text, 'utf8'), format };
  }
  throw new Error(`未知导出格式：${format}`);
}

// —— 试聊会话：每卡一份 chat.json，属于会话状态不是 rev 历史，可整体重写、可清空 ——
const chatFile = (slug) => assertWritable(path.join(cardDir(slug), 'chat.json'), CARDS_DIR);

export function readChat(slug) {
  const f = chatFile(slug);
  if (!existsSync(f)) return [];
  const arr = JSON.parse(readFileSync(f, 'utf8'));
  if (!Array.isArray(arr)) throw new Error('chat.json 不是数组');
  return arr.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string');
}

export function appendChat(slug, messages) {
  if (!existsSync(currentFile(slug))) throw new Error(`卡不存在：${slug}`);
  const all = [...readChat(slug), ...messages];
  const text = JSON.stringify(all, null, 2) + '\n';
  const f = chatFile(slug);
  writeFileSync(f, text, 'utf8');
  if (readFileSync(f, 'utf8') !== text) throw new Error(`chat 写后回读不一致：${f}`);
  return all;
}

export function clearChat(slug) {
  const f = chatFile(slug);
  if (existsSync(f)) writeFileSync(f, '[]\n', 'utf8');
  return [];
}
