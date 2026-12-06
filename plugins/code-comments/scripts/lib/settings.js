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
  types: ['forbidden', 'required', 'any'],
  params: ['all', 'any'],
  returns: ['value', 'off'],
  names: [true, false],
};

/**
 * ファイルの拡張子から言語を判定する
 *
 * @param {string|undefined} filePath
 * @returns {'ts'|'js'} パスがなければ js
 */
function languageOf(filePath) {
  const ext = (filePath || '').toLowerCase().split('.').pop();
  return TS_EXTENSIONS.includes(ext) ? 'ts' : 'js';
}

/**
 * JSON のファイルを読み込んだ値を返す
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
 * ファイルがあるリポジトリのルートを返す
 *
 * @param {string} filePath
 * @returns {string|null} リポジトリの外なら null
 */
function repoRootOf(filePath) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: path.dirname(filePath), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/**
 * パスを比較できる形に変換する
 *
 * @param {string} target
 * @returns {string}
 */
function normalizePath(target) {
  const resolved = path.resolve(target.replace(/^~(?=$|[\\/])/, os.homedir()));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 関数名の語の語彙表を返す
 *
 * プラグインの語彙表に、ユーザーが承認して追加した語を重ねる。名詞と末尾の語は値を返す関数の名前に使うため、述語を返すに決める。述語と補足の組が重なると、語を選ぶ手がかりにならないため、設定の問題として報告する。
 *
 * @returns {{words: Map<string, {kind: 'verb'|'noun', senses: {predicate: string, note: string, source: string}[]}>, suffixes: string[], error: string|null}}
 */
function loadVocabulary() {
  const verbs = require(path.join(PLUGIN_ROOT, 'vocabulary', 'verbs.json'));
  const { nouns, suffixes } = require(path.join(PLUGIN_ROOT, 'vocabulary', 'nouns.json'));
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
  const allSuffixes = [...suffixes, ...(added.suffixes || [])];

  const owners = new Map();
  for (const [word, entry] of words) {
    if (entry.kind !== 'verb') continue;
    for (const { predicate, note } of entry.senses) {
      const key = `${predicate}\0${note}`;
      if (owners.has(key)) {
        return { words, suffixes: allSuffixes, error: `語彙表の ${owners.get(key)} と ${word} で、述語と補足の組（${predicate}、${note}）が重なる` };
      }
      owners.set(key, word);
    }
  }
  return { words, suffixes: allSuffixes, error: user.error };
}

/**
 * 関数名の、語彙表での扱いを返す
 *
 * 末尾の語（upstreamOf の Of など）があれば、先頭の語に関係なく値を返す名前とする。三人称単数の動詞（createsCommit の creates）は「〜するか」を問う名前なので、元の動詞が語彙表にあれば述語を判定するに決める。
 *
 * @param {string} name 関数名
 * @param {string} word 関数名の先頭の語
 * @param {{words: Map<string, {kind: string, senses: {predicate: string}[]}>, suffixes: string[]}} vocabulary
 * @returns {{kind: 'verb'|'noun'|'suffix'|'third-person', predicates: string[]}|null} 語彙表になければ null
 */
function lookupName(name, word, { words, suffixes }) {
  if (suffixes.some((suffix) => name.length > suffix.length && name.endsWith(suffix) && /[a-z0-9]/.test(name[name.length - suffix.length - 1]))) {
    return { kind: 'suffix', predicates: [NOUN_PREDICATE] };
  }
  const entry = words.get(word);
  if (entry) return { kind: entry.kind, predicates: [...new Set(entry.senses.map((s) => s.predicate))] };
  if (!word.endsWith('s')) return null;
  const stems = [word.slice(0, -1), word.endsWith('es') && word.slice(0, -2), word.endsWith('ies') && `${word.slice(0, -3)}y`];
  const stem = stems.find((s) => s && words.has(s) && words.get(s).kind === 'verb');
  return stem ? { kind: 'third-person', predicates: [THIRD_PERSON_PREDICATE] } : null;
}

/**
 * ファイルに適用する docblock の設定を返す
 *
 * 言語の既定値に、ユーザーの設定の languages、repos の path に一致するルールのうち最も長いものの languages を順に重ねる。
 *
 * @param {string} [filePath] 省略すると JS の既定値を返す
 * @returns {{language: 'ts'|'js', jsx: boolean, types: string, params: string, returns: string, names: boolean, words: Map<string, object>, suffixes: string[], error: string|null}}
 */
function loadSettings(filePath) {
  const language = languageOf(filePath);
  const ext = (filePath || '.js').toLowerCase().split('.').pop();
  const defaults = require(path.join(PLUGIN_ROOT, 'languages', `${language}.json`));
  const { words, suffixes, error: vocabularyError } = loadVocabulary();
  const base = { language, jsx: JSX_EXTENSIONS.includes(ext), ...defaults, words, suffixes, error: vocabularyError };

  const config = readJson(CONFIG_PATH);
  if (config.error) return { ...base, error: config.error };
  if (config.value === null || filePath === undefined) return base;

  const { languages = {}, repos = [] } = config.value;
  if (!Array.isArray(repos) || repos.some((r) => typeof r.path !== 'string')) {
    return { ...base, error: `${CONFIG_PATH} の repos は path を持つオブジェクトの配列にする` };
  }
  const root = repoRootOf(filePath);
  const rule = root === null
    ? {}
    : repos
      .filter((r) => {
        const rulePath = normalizePath(r.path);
        const repo = normalizePath(root);
        return repo === rulePath || repo.startsWith(rulePath.endsWith(path.sep) ? rulePath : rulePath + path.sep);
      })
      .sort((a, b) => b.path.length - a.path.length)[0] || {};
  const merged = { ...base, ...languages[language], ...(rule.languages || {})[language] };
  for (const [key, values] of Object.entries(ALLOWED)) {
    if (!values.includes(merged[key])) {
      return { ...base, error: `${CONFIG_PATH} の ${language} の ${key} は ${values.join('、')} のどれかにする` };
    }
  }
  return merged;
}

module.exports = { CONFIG_PATH, USER_VOCABULARY_PATH, languageOf, loadSettings, loadVocabulary, lookupName };
