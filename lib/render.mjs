// 唯一渲染器：预览与导出共用这一份代码；AI 不参与排版。
export const SCHEMA = 'role-forge/1';

export const PRESET_KINDS = [
  ['identity', '身份'],
  ['personality', '性格'],
  ['speaking', '说话方式'],
  ['background', '背景'],
  ['catchphrase', '口癖'],
  ['taboo', '禁忌'],
  ['examples', '示例对话'],
  ['custom', '自定义'],
];
export const KIND_LABEL = Object.fromEntries(PRESET_KINDS);

export function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('卡不是对象');
  const meta = raw.meta || {};
  const name = String(meta.name || '').trim();
  if (!name) throw new Error('卡没有名字');
  if (!Array.isArray(raw.blocks)) throw new Error('blocks 必须是数组');
  const ids = new Set();
  const blocks = raw.blocks.map((b, i) => {
    if (!b || typeof b !== 'object') throw new Error(`第 ${i + 1} 块不是对象`);
    const id = String(b.id || `b${i + 1}`);
    if (ids.has(id)) throw new Error(`块 id 重复：${id}`);
    ids.add(id);
    return {
      id,
      title: String(b.title ?? '').trim() || KIND_LABEL[b.kind] || '自定义',
      kind: KIND_LABEL[b.kind] ? b.kind : 'custom',
      body: String(b.body ?? ''),
      order: Number.isFinite(b.order) ? b.order : i,
    };
  });
  blocks.sort((a, b) => a.order - b.order);
  return {
    schema: SCHEMA,
    meta: {
      name,
      summary: String(meta.summary || ''),
      tags: Array.isArray(meta.tags) ? meta.tags.map(String).filter(Boolean) : [],
    },
    blocks,
  };
}

export function emptyCard(name) {
  return normalizeCard({
    meta: { name, summary: '', tags: [] },
    blocks: [
      { id: 'b1', title: '身份', kind: 'identity', body: '', order: 0 },
      { id: 'b2', title: '性格', kind: 'personality', body: '', order: 1 },
      { id: 'b3', title: '说话方式', kind: 'speaking', body: '', order: 2 },
    ],
  });
}

// 导出内容只允许 schema/meta/blocks —— 任何运行期字段（密钥、路径）都进不来。
export function exportShape(card) {
  const c = normalizeCard(card);
  return { schema: c.schema, meta: c.meta, blocks: c.blocks };
}

export function renderMarkdown(card) {
  const c = normalizeCard(card);
  const parts = [`# ${c.meta.name}`];
  if (c.meta.summary) parts.push(`> ${c.meta.summary}`);
  if (c.meta.tags.length) parts.push(`标签：${c.meta.tags.join(' / ')}`);
  for (const b of c.blocks) {
    parts.push(`## ${b.title}\n\n${b.body.trim()}`);
  }
  return parts.join('\n\n') + '\n';
}
