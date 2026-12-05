// 单页编辑器。一个数据只有一个编辑入口：meta 只在左边，块内容只在中间。
const $ = (id) => document.getElementById(id);
let state = null;
let current = null;      // 当前卡的缓冲（未保存的改动也只在这里）
let currentSlug = null;
let selectedBlock = null;
let dirty = false;

function toast(msg, isErr = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.hidden = false;
  clearTimeout(toast._h);
  toast._h = setTimeout(() => { t.hidden = true; }, isErr ? 6000 : 3000);
}

function toLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { hour12: false });
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function markDirty(v = true) {
  dirty = v;
  $('dirty').hidden = !v;
}

function kindLabel(kind) {
  const hit = (state?.kinds || []).find(([k]) => k === kind);
  return hit ? hit[1] : kind;
}

function fillKindSelect(sel) {
  sel.innerHTML = '';
  for (const [k, label] of state.kinds) {
    const o = document.createElement('option');
    o.value = k; o.textContent = label;
    sel.appendChild(o);
  }
}

function renderCardSelect() {
  const sel = $('cardSelect');
  sel.innerHTML = '';
  for (const c of state.cards) {
    const o = document.createElement('option');
    o.value = c.slug;
    o.textContent = c.error ? `${c.name}（读取失败）` : `${c.name} · ${c.head || '无版本'}`;
    sel.appendChild(o);
  }
  if (currentSlug) sel.value = currentSlug;
}

function renderMeta() {
  if (!current) return;
  $('metaName').value = current.meta.name;
  $('metaSummary').value = current.meta.summary;
  $('metaTags').value = current.meta.tags.join(', ');
}

function renderBlocks() {
  const ul = $('blockList');
  ul.innerHTML = '';
  if (!current) return;
  current.blocks.forEach((b, i) => {
    const li = document.createElement('li');
    li.dataset.id = b.id;
    if (b.id === selectedBlock) li.className = 'active';
    const head = document.createElement('div');
    head.className = 'b-head';
    const title = document.createElement('span');
    title.className = 'b-title';
    title.textContent = b.title;
    const kind = document.createElement('span');
    kind.className = 'b-kind';
    kind.textContent = kindLabel(b.kind);
    const mv = document.createElement('span');
    mv.className = 'b-move';
    for (const [txt, d] of [['↑', -1], ['↓', 1]]) {
      const btn = document.createElement('button');
      btn.textContent = txt;
      btn.title = d < 0 ? '上移' : '下移';
      btn.onclick = (e) => { e.stopPropagation(); moveBlock(i, d); };
      mv.appendChild(btn);
    }
    head.append(title, kind, mv);
    const snip = document.createElement('div');
    snip.className = 'b-snippet';
    snip.textContent = b.body.slice(0, 80) || '（空）';
    li.append(head, snip);
    li.onclick = () => { syncEditorToBuffer(); selectedBlock = b.id; renderBlocks(); renderEditor(); };
    ul.appendChild(li);
  });
}

function renderEditor() {
  const b = current?.blocks.find((x) => x.id === selectedBlock);
  $('editorEmpty').hidden = !!b;
  $('editorBox').hidden = !b;
  if (!b) return;
  $('blockTitle').value = b.title;
  $('blockKind').value = b.kind;
  $('blockBody').value = b.body;
}

function syncEditorToBuffer() {
  if (!current || !selectedBlock) return;
  const b = current.blocks.find((x) => x.id === selectedBlock);
  if (!b || $('editorBox').hidden) return;
  b.title = $('blockTitle').value;
  b.kind = $('blockKind').value;
  b.body = $('blockBody').value;
}

function moveBlock(i, d) {
  syncEditorToBuffer();
  const j = i + d;
  if (j < 0 || j >= current.blocks.length) return;
  const [b] = current.blocks.splice(i, 1);
  current.blocks.splice(j, 0, b);
  current.blocks.forEach((x, k) => { x.order = k; });
  markDirty();
  renderBlocks();
  refreshPreview();
}

async function loadState() {
  state = await api('/api/state');
  renderCardSelect();
  fillKindSelect($('newKind'));
  fillKindSelect($('blockKind'));
  renderTemplates();
}

// —— 模板库：卡片负责浏览与筛选，预览里保留整块/逐句插入 ——
let templateCategory = '全部';

function openTemplateGallery() {
  renderTemplates();
  const dlg = $('templateGallery');
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');
}

function createFromTemplate(t) {
  return async () => {
    const cardName = prompt(`用「${t.name}」新建卡，卡名：`);
    if (!cardName) return;
    try {
      const out = await api('/api/card/create', { name: cardName, templateId: t.id });
      $('templateGallery').close();
      toast(`已按模板新建 ${out.rev}`);
      await loadState(); await loadCard(out.slug);
    } catch (e) { toast(e.message, true); }
  };
}

function renderTemplatePreview(t) {
  const details = document.createElement('details');
  details.className = 'tpl-details';
  const summary = document.createElement('summary');
  summary.textContent = `预览 ${t.blocks.length} 块骨架与素材`;
  details.appendChild(summary);
  const preview = document.createElement('div');
  preview.className = 'tpl-preview';
  t.blocks.forEach((b) => {
    const bd = document.createElement('div');
    bd.className = 'tpl-block';
    const bt = document.createElement('div');
    bt.className = 'tpl-block-title';
    const label = document.createElement('span');
    label.textContent = `${b.title}（${kindLabel(b.kind)}）`;
    const ins = document.createElement('button');
    ins.textContent = '插入块';
    ins.title = '在当前卡末尾加一块同标题同类型的空块';
    ins.onclick = () => {
      if (!current) return toast('先选一张卡', true);
      syncEditorToBuffer();
      const id = 'b' + Date.now().toString(36) + Math.floor(Math.random() * 100);
      current.blocks.push({ id, title: b.title, kind: b.kind, body: '', order: current.blocks.length });
      selectedBlock = id;
      markDirty(); renderBlocks(); renderEditor(); refreshPreview();
      toast(`已把「${b.title}」加进当前缓冲`);
    };
    bt.append(label, ins);
    bd.appendChild(bt);
    if (b.body) {
      const body = document.createElement('p');
      body.className = 'tpl-body';
      body.textContent = b.body;
      bd.appendChild(body);
    }
    if (b.assets?.length) {
      const al = document.createElement('div');
      al.className = 'tpl-assets';
      for (const a of b.assets) {
        const row = document.createElement('div');
        row.className = 'tpl-asset';
        const txt = document.createElement('span');
        txt.className = 'txt';
        txt.textContent = a;
        const btn = document.createElement('button');
        btn.textContent = '插入';
        btn.title = '把这段素材追加到当前选中那块的正文末尾';
        btn.onclick = () => {
          if (!current || !selectedBlock) return toast('先在左边选中一块', true);
          syncEditorToBuffer();
          const blk = current.blocks.find((x) => x.id === selectedBlock);
          if (!blk) return;
          blk.body = blk.body ? blk.body.replace(/\s*$/, '') + '\n' + a : a;
          markDirty(); renderBlocks(); renderEditor(); refreshPreview();
          toast('素材已落缓冲，保存后才会写盘');
        };
        row.append(txt, btn);
        al.appendChild(row);
      }
      bd.appendChild(al);
    }
    preview.appendChild(bd);
  });
  details.appendChild(preview);
  return details;
}

function renderTemplates() {
  const box = $('tplList');
  box.innerHTML = '';
  const list = state.templates || [];
  $('tplCount').textContent = `${list.length} 套`;
  const query = ($('tplSearch')?.value || '').trim().toLocaleLowerCase('zh-CN');
  const categories = ['全部', ...new Set(list.map((t) => t.category || '其他'))];
  if (!categories.includes(templateCategory)) templateCategory = '全部';
  const filters = $('tplFilters');
  filters.innerHTML = '';
  for (const category of categories) {
    const btn = document.createElement('button');
    btn.textContent = category;
    btn.className = 'tpl-filter';
    btn.setAttribute('aria-pressed', String(category === templateCategory));
    btn.onclick = () => { templateCategory = category; renderTemplates(); };
    filters.appendChild(btn);
  }
  const visible = list.filter((t) => {
    if (templateCategory !== '全部' && (t.category || '其他') !== templateCategory) return false;
    if (!query) return true;
    const haystack = [t.name, t.description, t.category, t.source,
      ...t.blocks.flatMap((b) => [b.title, b.body, ...(b.assets || [])])].join('\n').toLocaleLowerCase('zh-CN');
    return haystack.includes(query);
  });
  $('tplEmpty').hidden = visible.length > 0;
  for (const t of visible) {
    const card = document.createElement('article');
    card.className = 'tpl';
    card.dataset.templateId = t.id;
    const top = document.createElement('div');
    top.className = 'tpl-top';
    const icon = document.createElement('span');
    icon.className = 'tpl-icon';
    icon.textContent = t.icon || '模';
    icon.setAttribute('aria-hidden', 'true');
    const category = document.createElement('span');
    category.className = 'tpl-category';
    category.textContent = t.category || '其他';
    top.append(icon, category);
    card.appendChild(top);
    const name = document.createElement('h3');
    name.className = 'tpl-name';
    name.textContent = t.name + (t.error ? '（读取失败）' : '');
    card.appendChild(name);
    const desc = document.createElement('p');
    desc.className = 'tpl-desc';
    desc.textContent = t.error || t.description;
    card.appendChild(desc);
    const meta = document.createElement('div');
    meta.className = 'tpl-meta';
    const assets = t.blocks.reduce((n, b) => n + (b.assets?.length || 0), 0);
    meta.textContent = `${t.blocks.length} 个内容块 · ${assets} 条素材`;
    card.appendChild(meta);
    if (t.source) {
      const source = document.createElement(t.source.includes('prompts.chat') ? 'a' : 'span');
      source.className = 'tpl-source';
      source.textContent = t.source;
      if (source.tagName === 'A') {
        source.href = 'https://github.com/f/prompts.chat/blob/main/prompts.csv';
        source.target = '_blank';
        source.rel = 'noopener';
      }
      card.appendChild(source);
    }
    const use = document.createElement('button');
    use.className = 'primary tpl-use';
    use.textContent = '用这套模板新建';
    use.disabled = !!t.error;
    use.onclick = createFromTemplate(t);
    card.appendChild(use);
    const del = document.createElement('button');
    del.className = 'tpl-del';
    del.textContent = '删除这套模板';
    del.onclick = async (ev) => {
      ev.stopPropagation();
      if (!confirm(`删掉模板「${t.name}」？只删本机这一个文件，不影响你的角色卡。`)) return;
      try {
        await api('/api/template/delete', { id: t.id });
      } catch (err) {
        if (!/内置/.test(err.message || '')) return toast('删除失败：' + (err.message || err), true);
        if (!confirm(`「${t.name}」是内置模板，删掉后包里就不再是完整的 12 套。仍要删除？`)) return;
        try { await api('/api/template/delete', { id: t.id, force: true }); }
        catch (e2) { return toast('删除失败：' + (e2.message || e2), true); }
      }
      toast(`已删除模板「${t.name}」`);
      await loadState();
      renderTemplates();
    };
    card.appendChild(del);
    if (!t.error) card.appendChild(renderTemplatePreview(t));
    box.appendChild(card);
  }
}

$('btnTemplates').onclick = openTemplateGallery;
$('btnTemplatesSide').onclick = openTemplateGallery;
$('tplClose').onclick = () => $('templateGallery').close();
$('tplSearch').addEventListener('input', renderTemplates);
$('templateGallery').addEventListener('click', (e) => {
  if (e.target === $('templateGallery')) $('templateGallery').close();
});

$('btnSaveTpl').onclick = async () => {
  if (!current) return toast('先选一张卡', true);
  syncEditorToBuffer();
  const name = prompt('模板名（也是文件名，不许含 \\ / : * ? " < > |）');
  if (!name) return;
  try {
    const out = await api('/api/template/save', { slug: currentSlug, card: current, name });
    toast(`已存为模板 ${out.id}（${out.bytes} B）`);
    await loadState();
  } catch (e) { toast(e.message, true); }
};

async function loadCard(slug) {
  const data = await api('/api/card?slug=' + encodeURIComponent(slug));
  currentSlug = slug;
  current = data.card;
  lastDiffs = []; // 旧卡的提案不带过切卡
  if ($('aiDiffs')) $('aiDiffs').innerHTML = '';
  if ($('aiZoom')) { $('aiZoom').hidden = true; setZoom(false); }
  selectedBlock = current.blocks[0]?.id || null;
  $('curRev').textContent = `${data.head} · ${toLocal(data.savedAt)}`;
  markDirty(false);
  renderMeta(); renderBlocks(); renderEditor(); renderRevs(data.revs);
  $('preview').textContent = data.markdown;
  renderCardSelect();
}

function renderRevs(revs) {
  $('revCount').textContent = `共 ${revs.length} 版`;
  const ul = $('revList');
  ul.innerHTML = '';
  for (const r of [...revs].reverse()) {
    const li = document.createElement('li');
    const head = document.createElement('div');
    head.className = 'rev-head';
    const name = document.createElement('span');
    name.className = 'rev-name';
    name.textContent = r.rev;
    const time = document.createElement('span');
    time.className = 'muted';
    time.textContent = toLocal(r.savedAt);
    const btn = document.createElement('button');
    btn.textContent = '回滚到这版';
    btn.onclick = async () => {
      if (!confirm(`回滚到 ${r.rev}？历史不会丢，会新增一版。`)) return;
      try {
        const out = await api('/api/card/restore', { slug: currentSlug, rev: r.rev });
        toast(`已回滚，新增 ${out.rev}`);
        await loadState(); await loadCard(currentSlug);
      } catch (e) { toast(e.message, true); }
    };
    head.append(name, time, btn);
    const note = document.createElement('div');
    note.className = 'rev-note';
    note.textContent = r.note || '（无备注）';
    li.append(head, note);
    ul.appendChild(li);
  }
}

async function refreshPreview() {
  if (!current) return;
  try {
    const out = await api('/api/preview', { card: current });
    $('preview').textContent = out.markdown;
  } catch (e) { $('preview').textContent = '预览失败：' + e.message; }
}

// —— 事件 ——
$('cardSelect').onchange = async (e) => {
  if (dirty && !confirm('当前有未保存改动，切卡会丢掉缓冲（已存的 rev 不受影响）。继续？')) {
    e.target.value = currentSlug; return;
  }
  await loadCard(e.target.value);
};

for (const [id, fn] of [
  ['metaName', (v) => { current.meta.name = v; }],
  ['metaSummary', (v) => { current.meta.summary = v; }],
  ['metaTags', (v) => { current.meta.tags = v.split(/[,，]/).map((s) => s.trim()).filter(Boolean); }],
]) {
  $(id).addEventListener('input', (e) => { if (!current) return; fn(e.target.value); markDirty(); refreshPreview(); });
}
for (const id of ['blockTitle', 'blockKind', 'blockBody']) {
  $(id).addEventListener('input', () => {
    if (!current || !selectedBlock) return;
    syncEditorToBuffer(); markDirty(); renderBlocks(); refreshPreview();
  });
}
$('blockKind').addEventListener('change', () => { syncEditorToBuffer(); markDirty(); renderBlocks(); refreshPreview(); });

$('btnAddBlock').onclick = async () => {
  if (!current) return toast('先选一张卡', true);
  syncEditorToBuffer();
  const kind = $('newKind').value;
  const id = 'b' + Date.now().toString(36);
  current.blocks.push({ id, title: kindLabel(kind), kind, body: '', order: current.blocks.length });
  selectedBlock = id;
  markDirty(); renderBlocks(); renderEditor(); refreshPreview();
};

$('btnPreview').onclick = refreshPreview;

$('btnSave').onclick = async () => {
  if (!current) return toast('先选一张卡', true);
  syncEditorToBuffer();
  try {
    const out = await api('/api/card/save', { slug: currentSlug, card: current, note: $('saveNote').value });
    toast(`已保存 ${out.rev}（历史未覆盖）`);
    $('saveNote').value = '';
    await loadState(); await loadCard(currentSlug);
  } catch (e) { toast(e.message, true); }
};

$('btnNew').onclick = async () => {
  const name = prompt('新卡名字（也是目录名，不许含 \\ / : * ? " < > |）');
  if (!name) return;
  try {
    const out = await api('/api/card/create', { name });
    toast(`已新建 ${out.rev}`);
    await loadState(); await loadCard(out.slug);
  } catch (e) { toast(e.message, true); }
};

$('btnDup').onclick = async () => {
  if (!currentSlug) return;
  const name = prompt('复制成什么名字？', (current?.meta.name || currentSlug) + '-副本');
  if (!name) return;
  try {
    const out = await api('/api/card/duplicate', { slug: currentSlug, name });
    toast(`已复制，新版本 ${out.rev}`);
    await loadState(); await loadCard(out.slug);
  } catch (e) { toast(e.message, true); }
};

$('btnDelete').onclick = async () => {
  if (!currentSlug) return;
  if (!confirm(`删除「${currentSlug}」的当前稿？rev 历史全部保留。`)) return;
  try {
    const out = await api('/api/card/delete', { slug: currentSlug });
    toast(`已删除当前稿，保留 ${out.revsKept} 个历史版本`);
    current = null; currentSlug = null;
    await loadState();
    if (state.cards.length) await loadCard(state.cards[0].slug);
    else { $('preview').textContent = ''; $('blockList').innerHTML = ''; $('editorBox').hidden = true; }
  } catch (e) { toast(e.message, true); }
};

$('btnImport').onclick = () => $('filePicker').click();
$('filePicker').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const card = JSON.parse(await f.text());
    const out = await api('/api/card/import', { card });
    toast(`已导入 ${out.rev}`);
    await loadState(); await loadCard(out.slug);
  } catch (err) { toast('导入失败：' + err.message, true); }
  e.target.value = '';
};

for (const [id, format] of [['btnExportJson', 'json'], ['btnExportMd', 'md']]) {
  $(id).onclick = async () => {
    if (!currentSlug) return;
    if (dirty && !confirm('有未保存改动。导出的是最近一次保存的 rev，不是当前缓冲。继续？')) return;
    try {
      const out = await api('/api/export', { slug: currentSlug, format });
      toast(`已导出：${out.file}（${out.bytes} B）`);
    } catch (e) { toast(e.message, true); }
  };
}

// —— 试聊抽屉：吃的是当前缓冲（未保存的改动也生效），历史每卡独立 ——
let chatBusy = false;

function renderChatLog(messages) {
  const log = $('chatLog');
  log.innerHTML = '';
  for (const m of messages) {
    const div = document.createElement('div');
    div.className = 'chat-msg ' + m.role;
    div.textContent = m.content;
    log.appendChild(div);
  }
  log.scrollTop = log.scrollHeight;
}

async function loadChat() {
  if (!currentSlug) { $('chatLog').innerHTML = '<div class="chat-msg sys">先选一张卡</div>'; return; }
  $('chatCardName').textContent = currentSlug;
  try {
    const out = await api('/api/chat?slug=' + encodeURIComponent(currentSlug));
    renderChatLog(out.messages);
    $('cfgBase').value = out.config.baseUrl || '';
    $('cfgModel').value = out.config.model || '';
  } catch (e) { toast(e.message, true); }
}

$('chatFab').onclick = async () => {
  $('chatDrawer').hidden = !$('chatDrawer').hidden;
  if (!$('chatDrawer').hidden) await loadChat();
};
$('chatClose').onclick = () => { setZoom(false); $('chatDrawer').hidden = true; };
$('chatSettingsBtn').onclick = () => { $('chatSettings').hidden = !$('chatSettings').hidden; };
$('chatClear').onclick = async () => {
  if (!currentSlug || !confirm('清空这张卡的试聊记录？卡本身和 rev 历史不受影响。')) return;
  try { await api('/api/chat/clear', { slug: currentSlug }); renderChatLog([]); } catch (e) { toast(e.message, true); }
};
$('cfgSave').onclick = async () => {
  try {
    const out = await api('/api/api-config', { baseUrl: $('cfgBase').value, model: $('cfgModel').value, apiKey: $('cfgKey').value });
    $('cfgKey').value = '';
    toast(`设置已存（hasKey=${out.hasKey}）`);
  } catch (e) { toast(e.message, true); }
};

let modelBusy = false;
$('cfgModels').onclick = async () => {
  if (modelBusy) return;
  const baseUrl = $('cfgBase').value.trim();
  if (!baseUrl) {
    $('cfgModelStatus').textContent = '先填 baseUrl；key 可现填，也可沿用已保存的旧密钥。';
    return;
  }
  modelBusy = true;
  $('cfgModels').disabled = true;
  $('cfgModels').textContent = '拉取中…';
  $('cfgModelStatus').textContent = '正在向上游请求模型列表…';
  try {
    const out = await api('/api/models', { baseUrl, apiKey: $('cfgKey').value });
    const list = $('cfgModelList');
    list.replaceChildren();
    for (const id of out.models) {
      const option = document.createElement('option');
      option.value = id;
      list.appendChild(option);
    }
    $('cfgModelStatus').textContent = out.models.length
      ? `已拉取 ${out.models.length} 个模型。点 model 框选择，也可继续手填。`
      : '上游返回了空列表；仍可手填模型名。';
    $('cfgModel').placeholder = out.models.length ? `从 ${out.models.length} 个模型里选，或手填` : '模型名';
    toast(out.models.length ? `已拉取 ${out.models.length} 个模型，未改动设置` : '模型列表为空');
  } catch (e) {
    $('cfgModelStatus').textContent = '拉取失败：' + e.message + '；仍可手填模型名。';
    toast('拉取失败：' + e.message, true);
  } finally {
    modelBusy = false;
    $('cfgModels').disabled = false;
    $('cfgModels').textContent = '拉取模型';
  }
};

async function sendChat() {
  if (chatBusy) return;
  if (!currentSlug || !current) return toast('先选一张卡', true);
  const text = $('chatText').value.trim();
  if (!text) return;
  syncEditorToBuffer(); // 试聊吃的就是当前缓冲，包含没保存的改动
  chatBusy = true;
  $('chatSend').textContent = '等回话…';
  renderChatLog([...readVisibleChat(), { role: 'user', content: text }, { role: 'sys', content: '…' }]);
  $('chatText').value = '';
  try {
    const out = await api('/api/chat/send', { slug: currentSlug, card: current, message: text });
    renderChatLog(out.messages);
  } catch (e) {
    renderChatLog(readVisibleChat().filter((m) => m.content !== '…'));
    toast('试聊失败：' + e.message, true);
    $('chatText').value = text; // 话还给他，不吞
  } finally {
    chatBusy = false;
    $('chatSend').textContent = '发送';
  }
}

function readVisibleChat() {
  return [...$('chatLog').children].map((el) => ({
    role: el.classList.contains('user') ? 'user' : el.classList.contains('assistant') ? 'assistant' : 'sys',
    content: el.textContent,
  }));
}

$('chatSend').onclick = sendChat;
$('chatText').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
});

// —— AI 改卡：提案带 diff，逐条点头；采纳只改缓冲，落盘仍走「保存」 ——
let aiBusy = false;
let lastDiffs = [];

$('aiPropose').onclick = async () => {
  if (aiBusy) return;
  if (!current) return toast('先选一张卡', true);
  const instruction = $('aiInstruction').value.trim();
  if (!instruction) return toast('先写一句修改要求', true);
  syncEditorToBuffer();
  aiBusy = true;
  $('aiPropose').textContent = '生成中…';
  try {
    const out = await api('/api/ai/propose', { card: current, instruction });
    lastDiffs = out.diffs;
    renderDiffs();
    if (!out.diffs.length) toast('AI 没提任何修改');
  } catch (e) { toast('提案失败：' + e.message, true); }
  finally { aiBusy = false; $('aiPropose').textContent = '生成提案'; }
};

function renderDiffs() {
  const box = $('aiDiffs');
  box.innerHTML = '';
  for (const d of lastDiffs) {
    const div = document.createElement('div');
    div.className = 'diff' + (d.ok ? '' : ' bad');
    const head = document.createElement('div');
    head.className = 'diff-head';
    const title = document.createElement('span');
    title.className = 'grow';
    title.textContent = d.ok ? d.summary : `提案 #${d.idx + 1} 被拒：${d.reason}`;
    head.appendChild(title);
    if (d.ok && !d.adopted) {
      const yes = document.createElement('button');
      yes.textContent = '采纳';
      yes.onclick = () => adoptDiff(d, yes);
      const no = document.createElement('button');
      no.textContent = '忽略';
      no.onclick = () => { div.remove(); };
      head.append(yes, no);
    }
    div.appendChild(head);
    if (d.ok) {
      for (const [label, text] of [['现在', d.before], ['改成', d.after]]) {
        const lab = document.createElement('div');
        lab.className = 'diff-label';
        lab.textContent = label;
        const pre = document.createElement('pre');
        pre.textContent = text || '（空）';
        div.append(lab, pre);
      }
    }
    box.appendChild(div);
  }
  $('aiZoom').hidden = !box.querySelector('.diff');
}

// 放大看：把提案面板提到整窗，长提案一次滚到底；再点一次或按 Esc 还原
let aiBackdrop = null;
function setZoom(on) {
  const panel = document.querySelector('.ai-edit');
  if (!panel) return;
  panel.classList.toggle('zoom', on);
  // 抽屉是 position:fixed 且 z-index:16，会自成层叠上下文：面板的 z-index:40 只在抽屉内部有效，
  // 对外仍按 16 参与排序，于是遮罩（z-index:39）整片盖在放大后的面板上——滚轮和点击全落到遮罩。
  // 放大时把抽屉一起抬到遮罩之上，面板才真的能被滚。
  const drawer = document.getElementById('chatDrawer');
  if (drawer) drawer.classList.toggle('zooming', on);
  $('aiZoom').textContent = on ? '还原大小' : '放大看';
  if (on) {
    aiBackdrop = document.createElement('div');
    aiBackdrop.className = 'ai-backdrop';
    aiBackdrop.onclick = () => setZoom(false);
    document.body.appendChild(aiBackdrop);
    panel.scrollTop = 0;
  } else if (aiBackdrop) { aiBackdrop.remove(); aiBackdrop = null; }
}
$('aiZoom').onclick = () => setZoom(!document.querySelector('.ai-edit')?.classList.contains('zoom'));
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.querySelector('.ai-edit')?.classList.contains('zoom')) setZoom(false);
});

function adoptDiff(d, btn) {
  if (!current) return;
  syncEditorToBuffer();
  if (d.type === 'replace-block') {
    const blk = current.blocks.find((b) => b.id === d.blockId);
    if (!blk) return toast('那块已经不在了，提案作废', true);
    blk.body = d.after;
    blk.title = d.title;
  } else if (d.type === 'insert-block') {
    const blk = { id: 'b' + Date.now().toString(36) + Math.floor(Math.random() * 100), title: d.title, kind: d.kind, body: d.after, order: 0 };
    const at = d.afterBlockId ? current.blocks.findIndex((b) => b.id === d.afterBlockId) + 1 : 0;
    current.blocks.splice(at, 0, blk);
    current.blocks.forEach((x, k) => { x.order = k; });
    selectedBlock = blk.id;
  } else if (d.type === 'set-meta') {
    if (typeof d.name === 'string' && d.name) current.meta.name = d.name;
    if (typeof d.summaryText === 'string') current.meta.summary = d.summaryText;
    if (Array.isArray(d.tags)) current.meta.tags = d.tags.map(String);
    renderMeta();
  }
  d.adopted = true;
  btn.textContent = '已落缓冲（未保存）';
  btn.disabled = true;
  markDirty(); renderBlocks(); renderEditor(); refreshPreview();
  toast('已落进缓冲，没写盘；点「保存」才会新增 rev');
}

// 切卡后抽屉如果开着，跟着换会话
$('cardSelect').addEventListener('change', () => { if (!$('chatDrawer').hidden) loadChat(); });

(async () => {
  try {
    await loadState();
    if (state.cards.length) await loadCard(state.cards[0].slug);
    else $('preview').textContent = '还没有卡。点上面「新建」。';
  } catch (e) { toast(e.message, true); }
})();
