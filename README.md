# 角色工坊 role-forge

本机角色卡工作台：**写卡 / 试聊 / AI 提案式改卡**。只监听 `127.0.0.1`，数据全部留在你自己的电脑里。

它不是上线器 —— 不连任何聊天平台，没有账号系统，不上传任何数据。

## 两种用法

### A. 解压即用（不写代码就选这个）

到 [Releases](../../releases) 下载 `role-forge-friends-*.zip`，解压到任意目录，双击 `启动.cmd`。
包内自带 Node 运行时，**本机不需要装任何东西**；端口被占会自动换下一个（7810 → 7830），真实地址看弹出的窗口。

### B. 从源码跑（要改代码选这个）

需要 Node.js 22 或以上。

```bash
node server.mjs
# 或
npm start
```

默认 <http://127.0.0.1:7810>，端口被占自动 +1，控制台会打印真实端口。

## 它能做什么

- **写卡**：一张卡由若干「块」组成（身份 / 性格 / 说话方式 / 背景 / 口癖 / 禁忌 / 示例对话 / 自定义），可拖顺序、逐块编辑。
- **模板库**：内置 12 套骨架，可搜索、按分类筛选、预览；支持整套新建，也支持只插一块或逐句插素材。来源与许可见 [`templates/SOURCES.md`](templates/SOURCES.md)。
- **版本历史**：每次保存都追加一个 `rev-NNN`，**永不覆盖**；回滚也是新增一版，历史一直都在。
- **预览与导出**：一套渲染器同时供预览和导出（JSON / Markdown），导出内容只有 `schema / meta / blocks`。
- **试聊**：直接拿当前编辑中的内容试，不用先保存；每张卡独立会话，可清空。

## 一条硬规矩：AI 只能提案

服务端只有 `/api/ai/propose`，返回的是 **before / after diff**；**不存在**「AI 直接写入」的路由。
你点「采纳」只改浏览器里的缓冲，真正落盘永远要你自己点「保存」。

这条是结构保证，不是提示词约定 —— 想给这个工具加 AI 能力，也不该破它。

## 数据放在哪

全部在程序自己所在目录下，跟着目录走：

```
cards/<卡名>/card.json      当前稿（head 指针 + 内容）
cards/<卡名>/rev-NNN.json   每一版历史
cards/<卡名>/chat.json      该卡的试聊记录
templates/*.json            模板（12 套内置 + 你自己存的）
exports/                    导出产物
```

删除一张卡＝把 `card.json` 改名存档（`deleted-<时间>.json`），**rev 历史一个不删**。

想整体搬家可以用环境变量集中改路径：`ROLEFORGE_DATA`（数据根）、`ROLEFORGE_CARDS_DIR`、`ROLEFORGE_EXPORTS_DIR`、`ROLEFORGE_TEMPLATES_DIR`；也可以放一个 `role-forge.config.json`。

## 可选：接上你自己的 AI

「AI 改卡」和「试聊」需要你自己填一个 OpenAI 兼容的接口：地址、模型名、API Key。
配置写在 `api.local.json`，**该文件已被 `.gitignore` 排除，不会被提交**；接口不会回显你的密钥，导出里也不含密钥。

不用 AI 的话，写卡、模板、预览、导出、版本历史全部可离线使用。

## 自检探针

仓库带一套自检脚本，覆盖存储、模板、试聊、AI 提案、模型列表、使用说明、内置模板七个面：

```bash
node probe/__probe_m1.mjs    # 存储 / 渲染 / 导出
node probe/__probe_m2.mjs    # 模板
node probe/__probe_m3.mjs    # 试聊（mock 上游）
node probe/__probe_m4.mjs    # AI 提案（mock 上游）
node probe/__probe_m5.mjs    # 模型列表
node probe/__probe_m6.mjs    # 独立使用说明
node probe/__probe_m7.mjs    # 内置模板与卡片式模板库
```

当前基线：**215 项通过 / 0 失败**，含多组变异负控（故意改坏真文件 → 子探针必须转红 → 再逐字恢复）。

便携包的构建与验收脚本也在 `probe/`：`__build_clean_package.ps1` 打包并做隐私扫描，`__verify_clean_package.ps1` 把打出来的 zip 解压、起服务、走一遍真实读写再核对。

## 目录

```
server.mjs            HTTP 入口，只监听 127.0.0.1
lib/conf.mjs          唯一路径层（env → 配置文件 → 包内相对）
lib/store.mjs         唯一写盘层（越界硬断言 + rev 只追加）
lib/render.mjs        唯一渲染器（预览与导出共用）
lib/ai.mjs            OpenAI 兼容配置与调用（密钥不回显）
lib/ai-edit.mjs       提案式改卡（只产出 diff）
lib/templates.mjs     模板读写（内置 12 套默认拒删）
public/               前端（无构建步骤，原生 HTML/CSS/JS）
templates/            12 套模板 + SOURCES.md
probe/                自检探针与打包脚本
```

## 许可证

[MIT](LICENSE)。`templates/` 下 10 套模板改编自 [prompts.chat](https://prompts.chat)（CC0），出处逐条记在 [`templates/SOURCES.md`](templates/SOURCES.md)。