// docblock の検査に使う言語ごとの設定と、関数名の語の語彙表の読み込み。
// 既定値はプラグインの languages と vocabulary に置き、~/.claude/ochx1306/code-comments/ の下のファイルで上書きする。
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLUGIN_ROOT = path.join(__dirname, '..', '..');
const USER_DIR = path.join(os.homedir(), '.claude', 'ochx1306', 'code-comments');
const CONFIG_PATH = path.join(USER_DIR, 'config.json');
const USER_VOCABULARY_PATH = path.join(USER_DIR, 'vocabulary.json');
const NOUN_PREDICATE = '返す';
const THIRD_PERSON_PREDICATE = '判定する';
const TS_EXTENSIONS = ['ts', 'tsx', 'mts', 'cts'];
const JSX_EXTENSIONS = ['js', 'jsx', 'mjs', 'cjs', 'tsx'];
const ALLOWED = {
  types: ['forbidden', 'required', 'native', 'any'],
  params: ['all', 'any'],
  returns: ['value', 'off'],
  names: [true, false],
  varDocblock: ['any', 'one-line'],
};
// 言語の設定ファイルに書いたときだけ検査する項目。その言語にだけある決まりのため
const OPTIONAL_KEYS = new Set(['varDocblock']);

/**
 * ファイルの拡張子から言語を返す
 *
 * @param {string|undefined} filePath
 * @returns {'php'|'ts'|'js'} パスがなければ js
 */
function getLanguage(filePath) {
  const ext = (filePath || '').toLowerCase().split('.').pop();
  if (ext === 'php') return 'php';
  return TS_EXTENSIONS.includes(ext) ? 'ts' : 'js';
}

/**
 * JSON のファイルを読み込む
 *
 * @param {string} filePath
 * @returns {{value: object|null, error: string|null}} ファイルがなければ value は null
 */
function readJson(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { value: null, error: null };
  }
  try {
    return { value: JSON.parse(raw), error: null };
  } catch {
    return { value: null, error: `${filePath} を JSON として読めない` };
  }
}

/**
 * ファイルがあるリポジトリのルートを探す
 *
 * @param {string} filePath
 * @returns {string|null} リポジトリの外なら null
 */
function findRepoRoot(filePath) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: path.dirname(filePath), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/**
 * パスを比較できる形に正規化する
 *
 * @param {string} target
 * @returns {string}
 */
function normalizePath(target) {
  const resolved = path.resolve(target.replace(/^~(?=$|[\\/])/, os.homedir()));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 関数名の語の語彙表を読み込む
 *
 * プラグインの語彙表に、ユーザーが承認して追加した語を重ねる。名詞は値を返す関数の名前に使うため、述語を返すに決める。述語と補足の組が重なると、語を選ぶ手がかりにならないため、設定の問題として報告する。
 *
 * @returns {{words: Map<string, {kind: 'verb'|'noun', senses: {predicate: string, note: string, source: string}[]}>, error: string|null}}
 */
function loadVocabulary() {
  const verbs = require(path.join(PLUGIN_ROOT, 'vocabulary', 'verbs.json'));
  const { nouns } = require(path.join(PLUGIN_ROOT, 'vocabulary', 'nouns.json'));
  const user = readJson(USER_VOCABULARY_PATH);
  const added = user.value || {};
  // オブジェクトのままだと、constructor や toString という名前で Object.prototype のプロパティを引いてしまう
  const words = new Map();
  for (const [source, sourceVerbs, sourceNouns] of [['plugin', verbs, nouns], ['user', added.verbs || {}, added.nouns || []]]) {
    for (const [verb, senses] of Object.entries(sourceVerbs)) {
      const entry = words.get(verb) || { kind: 'verb', senses: [] };
      entry.senses.push(...senses.map((s) => ({ ...s, source })));
      words.set(verb, entry);
    }
    for (const noun of sourceNouns) words.set(noun, { kind: 'noun', senses: [{ predicate: NOUN_PREDICATE, note: '', source }] });
  }

  const owners = new Map();
  for (const [word, entry] of words) {
    if (entry.kind !== 'verb') continue;
    for (const { predicate, note } of entry.senses) {
      const key = `${predicate}\0${note}`;
      if (owners.has(key)) {
        return { words, error: `語彙表の ${owners.get(key)} と ${word} で、述語と補足の組（${predicate}、${note}）が重なる` };
      }
      owners.set(key, word);
    }
  }
  return { words, error: user.error };
}

/**
 * 関数名の先頭の語を、語彙表での扱いで分類する
 *
 * 三人称単数の動詞（createsCommit の creates）は「〜するか」を問う名前なので、元の動詞が語彙表にあれば述語を判定するに決める。
 *
 * @param {string} word 関数名の先頭の語
 * @param {Map<string, {kind: string, senses: {predicate: string}[]}>} words
 * @returns {{kind: 'verb'|'noun'|'third-person', predicates: string[]}|null} 語彙表になければ null
 */
function classifyWord(word, words) {
  const entry = words.get(word);
  if (entry) return { kind: entry.kind, predicates: [...new Set(entry.senses.map((s) => s.predicate))] };
  if (!word.endsWith('s')) return null;
  const stems = [word.slice(0, -1), word.endsWith('es') && word.slice(0, -2), word.endsWith('ies') && `${word.slice(0, -3)}y`];
  const stem = stems.find((s) => s && words.has(s) && words.get(s).kind === 'verb');
  return stem ? { kind: 'third-person', predicates: [THIRD_PERSON_PREDICATE] } : null;
}

/**
 * repos のうち、リポジトリに適用するルールを探す
 *
 * path に一致するルールのうち、最も長いものを選ぶ。
 *
 * @param {{path: string}[]} repos
 * @param {string} root リポジトリのルート
 * @returns {object} 一致するルールがなければ空のオブジェクト
 */
function findRepoRule(repos, root) {
  const repo = normalizePath(root);
  return repos
    .filter((r) => {
      const rulePath = normalizePath(r.path);
      return repo === rulePath || repo.startsWith(rulePath.endsWith(path.sep) ? rulePath : rulePath + path.sep);
    })
    .sort((a, b) => b.path.length - a.path.length)[0] || {};
}

/**
 * ファイルが設定の excludePaths に当たるかを判定する
 *
 * excludePaths はリポジトリのルートからの前方一致。repos の path に一致するルールの値を、最上位の値より優先する。
 *
 * @param {string} filePath
 * @returns {boolean} 設定がないか読めないとき、リポジトリの外のときは false
 */
function isExcluded(filePath) {
  const config = readJson(CONFIG_PATH);
  const root = findRepoRoot(filePath);
  if (config.value === null || root === null) return false;
  const { repos = [] } = config.value;
  if (!Array.isArray(repos) || repos.some((r) => typeof r.path !== 'string')) return false;
  const paths = findRepoRule(repos, root).excludePaths ?? config.value.excludePaths ?? [];
  if (!Array.isArray(paths)) return false;
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const relative = fold(path.relative(root, path.resolve(filePath)).split(path.sep).join('/'));
  return paths.some((p) => typeof p === 'string' && relative.startsWith(fold(p.replace(/^\.\//, ''))));
}

/**
 * ファイルに適用する docblock の設定を読み込む
 *
 * 言語の既定値に、ユーザーの設定の languages、repos の path に一致するルールのうち最も長いものの languages を順に重ねる。
 *
 * @param {string} [filePath] 省略すると JS の既定値を返す
 * @returns {{language: 'php'|'ts'|'js', jsx: boolean, types: string, params: string, returns: string, names: boolean, varDocblock?: string, words: Map<string, object>, error: string|null}}
 */
function loadSettings(filePath) {
  const language = getLanguage(filePath);
  const ext = (filePath || '.js').toLowerCase().split('.').pop();
  const defaults = require(path.join(PLUGIN_ROOT, 'languages', `${language}.json`));
  const { words, error: vocabularyError } = loadVocabulary();
  const base = { language, jsx: JSX_EXTENSIONS.includes(ext), ...defaults, words, error: vocabularyError };

  const config = readJson(CONFIG_PATH);
  if (config.error) return { ...base, error: config.error };
  if (config.value === null || filePath === undefined) return base;

  const { languages = {}, repos = [] } = config.value;
  if (!Array.isArray(repos) || repos.some((r) => typeof r.path !== 'string')) {
    return { ...base, error: `${CONFIG_PATH} の repos は path を持つオブジェクトの配列にする` };
  }
  const root = findRepoRoot(filePath);
  const rule = root === null ? {} : findRepoRule(repos, root);
  const merged = { ...base, ...languages[language], ...(rule.languages || {})[language] };
  for (const [key, values] of Object.entries(ALLOWED)) {
    if (OPTIONAL_KEYS.has(key) && !(key in defaults)) continue;
    if (!values.includes(merged[key])) {
      return { ...base, error: `${CONFIG_PATH} の ${language} の ${key} は ${values.join('、')} のどれかにする` };
    }
  }
  return merged;
}

module.exports = { CONFIG_PATH, USER_VOCABULARY_PATH, getLanguage, loadSettings, loadVocabulary, classifyWord, isExcluded };
