// ~/.claude/ochx1306/git/config.json の読み込み。保護ブランチなどの運用のルールを、各リポジトリにコミットせずにリポジトリごとに切り替えるため、ホームに置く。
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_PATH = path.join(os.homedir(), '.claude', 'ochx1306', 'git', 'config.json');
// 保護ブランチで確認する git のサブコマンド。どれもコミットを作るか、ブランチを進める
const CONFIRMED_SUBCOMMANDS = ['commit', 'merge', 'cherry-pick', 'rebase', 'revert', 'pull', 'am'];
// 確認する破棄操作の名前。リモートの履歴か、ローカルで戻せないものを失う
const DESTRUCTIVE_OPERATIONS = ['force-push', 'push-delete', 'reset-hard', 'clean', 'discard', 'stash-drop', 'reflog-expire'];
const DEFAULT_COMMIT = {
  enforce: true,
  auto: false,
  format: 'none',
  pattern: null,
  branchPrefix: null,
  ignoredPaths: [],
  titleMaxLength: 50,
  maxFiles: 50,
};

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
 * リポジトリがルールの path の中にあるかを判定する
 *
 * @param {string} repoRoot
 * @param {string} rulePath
 * @returns {boolean}
 */
function isInside(repoRoot, rulePath) {
  const root = normalizePath(repoRoot);
  const rule = normalizePath(rulePath);
  return root === rule || root.startsWith(rule.endsWith(path.sep) ? rule : rule + path.sep);
}

/**
 * repos のうち、リポジトリに適用するルールを探す
 *
 * path に一致するルールのうち、最も長いものを選ぶ。
 *
 * @param {{path: string}[]} repos
 * @param {string} repoRoot
 * @returns {object|null} 一致するルールがなければ null
 */
function findRepoRule(repos, repoRoot) {
  return repos.filter((r) => isInside(repoRoot, r.path)).sort((a, b) => b.path.length - a.path.length)[0] || null;
}

/**
 * リポジトリに適用する設定を読み込む
 *
 * repos の path に一致するルールのうち最も長いものを、最上位の設定に重ねる。
 *
 * @param {string|null} repoRoot リポジトリがわからなければ null（最上位の設定だけを使う）
 * @returns {{protectedBranches: string[], skipConfirmation: string[], baseBranch: string|null, commit: object, error: string|null}}
 */
function loadConfig(repoRoot) {
  const defaults = { protectedBranches: [], skipConfirmation: [], baseBranch: null, commit: { ...DEFAULT_COMMIT }, error: null };
  let raw;
  try {
    raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  } catch {
    return defaults;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...defaults, error: `${CONFIG_PATH} を JSON として読めない` };
  }
  const { repos = [] } = parsed;
  if (!Array.isArray(repos) || repos.some((r) => typeof r.path !== 'string')) {
    return { ...defaults, error: `${CONFIG_PATH} の repos は path を持つオブジェクトの配列にする` };
  }

  const rule = repoRoot === null
    ? {}
    : findRepoRule(repos, repoRoot) || {};
  const protectedBranches = rule.protectedBranches ?? parsed.protectedBranches ?? [];
  if (!Array.isArray(protectedBranches)) {
    return { ...defaults, error: `${CONFIG_PATH} の protectedBranches は配列にする` };
  }
  const skipConfirmation = rule.skipConfirmation ?? parsed.skipConfirmation ?? [];
  const skippable = [...CONFIRMED_SUBCOMMANDS, ...DESTRUCTIVE_OPERATIONS];
  if (!Array.isArray(skipConfirmation) || skipConfirmation.some((s) => s !== '*' && !skippable.includes(s))) {
    return { ...defaults, error: `${CONFIG_PATH} の skipConfirmation は ${skippable.join('、')} か * の配列にする` };
  }
  const baseBranch = rule.baseBranch ?? parsed.baseBranch ?? null;
  if (baseBranch !== null && (typeof baseBranch !== 'string' || baseBranch === '')) {
    return { ...defaults, error: `${CONFIG_PATH} の baseBranch はブランチ名の文字列にする` };
  }
  const commit = { ...DEFAULT_COMMIT, ...parsed.commit, ...rule.commit };
  // 自動モードは確認を省くため、true と書いたときだけ有効にする
  if (typeof commit.auto !== 'boolean') {
    return { ...defaults, error: `${CONFIG_PATH} の commit.auto は true か false にする` };
  }
  return { protectedBranches, skipConfirmation, baseBranch, commit, error: null };
}

/**
 * 確認を設定で省く、保護ブランチでのサブコマンドか破棄操作かを判定する
 *
 * @param {{skipConfirmation: string[]}} config
 * @param {string} name サブコマンドか破棄操作の名前
 * @returns {boolean}
 */
function skipsConfirmation(config, name) {
  return config.skipConfirmation.includes('*') || config.skipConfirmation.includes(name);
}

module.exports = { CONFIG_PATH, CONFIRMED_SUBCOMMANDS, DEFAULT_COMMIT, normalizePath, findRepoRule, loadConfig, skipsConfirmation };
