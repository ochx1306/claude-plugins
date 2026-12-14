#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { checkMarkdown } = require('../skills/style/scripts/check');
const { getChangedLinesFromGit, getChangedLinesFromPatch } = require('./lib/changed-lines');
const { loadSettings } = require('./lib/config');
const { getRepoRoot, isGenerated, isExcluded } = require('./lib/exclusion');

const MARKDOWN_FILE = /\.(?:md|markdown)$/i;
// 違反ではなく用途の確認を求めるルール。編集のたびに差し戻すと作業の妨げになるため、スキルの検査でだけ報告する
const SKILL_ONLY_RULES = new Set(['h4', 'details']);
// Bash に貼ったときに \ がエスケープとして読まれないよう、/ で区切る
const CHECK_SCRIPT = path.resolve(__dirname, '../skills/style/scripts/check.js').split(path.sep).join('/');

/**
 * 検査の対象のファイルなら、適用する設定を読み込む
 *
 * memory など、リポジトリの外の Markdown を対象にしないため、git の作業ツリーにあるものに限る。
 * ignore されていても対象にする。コミットしない作業用の文書も、同じ記法で書くため。
 * 設定の excludePaths に当たるものと、.gitattributes で生成物に指定したものは対象にしない。
 *
 * @param {string} filePath
 * @returns {{terms: string[]}|null} 対象でなければ null
 */
function loadTargetSettings(filePath) {
  if (!MARKDOWN_FILE.test(filePath) || !fs.existsSync(filePath)) return null;
  const root = getRepoRoot(filePath);
  if (root === null) return null;
  const { excludePaths, terms, errors } = loadSettings(root);
  errors.forEach((e) => process.stderr.write(`markdown: ${e}。この項目を使わずに検査する\n`));
  if (isExcluded(filePath, root, excludePaths) || isGenerated(filePath)) return null;
  return { terms };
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
  const settings = filePath ? loadTargetSettings(filePath) : null;
  if (settings === null) return null;

  const source = fs.readFileSync(filePath, 'utf8');
  const changed = findChangedLines(input, source);
  const isChanged = (line) => changed === null || changed.has(line);
  const findings = checkMarkdown(source, { filePath, terms: settings.terms }).filter(
    (f) => !SKILL_ONLY_RULES.has(f.rule) && (isChanged(f.line) || (f.related || []).some(isChanged)),
  );
  if (findings.length === 0) return null;

  const lines = [
    'Markdown の検査スクリプトが次の箇所を報告した。誤検出もあるため、各項目を確認し、問題があるものだけ直す。記法の基準と理由は、markdown:style スキルの記法ルールにある。',
    ...findings.map((f) => `${filePath}:${f.line} [${f.rule}] ${f.message}`),
  ];
  // サービス名などの正式な表記に、スペースを入れて崩さないため
  if (findings.some((f) => f.rule === 'space')) {
    lines.push(`space の指摘が、スペースを入れない正式な表記の固有名詞（サービス名など）なら、直さずにユーザーに登録するかを確かめる。登録は node "${CHECK_SCRIPT}" terms add <語>（今のリポジトリだけなら --repo）で行う。`);
  }
  return lines.join('\n');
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
