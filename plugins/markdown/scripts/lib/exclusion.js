// 編集のたびの検査から外すファイルの判定。設定の excludePaths と、.gitattributes の linguist-generated を使う。
const { execFileSync } = require('child_process');
const path = require('path');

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

module.exports = { getRepoRoot, isGenerated, isExcluded };
