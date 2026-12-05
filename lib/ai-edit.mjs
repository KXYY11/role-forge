// AI 编辑：只能产出「提案 + diff」，这个模块没有任何写盘能力。
// 采纳发生在浏览器缓冲里；落盘只能走用户自己点的「保存（写入新 rev）」。
import { callModel } from './ai.mjs';
import { normalizeCard, renderMarkdown, PRESET_KINDS } from './render.mjs';

const KINDS = new Set(PRESET_KINDS.map(([k]) => k));

const SYS = `你是一个角色卡编辑助手。用户会给你一张卡的 Markdown 和一句修改要求。
你只能输出一个 JSON 对象，不要输出任何别的字、不要用代码围栏。形状：
{"proposals":[
  {"type":"replace-block","blockId":"b1","title":"可选，新标题","body":"新的整块正文"},
  {"type":"insert-block","afterBlockId":"b1或空字符串表示插到最前","title":"标题","kind":"custom","body":"正文"},
  {"type":"set-meta","name":"可选","summary":"可选","tags":["可选"]}
]}
规则：
- replace-block 的 blockId 必须来自用户给出的块清单。
- 没把握的块不要动；不要求你每次都提出修改，可以返回空 proposals。
- body 是完整替换文本，不是补丁。

改卡质量准则（每条提案落笔前都要过一遍）：
【拟人】
- 说话像发消息：短句、碎片、口语词、语气词；一句只讲一件事。
- 禁书面语框架：「首先/其次/总之」「不是X而是Y」「值得注意的是」「让我们」这类不许出现在卡文和示例对话里。
- 示例对话要像真实聊天：允许不完整句、单字回复、想到哪说到哪；不许工整对仗、不许三段式。
- 保留卡里已有的口癖、习惯和脾气；改别处时不许顺手把它们抹平。
- 主体性：角色可以拒绝、可以不感兴趣、可以不赞同对方；不许写成有求必应的助手腔。
- 禁 AI 腔：不自我总结、不复述对方的问题、不堆形容词、不写「作为一个…」。
【准确】
- 只改用户要求的方向，没点名的块不动。
- 改完自己通读一遍：前后不许自相矛盾，同一件事不许在两处写成两个样。
- 事实、数字、背景设定没有依据就不要编造；拿不准就提空 proposals。`;

export function parseProposals(text) {
  let data;
  const cleaned = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { data = JSON.parse(cleaned); }
  catch { throw new Error('AI 返回的不是合法 JSON，提案作废：' + cleaned.slice(0, 120)); }
  if (!data || !Array.isArray(data.proposals)) throw new Error('AI 返回缺 proposals 数组，提案作废');
  return data.proposals;
}

// 把 AI 原话变成「可审的 diff」。非法提案不是静默丢弃，是带着原因出现在清单里。
export function buildDiffs(card, rawProposals) {
  const c = normalizeCard(card);
  const out = [];
  rawProposals.forEach((p, i) => {
    const idx = i;
    if (!p || typeof p !== 'object') return out.push({ idx, ok: false, reason: '提案不是对象' });
    if (p.type === 'replace-block') {
      const blk = c.blocks.find((b) => b.id === p.blockId);
      if (!blk) return out.push({ idx, ok: false, reason: `replace-block 指向不存在的块：${p.blockId}` });
      if (typeof p.body !== 'string') return out.push({ idx, ok: false, reason: 'replace-block 缺 body 字符串' });
      return out.push({
        idx, ok: true, type: p.type, blockId: blk.id,
        title: typeof p.title === 'string' && p.title ? p.title : blk.title,
        before: blk.body, after: p.body, summary: `替换「${blk.title}」整块`,
      });
    }
    if (p.type === 'insert-block') {
      if (typeof p.body !== 'string' || !p.title) return out.push({ idx, ok: false, reason: 'insert-block 缺 title/body' });
      if (p.afterBlockId && !c.blocks.some((b) => b.id === p.afterBlockId)) {
        return out.push({ idx, ok: false, reason: `insert-block 的 afterBlockId 不存在：${p.afterBlockId}` });
      }
      const kind = KINDS.has(p.kind) ? p.kind : 'custom';
      return out.push({
        idx, ok: true, type: p.type, afterBlockId: p.afterBlockId || '',
        title: p.title, kind, before: '', after: p.body, summary: `新增块「${p.title}」`,
      });
    }
    if (p.type === 'set-meta') {
      const before = JSON.stringify({ name: c.meta.name, summary: c.meta.summary, tags: c.meta.tags });
      const after = JSON.stringify({
        name: typeof p.name === 'string' && p.name ? p.name : c.meta.name,
        summary: typeof p.summary === 'string' ? p.summary : c.meta.summary,
        tags: Array.isArray(p.tags) ? p.tags.map(String) : c.meta.tags,
      });
      return out.push({ idx, ok: true, type: p.type, before, after, summary: '改元信息（名字/简介/标签）', name: p.name, summaryText: p.summary, tags: p.tags });
    }
    return out.push({ idx, ok: false, reason: `未知提案类型：${p.type}` });
  });
  return out;
}

export async function proposeEdits(card, instruction) {
  const c = normalizeCard(card);
  const list = c.blocks.map((b) => `${b.id} = ${b.title}（${b.kind}）`).join('\n');
  const user = `【块清单】\n${list}\n\n【当前卡 Markdown】\n${renderMarkdown(c)}\n\n【修改要求】\n${instruction}`;
  const text = await callModel([{ role: 'system', content: SYS }, { role: 'user', content: user }]);
  const raw = parseProposals(text);
  return buildDiffs(c, raw); // 只返回 diff，不写盘、不改调用方的卡
}
