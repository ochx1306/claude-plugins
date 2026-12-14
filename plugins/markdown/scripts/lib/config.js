// ~/.claude/ochx1306/markdown/config.json の読み書き。仕事で使うサービス名などを、リポジトリに置かずに済むため、ホームに置く。
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_PATH = path.join(os.homedir(), '.claude', 'ochx1306', 'markdown', 'config.json');

/**
 * パスを比較できる形に正規化する
 *
 * @param {string} target
 * @returns {string}
 */
function normalizePath(target) {
  const resolved = path.resolve(target.replace(/^~(?=$|[\\/])/, os.homedir()));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 設定ファイルを読み込む
 *
 * @returns {{config: object, error: string|null}} ファイルがなければ空のオブジェクト
 */
function readConfig() {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    return { config: {}, error: e.code === 'ENOENT' ? null : `${CONFIG_PATH} を JSON として読めない` };
  }
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    return { config: {}, error: `${CONFIG_PATH} は JSON のオブジェクトにする` };
  }
  const { repos = [] } = config;
  if (!Array.isArray(repos) || repos.some((r) => r === null || typeof r !== 'object' || typeof r.path !== 'string')) {
    return { config: {}, error: `${CONFIG_PATH} の repos は path を持つオブジェクトの配列にする` };
  }
  return { config, error: null };
}

/**
 * repos のうち、リポジトリのルートを含むルールを探す
 *
 * ワークツリーをリポジトリの中に置いたときも同じ設定にするため、パスの前方一致で照合し、最も長いものを選ぶ。
 *
 * @param {object} config
 * @param {string} repoRoot
 * @returns {object|null} 一致するものがなければ null
 */
function findRepoRule(config, repoRoot) {
  const root = normalizePath(repoRoot);
  const matched = (config.repos || [])
    .filter((r) => {
      const rulePath = normalizePath(r.path);
      return root === rulePath || root.startsWith(rulePath.endsWith(path.sep) ? rulePath : rulePath + path.sep);
    })
    .sort((a, b) => normalizePath(b.path).length - normalizePath(a.path).length);
  return matched[0] || null;
}

/**
 * 値が文字列の配列かを判定する
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isStringArray(value) {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

/**
 * リポジトリに適用する設定を読み込む
 *
 * excludePaths は、一致したルールの値が最上位の値を置き換える。
 * terms は、一致したルールの値を最上位の値に足し合わせる。どのリポジトリでも使う製品名などを、ルールごとに書き直さずに済むため。
 *
 * @param {string|null} repoRoot null なら最上位の設定だけを使う
 * @returns {{excludePaths: string[], terms: string[], errors: string[]}} 問題のある項目は既定値の空の配列にする
 */
function loadSettings(repoRoot) {
  const { config, error } = readConfig();
  const errors = error ? [error] : [];
  const rule = repoRoot === null ? null : findRepoRule(config, repoRoot);

  let excludePaths = (rule && rule.excludePaths) ?? config.excludePaths ?? [];
  if (!isStringArray(excludePaths)) {
    errors.push(`${CONFIG_PATH} の excludePaths は文字列の配列にする`);
    excludePaths = [];
  }

  const termLists = [config.terms ?? [], (rule && rule.terms) ?? []];
  let terms = [];
  if (termLists.every(isStringArray)) {
    terms = [...new Set(termLists.flat().filter((t) => t !== ''))];
  } else {
    errors.push(`${CONFIG_PATH} の terms は文字列の配列にする`);
  }
  return { excludePaths, terms, errors };
}

/**
 * 設定ファイルの terms に語を追加する
 *
 * repoRoot を渡したときは、そのリポジトリに一致するルールに追加する。ルールがなければ、リポジトリのルートのパスで作る。
 *
 * @param {string} term
 * @param {string|null} repoRoot null なら最上位の terms に追加する
 * @returns {{added: boolean, target: string}} added は、まだ登録されていなかったか。target は追加した先の説明
 * @throws {Error} 設定ファイルが読めないか、追加する先の terms が文字列の配列でないとき
 */
function addTerm(term, repoRoot) {
  const { config, error } = readConfig();
  if (error) throw new Error(error);

  let owner = config;
  let target = '最上位の terms';
  if (repoRoot !== null) {
    owner = findRepoRule(config, repoRoot);
    if (owner === null) {
      owner = { path: repoRoot.split(path.sep).join('/') };
      config.repos = [...(config.repos || []), owner];
    }
    target = `repos の ${owner.path} の terms`;
  }
  const terms = owner.terms ?? [];
  if (!isStringArray(terms)) throw new Error(`${CONFIG_PATH} の ${target} は文字列の配列にする`);
  if (terms.includes(term)) return { added: false, target };

  owner.terms = [...terms, term];
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
  return { added: true, target };
}

module.exports = { CONFIG_PATH, loadSettings, addTerm };
