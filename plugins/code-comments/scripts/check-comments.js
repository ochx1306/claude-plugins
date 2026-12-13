#!/usr/bin/env node
// 使い方: node check-comments.js [--from REV] [--staged] [--include-untracked] [--all] [パス...]
// パスはファイルかディレクトリ。省略すると、--from の版（既定: HEAD）から変わったファイルを対象にする。
// --staged は、作業ツリーではなくステージした内容を検査する。コミットに入らない行を検査しないため。
// 未追跡のファイルは、パスに直接指定したものを除き、--include-untracked を付けたときだけ対象にする。
// 既定では変更された行に関係する問題だけを報告する。--all でファイル全体を検査する。
// 終了コード: 0 = 問題なし / 1 = 問題あり / 2 = 失敗
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { SOURCE_PATHSPECS, isSource } = require('./lib/scan');
const { checkSource } = require('./lib/checks');
const { loadSettings, isExcluded } = require('./lib/settings');
const { getChangedLinesFromGit } = require('./lib/added-lines');
const { isGenerated } = require('./lib/generated');

const MAX_BUFFER = 1024 * 1024 * 1024;

/**
 * 検出結果を 1 件 1 行の文字列に整形する
 *
 * @param {string} filePath
 * @param {{line: number, rule: string, message: string}[]} findings
 * @returns {string[]}
 */
function formatFindings(filePath, findings) {
  return findings.map((f) => `${filePath}:${f.line} [${f.rule}] ${f.message}`);
}

/**
 * git を実行し、NUL 区切りで出力されたパスを一覧にする
 *
 * @param {string[]} args
 * @param {string} cwd
 * @returns {string[]}
 */
function listGitPaths(args, cwd) {
  const output = execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'] });
  return output.split('\0').filter(Boolean);
}

/**
 * 版から変わったファイルの絶対パスを一覧にする
 *
 * @param {string} from
 * @param {{staged: boolean, includeUntracked: boolean}} options staged のときは、未追跡のファイルを対象にしない
 * @param {string} [cwd] リポジトリの中のディレクトリ
 * @returns {string[]}
 */
function listChangedFiles(from, { staged, includeUntracked }, cwd = process.cwd()) {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const changed = listGitPaths(['diff', '--no-ext-diff', '--name-only', '--diff-filter=d', '-z', ...(staged ? ['--cached'] : []), from, '--', ...SOURCE_PATHSPECS], root);
  const untracked = includeUntracked && !staged ? listGitPaths(['ls-files', '--others', '--exclude-standard', '-z', '--', ...SOURCE_PATHSPECS], root) : [];
  return [...changed, ...untracked].map((name) => path.join(root, name));
}

/**
 * 指定されたパスを、検査するファイルの絶対パスに展開する
 *
 * ディレクトリは git の管理下のファイルに展開する。未追跡のファイルは includeUntracked のときだけ加える。
 *
 * @param {string[]} paths
 * @param {{staged: boolean, includeUntracked: boolean}} options staged のときは、ステージした内容にあるファイルに展開する
 * @returns {string[]}
 * @throws {Error} パスが見つからないとき
 */
function expandPaths(paths, { staged, includeUntracked }) {
  const files = [];
  for (const p of paths) {
    const resolved = path.resolve(p);
    if (!fs.existsSync(resolved)) throw new Error(`見つからない: ${p}`);
    if (fs.statSync(resolved).isDirectory()) {
      const others = includeUntracked && !staged ? ['--others', '--exclude-standard'] : [];
      const names = listGitPaths(['ls-files', '--cached', ...others, '-z', '--', ...SOURCE_PATHSPECS], resolved);
      // ステージした内容は git から読むため、作業ツリーで消したファイルも検査できる
      files.push(...names.map((name) => path.join(resolved, name)).filter((f) => staged || fs.existsSync(f)));
    } else if (isSource(resolved)) {
      files.push(resolved);
    }
  }
  return files;
}

/**
 * ステージした内容にあるファイルの中身を読み込む
 *
 * @param {string} file 絶対パス
 * @returns {string}
 * @throws {Error} ステージした内容にファイルがないとき
 */
function readStaged(file) {
  try {
    return execFileSync('git', ['show', `:./${path.basename(file)}`], { cwd: path.dirname(file), encoding: 'utf8', maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    throw Object.assign(new Error('ステージした内容にない'), { notStaged: true });
  }
}

/**
 * ファイルのコメントを検査する
 *
 * 1 つのファイルの失敗で全体を止めず、どのファイルで失敗したかを示して残りを検査する。
 * 設定の excludePaths に当たるファイルと、.gitattributes で生成物に指定したファイルは検査しない。
 *
 * @param {string[]} files 絶対パス
 * @param {{from: string, staged: boolean, all: boolean}} options all のときは、変わった行に限らずファイル全体を検査する
 * @param {string} [cwd] 表示するパスの基準のディレクトリ
 * @returns {{lines: string[], errors: string[], count: number}} lines は検出結果を 1 件 1 行に整形したもの、count は問題の件数
 */
function checkFiles(files, { from, staged, all }, cwd = process.cwd()) {
  const lines = [];
  const errors = [];
  let count = 0;
  for (const file of files.filter((f) => !isGenerated(f) && !isExcluded(f))) {
    const label = path.relative(cwd, file).split(path.sep).join('/');
    try {
      const changed = all ? null : getChangedLinesFromGit(file, from, { staged });
      const source = staged ? readStaged(file) : fs.readFileSync(file, 'utf8');
      const findings = checkSource(source, changed && changed.added, changed ? changed.nearDeletion : undefined, loadSettings(file));
      lines.push(...formatFindings(label, findings));
      count += findings.length;
    } catch (e) {
      errors.push(`${label}: 検査に失敗した: ${e.notStaged ? e.message : e.stack || e.message}`);
    }
  }
  return { lines, errors, count };
}

if (require.main === module) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        all: { type: 'boolean', default: false },
        from: { type: 'string', default: 'HEAD' },
        staged: { type: 'boolean', default: false },
        'include-untracked': { type: 'boolean', default: false },
      },
    });
    if (positionals.length === 0 || !values.all) {
      try {
        execFileSync('git', ['rev-parse', '--verify', '--quiet', `${values.from}^{commit}`], { stdio: 'ignore' });
      } catch {
        // リポジトリの外のファイルは差分がなく、全体を検査するため、パスの指定があれば続ける
        if (positionals.length === 0 || values.from !== 'HEAD') throw new Error(`版が見つからない: ${values.from}`);
      }
    }
    const options = { staged: values.staged, includeUntracked: values['include-untracked'] };
    const files = positionals.length === 0 ? listChangedFiles(values.from, options) : expandPaths(positionals, options);
    const { lines, errors, count } = checkFiles(files, values);
    lines.forEach((l) => console.log(l));
    errors.forEach((l) => console.error(l));
    const failed = errors.length;
    console.log(`${files.length} ファイル: 問題 ${count} 件${failed > 0 ? `、検査の失敗 ${failed} 件` : ''}`);
    process.exitCode = failed > 0 ? 2 : count > 0 ? 1 : 0;
  } catch (e) {
    console.error(e.stderr && e.stderr.length > 0 ? e.stderr.toString().trim() : e.message);
    process.exitCode = 2;
  }
}

module.exports = { formatFindings, listChangedFiles, checkFiles };
