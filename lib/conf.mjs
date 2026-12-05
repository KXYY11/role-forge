// 唯一路径层。解析顺序：env → role-forge.config.json → 包内相对。
// 再出现第二处写死路径就是回归。相对路径一律相对 APP_HOME，不用 cwd。
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const APP_HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_FILE = process.env.ROLEFORGE_CONFIG || path.join(APP_HOME, 'role-forge.config.json');

let fileConfig = {};
if (existsSync(CONFIG_FILE)) {
  try { fileConfig = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')); }
  catch (e) { throw new Error(`配置文件读不出来：${CONFIG_FILE} — ${e.message}`); }
}
export const CONFIG = fileConfig;

// ROLEFORGE_DATA 只用于探针：把整个数据面挪到临时目录，不动真实卡。
const DATA = process.env.ROLEFORGE_DATA ? path.resolve(process.env.ROLEFORGE_DATA) : APP_HOME;
const pick = (envKey, cfgKey, fallback) =>
  path.resolve(process.env[envKey] || fileConfig[cfgKey] || path.join(DATA, fallback));

export const CARDS_DIR = pick('ROLEFORGE_CARDS_DIR', 'cardsDir', 'cards');
export const TEMPLATES_DIR = pick('ROLEFORGE_TEMPLATES_DIR', 'templatesDir', 'templates');
export const EXPORTS_DIR = pick('ROLEFORGE_EXPORTS_DIR', 'exportsDir', 'exports');
export const API_FILE = process.env.ROLEFORGE_API_FILE
  ? path.resolve(process.env.ROLEFORGE_API_FILE)
  : path.join(APP_HOME, 'api.local.json');

export const PORT_DEFAULT = Number(process.env.PORT || fileConfig.port || 7810);
export const PORT_AUTO_SHIFT = fileConfig.portAutoShift !== false; // 默认开：被占就 +1 并打印
export const OPEN_BROWSER = fileConfig.openBrowser === true; // 默认不开浏览器

export const ISOLATION = {
  cardsInsideApp: CARDS_DIR.startsWith(APP_HOME + path.sep),
  exportsInsideApp: EXPORTS_DIR.startsWith(APP_HOME + path.sep),
};

export function preflight() {
  const problems = [];
  for (const [label, dir] of [['cards', CARDS_DIR], ['templates', TEMPLATES_DIR], ['exports', EXPORTS_DIR]]) {
    try { mkdirSync(dir, { recursive: true }); }
    catch (e) { problems.push(`${label} 目录建不起来：${dir} — ${e.message}`); }
  }
  // 写盘面只允许 cards / exports / templates；API 密钥文件永远不进导出。
  if (API_FILE.startsWith(EXPORTS_DIR + path.sep)) problems.push('api.local.json 不许落在 exports 之下');
  return { ok: problems.length === 0, problems };
}
