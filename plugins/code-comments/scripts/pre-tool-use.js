#!/usr/bin/env node
// PreToolUse(Bash|PowerShell) hook。git commit の前に、コミットに入る行のコメントを検査し、問題があれば一度止めて Claude に直させる。
// 編集のたびの検査は Edit・MultiEdit・Write でしか動かず、シェルのコマンドで書き換えた行と、ユーザーが書いた行を検査しないため、コミットの前にまとめて検査する。
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listChangedFiles, checkFiles } = require('./check-comments');

const SEPARATORS = ';|&()\n';
const CD_COMMANDS = ['cd', 'chdir', 'pushd', 'sl', 'set-location'];
// 値を次のトークンに取る git のグローバルオプション
const GIT_VALUE_OPTIONS = ['-c', '--exec-path', '--namespace', '--config-env', '--git-dir', '--work-tree'];
// コミットのない git リポジトリで、差分の基準にする空のツリー
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
// 差し戻しに載せる検出結果の行数の上限。多すぎると Claude のコンテキストを圧迫するため
const MAX_REPORTED_LINES = 50;
// 記録を保持する期間。セッションが終わっても記録のファイルは消えないため、これより古いものを削除する
const RECORD_TTL_MS = 24 * 60 * 60 * 1000;
const RECORD_DIR = path.join(os.tmpdir(), 'claude-code-comments', 'commit-checks');

/**
 * コマンド文字列を、コマンドごとのトークンに分割する
 *
 * ヒアドキュメントと PowerShell のヒア文字列はコミットメッセージなどの本文のため、先に削除する。
 *
 * @param {string} command
 * @returns {string[][]}
 */
function tokenize(command) {
  const source = command
    .replace(/<<-?\s*(['"]?)([\w-]+)\1[\s\S]*?\n\s*\2(?=\s|$)/g, '')
    .replace(/@'[\s\S]*?\n'@/g, "''")
    .replace(/@"[\s\S]*?\n"@/g, "''");

  const segments = [];
  let tokens = [];
  let token = null;
  let quote = null;
  const endToken = () => {
    if (token !== null) tokens.push(token);
    token = null;
  };
  const endSegment = () => {
    endToken();
    if (tokens.length > 0) segments.push(tokens);
    tokens = [];
  };

  for (const ch of source) {
    if (quote) {
      if (ch === quote) quote = null;
      else token += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      token = token ?? '';
    } else if (SEPARATORS.includes(ch)) {
      endSegment();
    } else if (/\s/.test(ch)) {
      endToken();
    } else {
      token = (token ?? '') + ch;
    }
  }
  endSegment();
  return segments;
}

/**
 * パスを、基準のディレクトリから絶対パスに解決する
 *
 * Git Bash の /c/dev 形式は Node と git.exe が解釈できないため、Windows では C:/dev 形式に変換する。
 *
 * @param {string} dir
 * @param {string} target
 * @returns {string}
 */
function resolveDir(dir, target) {
  let native = target.replace(/^~(?=$|[\\/])/, os.homedir());
  if (process.platform === 'win32') native = native.replace(/^\/([a-zA-Z])(?=$|\/)/, '$1:');
  return path.resolve(dir, native);
}

/**
 * コマンドの中の git commit を探す
 *
 * cd と git -C で移ったディレクトリを追う。それ以外の方法で移った先は追えないため、作業ディレクトリのままとして扱う。
 *
 * @param {string} command
 * @param {string} cwd
 * @returns {{dir: string, all: boolean, amend: boolean}[]} all は、追跡しているファイルの変更をすべてコミットに入れる指定（-a）があること
 */
function findCommits(command, cwd) {
  const commits = [];
  let dir = cwd;
  for (const tokens of tokenize(command)) {
    const name = tokens[0].toLowerCase().replace(/\.exe$/, '');
    if (CD_COMMANDS.includes(name)) {
      const target = tokens.slice(1).find((t) => !t.startsWith('-'));
      if (target !== undefined) dir = resolveDir(dir, target);
      continue;
    }
    if (path.basename(name) !== 'git') continue;

    let gitDir = dir;
    let i = 1;
    for (; i < tokens.length && tokens[i].startsWith('-'); i++) {
      if (tokens[i] === '-C' && tokens[i + 1] !== undefined) gitDir = resolveDir(gitDir, tokens[++i]);
      else if (GIT_VALUE_OPTIONS.includes(tokens[i])) i++;
    }
    if (tokens[i] !== 'commit') continue;
    const args = tokens.slice(i + 1);
    commits.push({
      dir: gitDir,
      all: args.some((a) => a === '--all' || /^-[a-zA-Z]*a/.test(a)),
      amend: args.includes('--amend'),
    });
  }
  return commits;
}

/**
 * 版が存在するかを判定する
 *
 * @param {string} rev
 * @param {string} cwd
 * @returns {boolean}
 */
function isCommit(rev, cwd) {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * git commit でコミットに入る行のコメントを検査する
 *
 * -a のときはコミットの時点でステージするため、ステージした内容ではなく作業ツリーを検査する。--amend のときは、直すコミットの変更も入るため、その親と比べる。
 *
 * @param {{dir: string, all: boolean, amend: boolean}} commit
 * @returns {{root: string, lines: string[], errors: string[]}|null} リポジトリの外のときは null
 */
function checkCommit({ dir, all, amend }) {
  let root;
  try {
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
  let from = amend ? 'HEAD^' : 'HEAD';
  if (!isCommit(from, root)) from = amend && isCommit('HEAD', root) ? 'HEAD' : EMPTY_TREE;
  const options = { from, staged: !all, all: false };
  const files = listChangedFiles(from, { staged: !all, includeUntracked: false }, root);
  const { lines, errors } = checkFiles(files, options, root);
  return { root, lines, errors };
}

/**
 * セッションの記録を読み込む
 *
 * 記録は、リポジトリごとに、最後に差し戻した検出結果のハッシュを持つ。
 *
 * @param {string} file
 * @returns {Record<string, string>}
 */
function readRecords(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * 期限を過ぎた記録のファイルを削除する
 */
function deleteOldRecords() {
  let names;
  try {
    names = fs.readdirSync(RECORD_DIR);
  } catch {
    return;
  }
  for (const name of names) {
    const file = path.join(RECORD_DIR, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > RECORD_TTL_MS) fs.rmSync(file, { force: true });
    } catch {
      // 別のセッションが同時に削除したときは、何もしない
    }
  }
}

/**
 * hook の入力から、差し戻す理由を組み立てる
 *
 * 誤検出や、直さないと判断した指摘でコミットが止まり続けないよう、前回と同じ検出結果のままもう一度実行されたら通す。
 * 通したあとも記録は消さない。ほかの hook がコミットを拒否したとき、次の実行で同じ指摘を繰り返さないため。
 *
 * @param {object} input
 * @returns {string|null} 通すときは null
 */
function buildReason(input) {
  const command = (input.tool_input && input.tool_input.command) || '';
  if (!/\bcommit\b/.test(command)) return null;
  const commits = findCommits(command, input.cwd || process.cwd());
  if (commits.length === 0) return null;

  deleteOldRecords();
  const recordFile = path.join(RECORD_DIR, `${String(input.session_id || 'unknown').replace(/[^\w-]/g, '_')}.json`);
  const records = readRecords(recordFile);
  const reported = [];
  for (const commit of commits) {
    const result = checkCommit(commit);
    if (!result) continue;
    result.errors.forEach((e) => process.stderr.write(`code-comments: ${e}\n`));
    if (result.lines.length === 0) {
      delete records[result.root];
      continue;
    }
    const digest = crypto.createHash('sha1').update(result.lines.join('\n')).digest('hex');
    if (records[result.root] === digest) continue;
    records[result.root] = digest;
    reported.push(...result.lines);
  }
  fs.mkdirSync(RECORD_DIR, { recursive: true });
  fs.writeFileSync(recordFile, JSON.stringify(records));
  if (reported.length === 0) return null;

  const shown = reported.slice(0, MAX_REPORTED_LINES);
  if (reported.length > shown.length) shown.push(`ほか ${reported.length - shown.length} 件`);
  return [
    'コミットに入る行のコメントを検出スクリプトが検査し、次の箇所を報告した。ユーザーが書いた行も対象にする。',
    '誤検出もあるため、各項目を確認し、問題があるものだけ直してステージし直す。',
    '直さないと判断したものだけになったら、同じ指摘のまま、もう一度 git commit を実行すれば通る。',
    ...shown,
  ].join('\n');
}

let input;
try {
  input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const reason = buildReason(input);
  if (reason) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  }
} catch (e) {
  // 検査の不具合でコミットを止めない。終了コード 1 は、利用者にだけ知らせるエラーになる
  process.stderr.write(`code-comments: コミットの前の検査に失敗した: ${e.stack || e.message}\n`);
  process.exitCode = 1;
}
