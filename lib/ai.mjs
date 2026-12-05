// 唯一 OpenAI 兼容客户端：试聊与 AI 辅助共用这一份配置。
// 密钥只读 api.local.json；永远不进导出、不进日志正文。
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { API_FILE } from './conf.mjs';
import { renderMarkdown } from './render.mjs';

export function readApiConfig() {
  if (!existsSync(API_FILE)) return { baseUrl: '', model: '', hasKey: false };
  const raw = JSON.parse(readFileSync(API_FILE, 'utf8'));
  return { baseUrl: String(raw.baseUrl || ''), model: String(raw.model || ''), hasKey: !!raw.apiKey };
}

export function writeApiConfig({ baseUrl, apiKey, model }) {
  const old = existsSync(API_FILE) ? JSON.parse(readFileSync(API_FILE, 'utf8')) : {};
  const next = {
    baseUrl: String(baseUrl ?? old.baseUrl ?? ''),
    model: String(model ?? old.model ?? ''),
    apiKey: apiKey === undefined || apiKey === '' ? old.apiKey || '' : String(apiKey), // 留空＝不改旧密钥
  };
  mkdirSync(path.dirname(API_FILE), { recursive: true });
  writeFileSync(API_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return readApiConfig();
}

function endpoint(baseUrl) {
  const b = String(baseUrl || '').replace(/\/+$/, '');
  if (!b) throw new Error('未配置：先在试聊设置里填 baseUrl / model / key');
  if (!/^https?:\/\//.test(b)) throw new Error('baseUrl 必须以 http(s):// 开头');
  return b.endsWith('/chat/completions') ? b : b + '/chat/completions';
}

function modelsEndpoint(baseUrl) {
  const b = String(baseUrl || '').replace(/\/+$/, '');
  if (!b) throw new Error('未配置：先在试聊设置里填 baseUrl / key');
  if (!/^https?:\/\//.test(b)) throw new Error('baseUrl 必须以 http(s):// 开头');
  if (b.endsWith('/models')) return b;
  return (b.endsWith('/chat/completions') ? b.slice(0, -'/chat/completions'.length) : b) + '/models';
}

export function buildMessages(card, history) {
  const system = renderMarkdown(card)
    + '\n（你正在扮演上面这张卡。试聊用的是当前缓冲，不等于已保存的 rev。）';
  return [{ role: 'system', content: system }, ...history];
}

// 非流式。timeoutMs 到点就 abort 并把错误说清，不静默挂住。
export async function chatCompletion(card, history, opts = {}) {
  return callModel(buildMessages(card, history), opts);
}

// 底层调用：messages 由调用方组装；试聊与 AI 提案共用同一份配置。
export async function callModel(messages, { timeoutMs = 90000 } = {}) {
  const cfg = readApiConfig();
  const url = endpoint(cfg.baseUrl);
  if (!cfg.model) throw new Error('未配置：缺 model');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readKey()}` },
      body: JSON.stringify({ model: cfg.model, stream: false, messages }),
      signal: ctl.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`上游 HTTP ${res.status}：${text.slice(0, 300)}`);
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('上游返回的不是 JSON：' + text.slice(0, 200)); }
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('上游响应里没有 choices[0].message.content');
    return content;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`上游 ${timeoutMs / 1000} 秒没回，已断开`);
    throw e;
  } finally { clearTimeout(timer); }
}

// 只拉模型列表，不写配置。apiKey 留空时沿用已保存的旧密钥；响应只保留模型 id。
export async function listModels({ baseUrl, apiKey, timeoutMs = 15000 } = {}) {
  const cfg = readApiConfig();
  const key = apiKey === undefined || apiKey === '' ? readKey() : String(apiKey);
  const url = modelsEndpoint(baseUrl ?? cfg.baseUrl);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
      signal: ctl.signal,
    });
    const text = await res.text();
    const safeText = key ? text.replaceAll(key, '[已隐藏]') : text;
    if (!res.ok) throw new Error(`上游 HTTP ${res.status}：${safeText.slice(0, 300)}`);
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('上游返回的不是 JSON：' + safeText.slice(0, 200)); }
    if (!Array.isArray(data.data)) throw new Error('上游响应里没有 data 数组');
    return [...new Set(data.data.map((m) => typeof m?.id === 'string' ? m.id.trim() : '').filter(Boolean))];
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`上游 ${timeoutMs / 1000} 秒没回，已断开`);
    throw e;
  } finally { clearTimeout(timer); }
}

function readKey() {
  if (!existsSync(API_FILE)) return '';
  return JSON.parse(readFileSync(API_FILE, 'utf8')).apiKey || '';
}
