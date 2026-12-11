// ~/.claude/ochx1306/environment-state/ の設定と状態のファイルの読み書き。手で編集する設定と、タスクが書く状態を同じ場所に置く。
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIRECTORY = path.join(os.homedir(), '.claude', 'ochx1306', 'environment-state');
const CONFIG_PATH = path.join(DIRECTORY, 'config.json');
const STATE_PATH = path.join(DIRECTORY, 'state.json');
const PROMPTED_SESSIONS_PATH = path.join(DIRECTORY, 'prompted-sessions.json');

const ITEMS = ['time', 'battery', 'network', 'cpu', 'disk'];
const DEFAULT_SLOW_RATIO = 1.5;
const DEFAULT_LOW_GIB = 20;

/**
 * 設定のファイルを読み込む
 *
 * 検査した設定を返す。ファイルがなければ config を null にする。形が決まりに合わなければ error に理由を入れる。
 *
 * @returns {{config: object|null, error: string|null}}
 */
function loadConfig() {
  let raw;
  try {
    raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  } catch {
    return { config: null, error: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { config: null, error: `${CONFIG_PATH} を JSON として読めない` };
  }
  const items = parsed.items ?? {};
  const unknownItems = Object.keys(items).filter((name) => !ITEMS.includes(name));
  if (unknownItems.length > 0) {
    return { config: null, error: `${CONFIG_PATH} の items に、知らない項目がある: ${unknownItems.join(', ')}` };
  }
  if (Object.values(items).some((value) => typeof value !== 'boolean')) {
    return { config: null, error: `${CONFIG_PATH} の items の値は true か false にする` };
  }
  const network = parsed.network ?? {};
  for (const key of ['home', 'work', 'tethering']) {
    const names = network[key] ?? [];
    if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) {
      return { config: null, error: `${CONFIG_PATH} の network.${key} は文字列の配列にする` };
    }
  }
  const slowRatio = parsed.cpu?.slowRatio ?? DEFAULT_SLOW_RATIO;
  const lowGiB = parsed.disk?.lowGiB ?? DEFAULT_LOW_GIB;
  if (typeof slowRatio !== 'number' || slowRatio <= 1 || typeof lowGiB !== 'number' || lowGiB < 0) {
    return { config: null, error: `${CONFIG_PATH} の cpu.slowRatio は 1 より大きい数、disk.lowGiB は 0 以上の数にする` };
  }
  return {
    config: {
      items: Object.fromEntries(ITEMS.map((name) => [name, items[name] === true])),
      network: { home: network.home ?? [], work: network.work ?? [], tethering: network.tethering ?? [] },
      cpu: { slowRatio },
      disk: { lowGiB },
    },
    error: null,
  };
}

/**
 * 設定のファイルを、検査せずに読み込む
 *
 * 項目を足すときに、ユーザーが書いたほかの値を保持するため。ファイルがないか読めなければ、空のオブジェクトを返す。
 *
 * @returns {object}
 */
function readRawConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * JSON の値を、途中で読まれても壊れないように、一時ファイルを経由して書き込む
 *
 * @param {string} filePath
 * @param {unknown} value
 */
function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryPath, filePath);
}

/**
 * JSON のファイルを読み込む
 *
 * ファイルがないか、JSON として読めなければ null を返す。
 *
 * @param {string} filePath
 * @returns {any}
 */
function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

module.exports = {
  CONFIG_PATH,
  DEFAULT_LOW_GIB,
  DEFAULT_SLOW_RATIO,
  DIRECTORY,
  ITEMS,
  PROMPTED_SESSIONS_PATH,
  STATE_PATH,
  loadConfig,
  readJson,
  readRawConfig,
  writeJson,
};
