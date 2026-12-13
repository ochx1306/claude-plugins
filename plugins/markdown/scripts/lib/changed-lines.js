const { execFileSync } = require('child_process');
const path = require('path');

const MAX_BUFFER = 1024 * 1024 * 1024;

/**
 * git の差分から変更された行番号を返す
 *
 * 行を削除しただけの箇所は、前後の行を変更された行に含める。リストの「。」の混在のように、削除で生じる問題を検出するため。
 *
 * @param {string} filePath
 * @returns {Set<number>|null} git 管理外・未追跡・コミットがないときは、ファイル全体が新規なので null
 */
function getChangedLinesFromGit(filePath) {
  const run = (args) =>
    execFileSync('git', args, { cwd: path.dirname(filePath), encoding: 'utf8', maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'ignore'] });
  let diff;
  try {
    run(['ls-files', '--error-unmatch', path.basename(filePath)]);
    // 利用者の git の設定で差分の形が変わらないよう、色と外部の差分ツールを止める
    diff = run(['diff', '--no-color', '--no-ext-diff', '-U0', 'HEAD', '--', path.basename(filePath)]);
  } catch {
    return null;
  }

  const changed = new Set();
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) changed.add(start + i);
    // 行数が 0 のときの start は、削除された箇所の直前の行を指す
    if (count === 0) changed.add(start).add(start + 1);
  }
  return changed;
}

/**
 * Edit と Write の結果の structuredPatch から変更された行番号を返す
 *
 * 行を削除しただけの箇所は、git の差分と同じく前後の行を含める。
 *
 * @param {string} source 編集後のファイルの内容
 * @param {{newStart: number, lines: string[]}[]} hunks
 * @returns {Set<number>|undefined} 追加した行がファイルの中身と合わないときは undefined。編集の後にフォーマッターなどが書き換えたため
 */
function getChangedLinesFromPatch(source, hunks) {
  const fileLines = source.replace(/\r\n/g, '\n').split('\n');
  const changed = new Set();
  for (const hunk of hunks) {
    let line = hunk.newStart;
    let deleted = false;
    let inserted = false;
    const closeRun = () => {
      if (deleted && !inserted) changed.add(line - 1).add(line);
      deleted = false;
      inserted = false;
    };
    for (const text of hunk.lines) {
      const mark = text[0];
      if (mark === '+') {
        if (fileLines[line - 1] !== text.slice(1).replace(/\r$/, '')) return undefined;
        changed.add(line);
        inserted = true;
        line++;
      } else if (mark === '-') {
        deleted = true;
      } else if (mark === ' ') {
        closeRun();
        line++;
      }
    }
    closeRun();
  }
  return changed;
}

module.exports = { getChangedLinesFromGit, getChangedLinesFromPatch };
