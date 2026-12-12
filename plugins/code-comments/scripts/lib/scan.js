const JS_EXTENSIONS = ['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts'];
const SOURCE_EXTENSIONS = ['php', ...JS_EXTENSIONS];
const SOURCE_PATHSPECS = SOURCE_EXTENSIONS.map((ext) => `*.${ext}`);
const PHP_OPEN_TAG = /<\?(?:php(?=\s|$)|=)/gi;
const HEREDOC_START = /^<<<[ \t]*(["']?)([A-Za-z_\x80-\uffff][\w\x80-\uffff]*)\1[ \t]*$/;

/**
 * 拡張子から検査の対象の PHP・JS・TS のファイルかを判定する
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function isSource(filePath) {
  return SOURCE_EXTENSIONS.includes(filePath.toLowerCase().split('.').pop());
}

/**
 * PHP の開始タグを探す
 *
 * @param {string} raw
 * @param {number} from
 * @returns {number} 開始タグの直後の位置。見つからないときは -1
 */
function findPhpOpenTag(raw, from) {
  PHP_OPEN_TAG.lastIndex = from;
  const m = PHP_OPEN_TAG.exec(raw);
  return m ? m.index + m[0].length : -1;
}

/**
 * ソースコード中のコメントを走査する
 *
 * 文字列リテラルと正規表現リテラルの中の // をコメントと誤認しないよう、それらを読み飛ばす。
 * 行をまたぐ式の途中から始まる正規表現リテラルは考慮しないため、まれに誤検出する。
 * PHP では、# のコメントを加え、開始タグの外の HTML とヒアドキュメントの中身を読み飛ばす。
 *
 * @param {string} source
 * @param {'php'|'js'|'ts'} [language]
 * @returns {{
 *   lineComments: {line: number, column: number, text: string}[],
 *   blocks: {start: number, end: number, column: number, endColumn: number, isDoc: boolean, lines: {line: number, text: string}[]}[],
 *   stringLines: Set<number>
 * }} 行番号は 1 始まり。stringLines は、行頭が複数行の文字列の途中にある行と、PHP の開始タグの外にある行。column は記号の開始位置で、endColumn は終了の記号の直後の位置。blocks の text は先頭の * を除いたもの
 */
function scanComments(source, language = 'js') {
  const php = language === 'php';
  const lineComments = [];
  const blocks = [];
  let block = null;
  const stringLines = new Set();
  let quote = null;
  let heredoc = null;
  let html = php;

  source.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    if (quote || heredoc || html) stringLines.add(line);
    let textStart = 0;
    let j = 0;
    if (heredoc) {
      const m = raw.match(/^\s*/);
      const rest = raw.slice(m[0].length);
      if (!rest.startsWith(heredoc) || /[\w\x80-\uffff]/.test(rest[heredoc.length] || '')) return;
      heredoc = null;
      j = m[0].length;
    }
    while (j < raw.length) {
      const c = raw[j];
      const next = raw[j + 1];
      if (html) {
        const open = findPhpOpenTag(raw, j);
        if (open === -1) break;
        html = false;
        j = open;
        continue;
      }
      if (block) {
        if (c === '*' && next === '/') {
          block.lines.push({ line, text: stripStar(raw.slice(textStart, j)) });
          block.end = line;
          block.endColumn = j + 2;
          blocks.push(block);
          block = null;
          j += 2;
          continue;
        }
        j++;
        continue;
      }
      if (quote) {
        if (c === '\\') {
          j += 2;
          continue;
        }
        if (c === quote) quote = null;
        j++;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {
        quote = c;
        j++;
        continue;
      }
      if (php && c === '?' && next === '>') {
        html = true;
        j += 2;
        continue;
      }
      if (php && c === '<' && raw.startsWith('<<<', j)) {
        const m = raw.slice(j).match(HEREDOC_START);
        if (m) {
          heredoc = m[2];
          break;
        }
      }
      if (c === '/' && next === '*') {
        const isDoc = raw[j + 2] === '*' && raw[j + 3] !== '/';
        block = { start: line, end: line, column: j, endColumn: raw.length, isDoc, lines: [] };
        j += isDoc ? 3 : 2;
        textStart = j;
        continue;
      }
      if ((c === '/' && next === '/') || (php && c === '#' && next !== '[')) {
        const start = j + (c === '#' ? 1 : 2);
        // PHP の行コメントは ?> で終わり、その先は HTML になる
        const close = php ? raw.indexOf('?>', start) : -1;
        lineComments.push({ line, column: j, text: raw.slice(start, close === -1 ? raw.length : close).trim() });
        if (close === -1) break;
        html = true;
        j = close + 2;
        continue;
      }
      if (!php && c === '/' && isRegexStart(raw.slice(0, j))) {
        const end = findRegexEnd(raw, j);
        if (end !== -1) {
          j = end + 1;
          continue;
        }
      }
      j++;
    }
    if (block) block.lines.push({ line, text: stripStar(raw.slice(textStart)) });
    // JS の ' と " は行をまたがないため、閉じ忘れで以降の行がすべて文字列扱いになるのを防ぐ
    if (!php && (quote === '"' || quote === "'")) quote = null;
  });

  return { lineComments, blocks, stringLines };
}

/**
 * / が正規表現リテラルの始まりかを判定する
 *
 * 割り算の / と区別するため、直前が演算子・区切り記号・行頭・return などのキーワードのときだけ正規表現とみなす。
 *
 * @param {string} before 同じ行の / より前の部分
 * @returns {boolean}
 */
function isRegexStart(before) {
  const trimmed = before.trimEnd();
  if (trimmed === '') return true;
  if ('(,=:[!&|?{};+-*%<>~^'.includes(trimmed[trimmed.length - 1])) return true;
  return /\b(return|typeof|case|in|of|void|delete|throw)$/.test(trimmed);
}

/**
 * 正規表現リテラルの終わりの / を探す
 *
 * @param {string} raw
 * @param {number} start 始まりの / の位置
 * @returns {number} 同じ行で閉じていないときは -1
 */
function findRegexEnd(raw, start) {
  let inClass = false;
  for (let k = start + 1; k < raw.length; k++) {
    const ch = raw[k];
    if (ch === '\\') {
      k++;
    } else if (inClass) {
      if (ch === ']') inClass = false;
    } else if (ch === '[') {
      inClass = true;
    } else if (ch === '/') {
      return k;
    }
  }
  return -1;
}

/**
 * docblock の行から、先頭の * と前後の空白を取り除く
 *
 * @param {string} text
 * @returns {string}
 */
function stripStar(text) {
  return text.replace(/^\s*\*?/, '').trim();
}

module.exports = { JS_EXTENSIONS, SOURCE_PATHSPECS, isSource, scanComments };
