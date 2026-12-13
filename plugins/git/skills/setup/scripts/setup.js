#!/usr/bin/env node
// 使い方:
//   node setup.js status
//     今のリポジトリに効いている設定と、それぞれの値をどこに書いたかを JSON で出力する
//   node setup.js auto <on|off> [--global]
//     今のリポジトリのルールの commit.auto を書き換える。--global なら最上位の設定を書き換える
const fs = require('fs');
const path = require('path');
const { CONFIG_PATH, DEFAULT_COMMIT, normalizePath, findRepoRule, loadConfig } = require('../../../scripts/lib/config');
const { getRepoRoot } = require('../../../scripts/lib/git');

const TOP_LEVEL_KEYS = ['protectedBranches', 'skipConfirmation', 'baseBranch'];
const TOP_LEVEL_DEFAULTS = { protectedBranches: [], skipConfirmation: [], baseBranch: null };

/**
 * 設定ファイルを読み込む
 *
 * @returns {object} ファイルがなければ空のオブジェクト
 * @throws {Error} JSON として読めないとき。書き換えで中身を失わないよう、上書きしない
 */
function readConfigFile() {
  let raw;
  try {
    raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  } catch {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${CONFIG_PATH} を JSON として読めない。直してから実行する`);
  }
}

/**
 * 設定の値を、どこに書いたかと組にして返す
 *
 * @param {*} ruleValue リポジトリのルールの値
 * @param {*} globalValue 最上位の設定の値
 * @param {*} defaultValue 既定値
 * @returns {{value: *, source: string}} source は repo、global、default のどれか
 */
function getSourcedValue(ruleValue, globalValue, defaultValue) {
  if (ruleValue !== undefined) return { value: ruleValue, source: 'repo' };
  if (globalValue !== undefined) return { value: globalValue, source: 'global' };
  return { value: defaultValue, source: 'default' };
}

/**
 * 今のリポジトリに効いている設定を、値の書かれた場所と組にして返す
 *
 * @param {string|null} repoRoot
 * @returns {object}
 */
function getStatus(repoRoot) {
  const parsed = readConfigFile();
  const rule = repoRoot === null ? null : findRepoRule(Array.isArray(parsed.repos) ? parsed.repos : [], repoRoot);
  const settings = {};
  for (const key of TOP_LEVEL_KEYS) {
    settings[key] = getSourcedValue(rule?.[key], parsed[key], TOP_LEVEL_DEFAULTS[key]);
  }
  for (const key of Object.keys(DEFAULT_COMMIT)) {
    settings[`commit.${key}`] = getSourcedValue(rule?.commit?.[key], parsed.commit?.[key], DEFAULT_COMMIT[key]);
  }
  return {
    configPath: CONFIG_PATH,
    repo: repoRoot,
    rule: rule === null ? null : rule.path,
    configError: loadConfig(repoRoot).error,
    settings,
  };
}

/**
 * commit.auto を設定ファイルに設定する
 *
 * リポジトリのルールは、path がリポジトリのルートと同じものを書き換え、なければ追加する。
 * 親のディレクトリを path にしたルールは、ほかのリポジトリにも効くため書き換えない。
 * 適用されるのは最も長いルールだけのため、追加するルールには親のルールの設定を写す。
 *
 * @param {string|null} repoRoot
 * @param {boolean} enabled
 * @param {boolean} global
 * @returns {{configPath: string, target: string, auto: boolean, effective: boolean}}
 * @throws {Error} リポジトリの外で --global を付けずに実行したとき
 */
function setAuto(repoRoot, enabled, global) {
  if (!global && repoRoot === null) throw new Error('git のリポジトリの中で実行するか、--global を付ける');
  const parsed = readConfigFile();
  let target;
  if (global) {
    parsed.commit = { ...parsed.commit, auto: enabled };
    target = 'global';
  } else {
    if (parsed.repos === undefined) parsed.repos = [];
    if (!Array.isArray(parsed.repos)) throw new Error(`${CONFIG_PATH} の repos が配列でない。直してから実行する`);
    const rootKey = normalizePath(repoRoot);
    let rule = parsed.repos.find((r) => typeof r.path === 'string' && normalizePath(r.path) === rootKey);
    if (!rule) {
      const parent = findRepoRule(parsed.repos.filter((r) => typeof r.path === 'string'), repoRoot);
      const { path: _parentPath, ...inherited } = parent ? structuredClone(parent) : {};
      rule = { path: repoRoot.split(path.sep).join('/'), ...inherited };
      parsed.repos.push(rule);
    }
    rule.commit = { ...rule.commit, auto: enabled };
    target = rule.path;
  }

  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(parsed, null, 2)}\n`);
  const after = loadConfig(repoRoot);
  if (after.error) throw new Error(`書き込んだ設定に誤りがある: ${after.error}`);
  return { configPath: CONFIG_PATH, target, auto: enabled, effective: after.commit.auto };
}

try {
  const [command, ...rest] = process.argv.slice(2);
  const repoRoot = getRepoRoot(process.cwd());
  let result;
  if (command === 'status') {
    result = getStatus(repoRoot);
  } else if (command === 'auto' && ['on', 'off'].includes(rest[0]) && rest.slice(1).every((a) => a === '--global')) {
    result = setAuto(repoRoot, rest[0] === 'on', rest.includes('--global'));
  } else {
    throw new Error('使い方: setup.js status | setup.js auto <on|off> [--global]');
  }
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(`[!] ${error.message}`);
  process.exitCode = 1;
}
