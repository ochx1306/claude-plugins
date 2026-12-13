#!/usr/bin/env node
// 使い方:
//   node changed-files.js [対象] [--base <ブランチ>] [--json]
//     対象で変わったファイルを、変更・追加と削除に分けて出力する。対象は省略（今のブランチ）、ブランチ、コミット、A..B、A...B のどれか
const { loadConfig } = require('../../../scripts/lib/config');
const { runGit, getRepoRoot, getCurrentBranch, isRef } = require('../../../scripts/lib/git');

// git の空のツリーのハッシュ。親のないコミットの比較先に使う
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * コマンドの引数を解析する
 *
 * @param {string[]} argv
 * @returns {{target: string|null, base: string|null, json: boolean}}
 */
function parseArgs(argv) {
  const parsed = { target: null, base: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') {
      parsed.base = argv[++i] ?? null;
      if (parsed.base === null) throw new Error('--base にブランチを指定する');
    } else if (argv[i] === '--json') {
      parsed.json = true;
    } else if (parsed.target === null) {
      parsed.target = argv[i];
    } else {
      throw new Error(`対象は 1 つだけ指定する: ${argv[i]}`);
    }
  }
  return parsed;
}

/**
 * 名前がブランチかを判定する
 *
 * HEAD は origin/HEAD に一致するが、今のコミットを指す名前として扱うため、ブランチにしない。
 *
 * @param {string} dir
 * @param {string} name
 * @returns {boolean}
 */
function isBranch(dir, name) {
  if (name === 'HEAD') return false;
  return ['refs/heads/', 'refs/remotes/origin/', 'refs/remotes/']
    .some((prefix) => runGit(['show-ref', '--verify', '--quiet', `${prefix}${name}`], dir).status === 0);
}

/**
 * ブランチを、比較に使う ref に解決する
 *
 * origin のブランチがあればそちらを使う。手元のブランチが古くても、リモートの最新と比べるため。
 *
 * @param {string} dir
 * @param {string} name
 * @returns {string}
 */
function resolveBase(dir, name) {
  if (isRef(dir, `origin/${name}`)) return `origin/${name}`;
  if (isRef(dir, name)) return name;
  throw new Error(`分岐元のブランチ ${name} が見つからない`);
}

/**
 * 分岐元のブランチを、引数・設定・origin/HEAD の順に解決する
 *
 * @param {string} dir
 * @param {string|null} base 引数で指定したブランチ
 * @returns {string}
 */
function resolveBaseBranch(dir, base) {
  if (base !== null) return resolveBase(dir, base);
  const config = loadConfig(dir);
  if (config.error) throw new Error(config.error);
  if (config.baseBranch !== null) return resolveBase(dir, config.baseBranch);
  const originHead = runGit(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'], dir).stdout.trim();
  if (originHead !== '') return originHead;
  throw new Error('分岐元を決められない。--base で指定するか、設定の baseBranch に書く');
}

/**
 * 対象を、git diff に渡す引数と表示用の説明に解決する
 *
 * @param {string} dir
 * @param {string|null} target
 * @param {string|null} base
 * @returns {{diffArgs: string[], label: string}}
 */
function resolveRange(dir, target, base) {
  if (target !== null && target.includes('..')) {
    return { diffArgs: [target], label: target };
  }

  if (target !== null && !isBranch(dir, target) && isRef(dir, target)) {
    const short = runGit(['rev-parse', '--short', target], dir).stdout.trim();
    const parent = isRef(dir, `${target}^`) ? `${target}^` : EMPTY_TREE;
    return { diffArgs: [parent, target], label: `コミット ${short}` };
  }

  let tip = target;
  if (tip === null) tip = getCurrentBranch(dir).branch ?? 'HEAD';
  if (!isRef(dir, tip)) {
    if (!isRef(dir, `origin/${tip}`)) throw new Error(`${tip} が見つからない`);
    tip = `origin/${tip}`;
  }
  const baseRef = resolveBaseBranch(dir, base);
  const mergeBase = runGit(['merge-base', baseRef, tip], dir);
  if (mergeBase.status !== 0) throw new Error(`${baseRef} と ${tip} の分岐点が見つからない`);
  const from = mergeBase.stdout.trim();
  if (from === runGit(['rev-parse', tip], dir).stdout.trim()) {
    throw new Error(`${tip} は ${baseRef} に取り込み済みで、差分がない。コミットか範囲（A..B）で指定する`);
  }
  return { diffArgs: [from, tip], label: `${tip}（${baseRef} との分岐点 ${from.slice(0, 10)} から）` };
}

/**
 * 差分のファイルを、変更・追加と削除に分類する
 *
 * 名前の変更は、元の名前の削除と新しい名前の追加として扱う。
 *
 * @param {string} dir
 * @param {string[]} diffArgs
 * @returns {{changed: string[], deleted: string[]}}
 */
function classifyChanges(dir, diffArgs) {
  const result = runGit(['diff', '--name-status', '--no-renames', '-z', ...diffArgs, '--'], dir);
  if (result.status !== 0) throw new Error(`git diff ${diffArgs.join(' ')} に失敗した。対象を確かめる`);
  const fields = result.stdout.split('\0').filter(Boolean);
  const changes = { changed: [], deleted: [] };
  for (let i = 0; i + 1 < fields.length; i += 2) {
    (fields[i] === 'D' ? changes.deleted : changes.changed).push(fields[i + 1]);
  }
  return changes;
}

/**
 * 分類したファイルを Markdown に整形する
 *
 * @param {{changed: string[], deleted: string[]}} changes
 * @returns {string}
 */
function formatMarkdown(changes) {
  const section = (title, paths) => `## ${title}\n\n${paths.length ? paths.join('\n') : '（なし）'}\n`;
  return `${section('変更・追加したファイル', changes.changed)}\n${section('削除したファイル', changes.deleted)}`;
}

try {
  const args = parseArgs(process.argv.slice(2));
  const repoRoot = getRepoRoot(process.cwd());
  if (repoRoot === null) throw new Error('git のリポジトリの中で実行する');
  const { diffArgs, label } = resolveRange(repoRoot, args.target, args.base);
  const changes = classifyChanges(repoRoot, diffArgs);
  console.error(`対象: ${label} / 変更・追加 ${changes.changed.length} 件・削除 ${changes.deleted.length} 件`);
  const output = args.json
    ? `${JSON.stringify({ range: { label, diffArgs }, ...changes }, null, 2)}\n`
    : formatMarkdown(changes);
  process.stdout.write(output);
} catch (error) {
  console.error(`[!] ${error.message}`);
  process.exitCode = 1;
}
