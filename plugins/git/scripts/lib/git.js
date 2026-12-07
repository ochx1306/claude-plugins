const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const OPERATIONS = [
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
];

/**
 * git コマンドを実行する
 *
 * @param {string[]} args
 * @param {string} cwd
 * @returns {{status: number|null, stdout: string}} cwd が存在しなければ status は null
 */
function runGit(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout || '' };
}

/**
 * NUL 区切りで出力する git コマンドのパスを一覧にする
 *
 * @param {string[]} args
 * @param {string} cwd
 * @returns {string[]}
 */
function listGitPaths(args, cwd) {
  return runGit(args, cwd).stdout.split('\0').filter(Boolean);
}

/**
 * リポジトリのルートを返す
 *
 * @param {string|null} dir
 * @returns {string|null} リポジトリの外か dir が不明なら null
 */
function getRepoRoot(dir) {
  if (dir === null) return null;
  const r = runGit(['rev-parse', '--show-toplevel'], dir);
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * 今のブランチを返す
 *
 * @param {string|null} dir
 * @returns {{branch: string|null, known: boolean}} HEAD がブランチを指していなければ branch は null
 */
function getCurrentBranch(dir) {
  if (dir === null) return { branch: null, known: false };
  const r = runGit(['symbolic-ref', '--short', '-q', 'HEAD'], dir);
  if (r.status === 0) return { branch: r.stdout.trim(), known: true };
  return { branch: null, known: r.status === 1 };
}

/**
 * .git の中のファイルの絶対パスを返す
 *
 * worktree では .git がファイルになるため、パスを git に問い合わせる。
 *
 * @param {string} dir
 * @param {string} name
 * @returns {string|null}
 */
function getGitStatePath(dir, name) {
  const r = runGit(['rev-parse', '--git-path', name], dir);
  return r.status === 0 ? path.resolve(dir, r.stdout.trim()) : null;
}

/**
 * 進行中の merge や rebase などの操作を探す
 *
 * @param {string|null} dir
 * @returns {string|null} 進行中の操作がなければ null
 */
function findOperationInProgress(dir) {
  if (dir === null) return null;
  const found = OPERATIONS.find(([name]) => {
    const statePath = getGitStatePath(dir, name);
    return statePath !== null && fs.existsSync(statePath);
  });
  return found ? found[1] : null;
}

/**
 * ステージ内容のツリーのハッシュを返す
 *
 * @param {string} dir
 * @returns {string|null} コンフリクトが残っていて書き出せなければ null
 */
function getIndexTreeHash(dir) {
  const r = runGit(['write-tree'], dir);
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * 今のブランチの上流のブランチを返す
 *
 * @param {string|null} dir
 * @returns {{remote: string, ref: string}|null} ref は origin/main の形。上流が設定されていなければ null
 */
function getUpstream(dir) {
  if (dir === null) return null;
  const result = runGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], dir);
  const ref = result.status === 0 ? result.stdout.trim() : '';
  if (ref === '') return null;
  const { branch } = getCurrentBranch(dir);
  return { remote: runGit(['config', `branch.${branch}.remote`], dir).stdout.trim(), ref };
}

/**
 * 追跡しているファイルに、コミットしていない変更があるかを判定する
 *
 * @param {string|null} dir
 * @returns {boolean} dir が不明か判定できなければ true
 */
function hasUncommittedChanges(dir) {
  if (dir === null) return true;
  const result = runGit(['status', '--porcelain', '--untracked-files=no'], dir);
  return result.status !== 0 || result.stdout.trim() !== '';
}

/**
 * 名前がコミットを指す ref かを判定する
 *
 * @param {string|null} dir
 * @param {string} name
 * @returns {boolean}
 */
function isRef(dir, name) {
  return dir !== null && runGit(['rev-parse', '--verify', '--quiet', `${name}^{commit}`], dir).status === 0;
}

module.exports = { runGit, listGitPaths, getRepoRoot, getCurrentBranch, getUpstream, hasUncommittedChanges, isRef, getGitStatePath, findOperationInProgress, getIndexTreeHash };
