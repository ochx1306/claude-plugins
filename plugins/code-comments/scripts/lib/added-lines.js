const { execFileSync } = require('child_process');
const path = require('path');

const MAX_BUFFER = 1024 * 1024 * 1024;

/**
 * git の差分から変更された行番号を返す
 *
 * @param {string} filePath
 * @param {string} [from] 比べる元の版
 * @param {{staged?: boolean}} [options] staged が真なら、作業ツリーではなくステージした内容と比べる
 * @returns {{added: Set<number>, nearDeletion: Set<number>}|null} nearDeletion は、行を削除しただけの箇所の前後の行。git 管理外・未追跡・コミットがないときは、ファイル全体が新規なので null
 */
function getChangedLinesFromGit(filePath, from = 'HEAD', { staged = false } = {}) {
  const run = (args) =>
    execFileSync('git', args, { cwd: path.dirname(filePath), encoding: 'utf8', maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'ignore'] });
  let diff;
  try {
    run(['ls-files', '--error-unmatch', path.basename(filePath)]);
    // 利用者の git の設定で差分の形が変わらないよう、色と外部の差分ツールを止める
    diff = run(['diff', '--no-color', '--no-ext-diff', '-U0', ...(staged ? ['--cached'] : []), from, '--', path.basename(filePath)]);
  } catch {
    return null;
  }

  const added = new Set();
  const nearDeletion = new Set();
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) added.add(start + i);
    // 行数が 0 のときの start は、削除された箇所の直前の行を指す
    if (count === 0) nearDeletion.add(start).add(start + 1);
  }
  return { added, nearDeletion };
}

/**
 * Edit と Write の結果の structuredPatch から変更された行番号を返す
 *
 * @param {string} source 編集後のファイルの内容
 * @param {{newStart: number, lines: string[]}[]} hunks
 * @returns {{added: Set<number>, nearDeletion: Set<number>}|undefined} 追加した行がファイルの中身と合わないときは undefined。編集の後にフォーマッターなどが書き換えたため
 */
function getChangedLinesFromPatch(source, hunks) {
  const fileLines = source.replace(/\r\n/g, '\n').split('\n');
  const added = new Set();
  const nearDeletion = new Set();
  for (const hunk of hunks) {
    let line = hunk.newStart;
    let deleted = false;
    let inserted = false;
    const closeRun = () => {
      // 削除だけの箇所は、git の差分と同じく前後の行を対象にする
      if (deleted && !inserted) nearDeletion.add(line - 1).add(line);
      deleted = false;
      inserted = false;
    };
    for (const text of hunk.lines) {
      const mark = text[0];
      if (mark === '+') {
        if (fileLines[line - 1] !== text.slice(1).replace(/\r$/, '')) return undefined;
        added.add(line);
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
  return { added, nearDeletion };
}

/**
 * Edit の new_string が入った行番号を返す
 *
 * @param {string} source 編集後のファイルの内容
 * @param {{newString: string, replaceAll: boolean}[]} edits
 * @param {Set<number>|null} [gitAdded] git の差分で追加した行。replace_all でない編集の出現位置を、この行に重なるものに絞る
 * @returns {Set<number>|undefined} new_string がファイル内に見つからないときは undefined
 */
function getAddedLinesFromEdits(source, edits, gitAdded = null) {
  const text = source.replace(/\r\n/g, '\n');
  const added = new Set();
  for (const { newString, replaceAll } of edits) {
    const s = newString.replace(/\r\n/g, '\n');
    if (s === '') continue;
    // 末尾の改行の後ろは次の行の先頭で、new_string の行ではない
    const count = s.replace(/\n$/, '').split('\n').length;
    const occurrences = [];
    for (let idx = text.indexOf(s); idx !== -1; idx = text.indexOf(s, idx + s.length)) {
      const start = text.slice(0, idx).split('\n').length;
      occurrences.push(Array.from({ length: count }, (_, i) => start + i));
    }
    if (occurrences.length === 0) return undefined;
    // replace_all でない編集は 1 か所にしか入らないため、短い new_string が偶然一致した無関係な行を除く
    let targets = occurrences;
    if (!replaceAll && occurrences.length > 1 && gitAdded) {
      const overlapping = occurrences.filter((lines) => lines.some((l) => gitAdded.has(l)));
      if (overlapping.length > 0) targets = overlapping;
    }
    for (const lines of targets) lines.forEach((l) => added.add(l));
  }
  return added;
}

module.exports = { getChangedLinesFromGit, getChangedLinesFromPatch, getAddedLinesFromEdits };
