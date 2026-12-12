// 編集のたびの検査から外すファイルの判定。設定の excludePaths と、.gitattributes の linguist-generated を使う。
const { execFileSync } = require('child_process');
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
 * ファイルのあるリポジトリのルートを返す
 *
 * @param {string} filePath
 * @returns {string|null} git の作業ツリーの外なら null
 */
function getRepoRoot(filePath) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: path.dirname(filePath), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/**
 * リポジトリに適用する excludePaths を読み込む
 *
 * repos の path に一致するルールのうち最も長いものの値を、最上位の値より優先する。
 *
 * @param {string} repoRoot
 * @returns {{paths: string[], error: string|null}} 設定がなければ空の配列
 */
function loadExcludePaths(repoRoot) {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    return { paths: [], error: e.code === 'ENOENT' ? null : `${CONFIG_PATH} を JSON として読めない` };
  }
  const { repos = [] } = config;
  if (!Array.isArray(repos) || repos.some((r) => typeof r.path !== 'string')) {
    return { paths: [], error: `${CONFIG_PATH} の repos は path を持つオブジェクトの配列にする` };
  }
  const root = normalizePath(repoRoot);
  const rule = repos
    .filter((r) => {
      const rulePath = normalizePath(r.path);
      return root === rulePath || root.startsWith(rulePath.endsWith(path.sep) ? rulePath : rulePath + path.sep);
    })
    .sort((a, b) => b.path.length - a.path.length)[0] || {};
  const paths = rule.excludePaths ?? config.excludePaths ?? [];
  if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string')) {
    return { paths: [], error: `${CONFIG_PATH} の excludePaths は文字列の配列にする` };
  }
  return { paths, error: null };
}

/**
 * ファイルが .gitattributes で生成物に指定されているかを判定する
 *
 * @param {string} filePath
 * @returns {boolean} 判定できなければ false
 */
function isGenerated(filePath) {
  try {
    const output = execFileSync('git', ['check-attr', '-z', 'linguist-generated', '--', path.basename(filePath)], {
      cwd: path.dirname(filePath),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const value = output.split('\0')[2];
    return value === 'set' || value === 'true';
  } catch {
    return false;
  }
}

/**
 * ファイルが excludePaths に当たるかを判定する
 *
 * @param {string} filePath
 * @param {string} repoRoot
 * @param {string[]} paths リポジトリのルートからの前方一致
 * @returns {boolean}
 */
function isExcluded(filePath, repoRoot, paths) {
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const relative = fold(path.relative(repoRoot, path.resolve(filePath)).split(path.sep).join('/'));
  return paths.some((p) => relative.startsWith(fold(p.replace(/^\.\//, ''))));
}

module.exports = { CONFIG_PATH, getRepoRoot, loadExcludePaths, isGenerated, isExcluded };
