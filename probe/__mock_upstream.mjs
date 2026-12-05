// 本机 mock 上游：给 UI 端到端验证用，不是探针断言的一部分。
// 用法：node probe/__mock_upstream.mjs [port]
import http from 'node:http';
const port = Number(process.argv[2] || 7840);
http.createServer(async (req, res) => {
  let text = '';
  for await (const c of req) text += c;
  let body = {};
  try { body = JSON.parse(text); } catch {}
  const isEdit = body.messages?.[0]?.content?.includes('角色卡编辑助手');
  const content = isEdit
    ? JSON.stringify({ proposals: [{ type: 'replace-block', blockId: 'b1', body: 'AI改过的身份（mock）：旧书店店员，毒舌加倍。' }] })
    : '阿灯：哼，知道了。';
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
}).listen(port, '127.0.0.1', () => console.log(`mock upstream on ${port}`));
