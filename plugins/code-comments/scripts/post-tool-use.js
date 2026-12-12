#!/usr/bin/env node
// PostToolUse(Edit|MultiEdit|Write) hook。今回の編集で入った行のコメントを検査し、問題があれば Claude に差し戻す。
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { isSource } = require('./lib/scan');
const { checkSource } = require('./lib/checks');
const { loadSettings } = require('./lib/settings');
const { getChangedLinesFromGit, getChangedLinesFromPatch, getAddedLinesFromEdits } = require('./lib/added-lines');
const { formatFindings } = require('./check-comments');
const { isGenerated } = require('./lib/generated');

/**
 * 検査の対象のファイルかを判定する
 *
 * 一時ファイルなどの使い捨てのスクリプトを対象にしないため、git の作業ツリーにあり ignore されていないものに限る。
 * .gitattributes で生成物に指定したファイルも対象にしない。
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function isTarget(filePath) {
  if (!isSource(filePath) || !fs.existsSync(filePath)) return false;
  const run = (args) => execFileSync('git', args, { cwd: path.dirname(filePath), stdio: 'ignore' });
  try {
    run(['rev-parse', '--is-inside-work-tree']);
  } catch {
    return false;
  }
  try {
    // ignore されていれば終了コード 0、されていなければ 1 で終わる
    run(['check-ignore', '-q', path.basename(filePath)]);
    return false;
  } catch {
    return !isGenerated(filePath);
  }
}

/**
 * 今回の編集で変わった行を探す
 *
 * git の差分は、前からあるステージしていない変更も含むため、ツールの結果の差分を優先する。
 *
 * @param {object} input hook の入力
 * @param {string} source 編集後のファイルの内容
 * @returns {{added: Set<number>|null, nearDeletion: Set<number>}} added が null なら、ファイル全体を検査する
 */
function findChangedLines(input, source) {
  const toolInput = input.tool_input || {};
  const response = input.tool_response || {};
  if (input.tool_name === 'Write' && response.type === 'create') return { added: null, nearDeletion: new Set() };
  if (Array.isArray(response.structuredPatch)) {
    const fromPatch = getChangedLinesFromPatch(source, response.structuredPatch);
    if (fromPatch) return fromPatch;
  }

  // ツールの結果に差分がないときと、編集の後にフォーマッターなどが書き換えたときは、git の差分と new_string で代わりにする
  const changed = getChangedLinesFromGit(toolInput.file_path);
  const gitAdded = changed && changed.added;
  let edits;
  if (input.tool_name === 'Edit') {
    edits = [{ newString: toolInput.new_string || '', replaceAll: toolInput.replace_all === true }];
  } else if (input.tool_name === 'MultiEdit') {
    edits = (toolInput.edits || []).map((e) => ({ newString: e.new_string || '', replaceAll: e.replace_all === true }));
  }
  let added = edits && getAddedLinesFromEdits(source, edits, gitAdded);
  if (added === undefined) added = gitAdded;
  // new_string からは削除された箇所がわからないため、関数を消して docblock が残った場合は git の差分で検出する
  return { added, nearDeletion: changed ? changed.nearDeletion : new Set() };
}

/**
 * 編集されたファイルを検査する
 *
 * @param {object} input hook の入力
 * @returns {string|null} 問題がないか、検査の対象でないときは null
 */
function checkEditedFile(input) {
  const toolInput = input.tool_input || {};
  const filePath = toolInput.file_path;
  if (!filePath || !isTarget(filePath)) return null;

  const source = fs.readFileSync(filePath, 'utf8');
  const { added, nearDeletion } = findChangedLines(input, source);
  const findings = checkSource(source, added, nearDeletion, loadSettings(filePath));
  if (findings.length === 0) return null;

  return [
    'コメントの検出スクリプトが次の箇所を報告した。誤検出もあるため、各項目を確認し、問題があるものだけ直す。',
    ...formatFindings(filePath, findings),
  ].join('\n');
}

let input;
try {
  input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const reason = checkEditedFile(input);
  if (reason) process.stdout.write(JSON.stringify({ decision: 'block', reason }));
} catch (e) {
  // 検査の不具合で作業を止めない。終了コード 1 は、利用者にだけ知らせるエラーになる
  const target = (input && input.tool_input && input.tool_input.file_path) || '(不明なファイル)';
  process.stderr.write(`code-comments: ${target} の検査に失敗した: ${e.stack || e.message}\n`);
  process.exitCode = 1;
}
