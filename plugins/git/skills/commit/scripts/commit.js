#!/usr/bin/env node
// 使い方:
//   node commit.js status
//     ステージ内容と未追跡ファイルの状況、適用される設定を JSON で出力する
//   node commit.js check --message <ファイル> [--amend]
//     メッセージとステージ内容を検査し、結果を JSON で出力する。errors がなければ記録を残し、hook が git commit を通す
//   node commit.js review --message <ファイル> --verdict pass|fail
//     自動モードで、warnings をサブエージェントがレビューした結果を記録に追加する
//   node commit.js hunks [パス...]
//     ステージしていない変更を、番号付きの変更のまとまりに分けて JSON で出力する
//   node commit.js stage --diff <hunks の diff の値> <番号...>
//     選んだまとまりだけをステージに追加する。作業ツリーは変えない
//   node commit.js stage-content <パス> --from <ファイル>
//     ファイルの中身を、作業ツリーを変えずにパスのステージに追加する。まとまりで分けられないときに使う
const fs = require('fs');
const path = require('path');
const { loadConfig, skipsConfirmation } = require('../../../scripts/lib/config');
const { git, gitPaths, repoRoot, currentBranch, operationInProgress, indexTree } = require('../../../scripts/lib/git');
const { hashFile, addRecord, deleteRecord, getRecord } = require('../../../scripts/lib/commit-record');
const { getFormat, checkMessage } = require('./lib/message');
const { readHunks, stageHunks, stageContent } = require('./lib/hunks');

const SENSITIVE = /(^|\/)(\.env(?!\.(example|sample|template)$)(\.[^/]+)?|id_rsa|id_ed25519|credentials[^/]*|secrets?[^/]*|[^/]+\.(pem|key|p12|pfx))$/i;
const GENERATED = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|dist\/|build\/|vendor\/|[^/]+\.min\.(js|css)$)/;
// git の空のツリーのハッシュ。親のないコミットの比較先に使う
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * パスの一覧を、コミットの判断に関わる種類ごとに分けて返す
 *
 * @param {string[]} paths
 * @param {string[]} ignoredPaths
 * @returns {{sensitive: string[], generated: string[], ignored: string[], gitignore: string[]}}
 */
function classifyPaths(paths, ignoredPaths) {
  return {
    sensitive: paths.filter((p) => SENSITIVE.test(p)),
    generated: paths.filter((p) => GENERATED.test(p)),
    ignored: paths.filter((p) => ignoredPaths.some((i) => p.startsWith(i))),
    gitignore: paths.filter((p) => path.posix.basename(p) === '.gitignore'),
  };
}

/**
 * ステージ内容と未追跡ファイルの状況を返す
 *
 * @param {string} root
 * @returns {object}
 */
function getStatus(root) {
  const config = loadConfig(root);
  const { branch } = currentBranch(root);
  const staged = gitPaths(['diff', '--cached', '--name-only', '--no-renames', '-z'], root);
  const untracked = gitPaths(['ls-files', '--others', '--exclude-standard', '-z'], root);
  const format = getFormat(config.commit);
  return {
    repo: root,
    branch,
    detached: branch === null,
    protectedBranch: config.protectedBranches.includes(branch),
    operation: operationInProgress(root),
    configError: config.error || format.error,
    format: format.regex ? format.regex.source : null,
    ignoredPaths: config.commit.ignoredPaths,
    auto: config.commit.auto,
    autoBlockers: config.commit.auto ? autoBlockers(root, config, branch) : [],
    staged,
    stagedSignals: classifyPaths(staged, config.commit.ignoredPaths),
    unstaged: gitPaths(['diff', '--name-only', '-z'], root),
    untracked,
    untrackedSignals: classifyPaths(untracked, config.commit.ignoredPaths),
    recentSubjects: git(['log', '--format=%s', '-10'], root).stdout.split('\n').filter(Boolean),
  };
}

/**
 * 自動モードでコミットできない状況の理由を返す
 *
 * どれもメッセージやステージを直しても解消しないため、自動モードではコミットせずに終える。保護ブランチでも、設定でコミットの確認を省いていれば対象にしない。
 *
 * @param {string} root
 * @param {{protectedBranches: string[], skipConfirmation: string[]}} config
 * @param {string|null} branch
 * @returns {string[]}
 */
function autoBlockers(root, config, branch) {
  const blockers = [];
  if (operationInProgress(root)) blockers.push(`${operationInProgress(root)} の途中`);
  if (branch === null) blockers.push('HEAD がブランチを指していない');
  if (config.protectedBranches.includes(branch) && !skipsConfirmation(config, 'commit')) blockers.push(`${branch} は保護ブランチ`);
  return blockers;
}

/**
 * メッセージとステージ内容の問題を返す
 *
 * errors はコミットを止める。warnings は人が見るべき問題の可能性で、自動モードではサブエージェントにレビューさせる。notes は誤検出を含み、AI が自分で見直す。
 *
 * @param {string} root
 * @param {string} message
 * @param {boolean} amend
 * @returns {{auto: boolean, errors: string[], warnings: string[], notes: string[], staged: string[], unstaged: string[], untracked: string[], tree: string|null}}
 */
function inspect(root, message, amend) {
  const config = loadConfig(root);
  const { auto } = config.commit;
  const staged = gitPaths(['diff', '--cached', '--name-only', '--no-renames', '-z'], root);
  const untracked = gitPaths(['ls-files', '--others', '--exclude-standard', '-z'], root);
  const { errors, notes } = checkMessage(message, { commit: config.commit, untrackedPaths: untracked });
  const warnings = [];
  const signals = classifyPaths(staged, config.commit.ignoredPaths);
  const tree = indexTree(root);

  if (config.error) errors.push(config.error);
  if (tree === null) errors.push('コンフリクトが残っている');
  if (staged.length === 0 && !amend) errors.push('ステージされたファイルがない');
  if (signals.ignored.length > 0) errors.push(`コミットしない資料がステージされている: ${signals.ignored.join(', ')}`);

  // 手動のモードではユーザーが承認の前に判断できるため、警告にとどめる
  if (auto) {
    errors.push(...autoBlockers(root, config, currentBranch(root).branch).map((reason) => `自動モードでコミットできない: ${reason}`));
    if (amend) errors.push('自動モードでコミットできない: --amend は使わない');
  } else {
    if (operationInProgress(root)) warnings.push(`${operationInProgress(root)} の途中`);
    if (currentBranch(root).branch === null) warnings.push('HEAD がブランチを指していない');
  }
  if (signals.sensitive.length > 0) warnings.push(`機密の可能性があるファイルがステージされている: ${signals.sensitive.join(', ')}`);
  if (signals.gitignore.length > 0 && staged.length > signals.gitignore.length) warnings.push('.gitignore の変更と他の変更が同じコミットにある');
  if (signals.generated.length > 0 && staged.length > signals.generated.length) warnings.push(`生成物やロックファイルと実装の変更が同じコミットにある: ${signals.generated.join(', ')}`);
  if (staged.length >= config.commit.maxFiles) warnings.push(`ファイル数が ${config.commit.maxFiles} 以上（${staged.length}）`);
  if (!auto && amend && git(['branch', '-r', '--contains', 'HEAD'], root).stdout.trim() !== '') {
    warnings.push('push 済みのコミットを --amend しようとしている');
  }

  return {
    auto,
    errors,
    warnings,
    notes,
    staged,
    unstaged: gitPaths(['diff', '--name-only', '-z'], root),
    untracked,
    tree,
  };
}

/**
 * --amend で作り直したあとのコミットに含まれるファイルの数を返す
 *
 * @param {string} root
 * @returns {number}
 */
function getAmendedFileCount(root) {
  const base = git(['rev-parse', '-q', '--verify', 'HEAD~1'], root).status === 0 ? 'HEAD~1' : EMPTY_TREE;
  return gitPaths(['diff', '--cached', '--name-only', '--no-renames', '-z', base], root).length;
}

/**
 * メッセージとステージ内容の検査の結果を返す
 *
 * 問題がなければ、hook が照合する検査の記録を書き込む。
 *
 * @param {string} root
 * @param {string} messageFile
 * @param {boolean} amend
 * @returns {object}
 */
function runCheck(root, messageFile, amend) {
  deleteRecord(root);
  const messageHash = hashFile(messageFile);
  if (messageHash === null) return { ok: false, errors: [`${messageFile} を読めない`], warnings: [], notes: [] };

  const message = fs.readFileSync(messageFile, 'utf8');
  const { tree, ...result } = inspect(root, message, amend);
  const ok = result.errors.length === 0;
  if (ok) {
    addRecord(root, {
      messageHash,
      tree,
      amend,
      title: message.split(/\r?\n/)[0],
      fileCount: amend ? getAmendedFileCount(root) : result.staged.length,
      auto: result.auto,
      warnings: result.warnings,
      notes: result.notes,
      review: null,
    });
  }
  return { ok, message, ...result };
}

/**
 * サブエージェントのレビューの結果を検査の記録に追加する
 *
 * 検査のあとでメッセージかステージ内容が変わっていれば、レビューした内容と違うため記録しない。
 *
 * @param {string} root
 * @param {string} messageFile
 * @param {string} verdict pass か fail
 * @returns {object}
 */
function runReview(root, messageFile, verdict) {
  if (!['pass', 'fail'].includes(verdict)) return { ok: false, errors: ['--verdict は pass か fail にする'] };
  const record = getRecord(root);
  if (record === null) return { ok: false, errors: ['検査の記録がない。先に check を実行する'] };
  if (hashFile(messageFile) !== record.messageHash || indexTree(root) !== record.tree) {
    return { ok: false, errors: ['メッセージかステージ内容が検査のあとで変わっている。check からやり直す'] };
  }
  addRecord(root, { ...record, review: { verdict } });
  return { ok: true, verdict };
}

const [subcommand, ...args] = process.argv.slice(2);

/**
 * オプションの値を返す
 *
 * @param {string} name
 * @returns {string|undefined} オプションがなければ undefined
 */
function optionValue(name) {
  return args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
}

/**
 * パスを、リポジトリのルートからの / 区切りのパスに変換する
 *
 * @param {string} root
 * @param {string} target 実行したディレクトリからのパス
 * @returns {string}
 */
function toRepoPath(root, target) {
  return path.relative(root, path.resolve(target)).split(path.sep).join('/');
}

/**
 * ステージしていない変更のまとまりの一覧を返す
 *
 * 番号と差分のハッシュ値は、パスで絞っても変わらないよう、すべての変更から決める。stage はすべての変更で番号を照合するため。
 *
 * @param {string} root
 * @param {string[]} paths 表示を絞るパス。空ならすべて
 * @returns {object}
 */
function listHunks(root, paths) {
  const { hash, files } = readHunks(root, []);
  const targets = paths.map((p) => toRepoPath(root, p).replace(/\/$/, ''));
  const shown = targets.length === 0 ? files : files.filter((f) => targets.some((t) => t === '' || f.path === t || f.path.startsWith(`${t}/`)));
  return {
    ok: true,
    diff: hash,
    hunks: shown.flatMap((f) => f.hunks.map((h) => ({ id: h.id, file: f.path, range: h.header.replace(/^(@@ [^@]+ @@).*$/, '$1'), lines: h.text }))),
    binary: shown.filter((f) => f.binary).map((f) => f.path),
  };
}

const root = repoRoot(process.cwd());
let output;
if (root === null) {
  output = { ok: false, errors: ['git リポジトリの中で実行する'] };
} else if (subcommand === 'status') {
  output = getStatus(root);
} else if (subcommand === 'check' && optionValue('--message')) {
  output = runCheck(root, path.resolve(optionValue('--message')), args.includes('--amend'));
} else if (subcommand === 'review' && optionValue('--message') && optionValue('--verdict')) {
  output = runReview(root, path.resolve(optionValue('--message')), optionValue('--verdict'));
} else if (subcommand === 'hunks') {
  output = listHunks(root, args);
} else if (subcommand === 'stage' && optionValue('--diff')) {
  const ids = args.filter((a, i) => a !== '--diff' && args[i - 1] !== '--diff').map(Number);
  const result = ids.some((id) => !Number.isInteger(id)) ? { error: '番号は整数で指定する' } : stageHunks(root, optionValue('--diff'), ids);
  output = { ok: !result.error, ...(result.error ? { errors: [result.error] } : { staged: result.staged }) };
} else if (subcommand === 'stage-content' && args[0] && optionValue('--from')) {
  const result = stageContent(root, toRepoPath(root, args[0]), path.resolve(optionValue('--from')));
  output = { ok: !result.error, ...(result.error ? { errors: [result.error] } : {}) };
} else {
  output = {
    ok: false,
    errors: [
      '使い方: commit.js status | check --message <ファイル> [--amend] | review --message <ファイル> --verdict pass|fail | hunks [パス...] | stage --diff <値> <番号...> | stage-content <パス> --from <ファイル>',
    ],
  };
}
process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
