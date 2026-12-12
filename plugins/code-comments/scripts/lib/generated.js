// 生成物の判定。.gitattributes の linguist-generated を使う。GitHub も同じ属性で差分を折りたたむため、生成物の指定を 1 か所で済ませられる。
const { execFileSync } = require('child_process');
const path = require('path');

/**
 * ファイルが .gitattributes で生成物に指定されているかを判定する
 *
 * @param {string} file 絶対パス
 * @returns {boolean} git のリポジトリの外か、判定できなければ false
 */
function isGenerated(file) {
  try {
    const output = execFileSync('git', ['check-attr', '-z', 'linguist-generated', '--', path.basename(file)], {
      cwd: path.dirname(file),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const value = output.split('\0')[2];
    return value === 'set' || value === 'true';
  } catch {
    return false;
  }
}

module.exports = { isGenerated };
