#!/usr/bin/env node

const fs = require('fs');
const { checkMarkdown } = require('../skills/style/scripts/check');
const { getChangedLinesFromGit, getChangedLinesFromPatch } = require('./lib/changed-lines');
const { getRepoRoot, loadExcludePaths, isGenerated, isExcluded } = require('./lib/exclusion');

const MARKDOWN_FILE = /\.(?:md|markdown)$/i;
// 違反ではなく用途の確認を求めるルール。編集のたびに差し戻すと作業の妨げになるため、スキルの検査でだけ報告する
const SKILL_ONLY_RULES = new Set(['h4', 'details']);

/**
 * 検査の対象のファイルかを判定する
 *
 * memory など、リポジトリの外の Markdown を対象にしないため、git の作業ツリーにあるものに限る。
 * ignore されていても対象にする。コミットしない作業用の文書も、同じ記法で書くため。
 * 設定の excludePaths に当たるものと、.gitattributes で生成物に指定したものは対象にしない。
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function isTarget(filePath) {
  if (!MARKDOWN_FILE.test(filePath) || !fs.existsSync(filePath)) return false;
  const root = getRepoRoot(filePath);
  if (root === null) return false;
  const { paths, error } = loadExcludePaths(root);
  if (error) process.stderr.write(`markdown: ${error}。excludePaths を使わずに検査する\n`);
  return !isExcluded(filePath, root, paths) && !isGenerated(filePath);
}

/**
 * 今回の編集で変わった行を探す
 *
 * git の差分は、前からあるコミットしていない変更も含むため、ツールの結果の差分を優先する。
 *
 * @param {object} input hook の入力
 * @param {string} source 編集後のファイルの内容
 * @returns {Set<number>|null} null なら、ファイル全体を検査する
 */
function findChangedLines(input, source) {
  const response = input.tool_response || {};
  if (input.tool_name === 'Write' && response.type === 'create') return null;
  if (Array.isArray(response.structuredPatch)) {
    const fromPatch = getChangedLinesFromPatch(source, response.structuredPatch);
    if (fromPatch) return fromPatch;
  }
  return getChangedLinesFromGit(input.tool_input.file_path);
}

/**
 * 編集されたファイルを検査する
 *
 * @param {object} input hook の入力
 * @returns {string|null} 問題がないか、検査の対象でないときは null
 */
function checkEditedFile(input) {
  const filePath = (input.tool_input || {}).file_path;
  if (!filePath || !isTarget(filePath)) return null;

  const source = fs.readFileSync(filePath, 'utf8');
  const changed = findChangedLines(input, source);
  const isChanged = (line) => changed === null || changed.has(line);
  const findings = checkMarkdown(source, { filePath }).filter(
    (f) => !SKILL_ONLY_RULES.has(f.rule) && (isChanged(f.line) || (f.related || []).some(isChanged)),
  );
  if (findings.length === 0) return null;

  return [
    'Markdown の検査スクリプトが次の箇所を報告した。誤検出もあるため、各項目を確認し、問題があるものだけ直す。記法の基準と理由は、markdown:style スキルの記法ルールにある。',
    ...findings.map((f) => `${filePath}:${f.line} [${f.rule}] ${f.message}`),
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
  process.stderr.write(`markdown: ${target} の検査に失敗した: ${e.stack || e.message}\n`);
  process.exitCode = 1;
}
