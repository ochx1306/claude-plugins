// 関数が値を返すかを、型の情報を使わずにソースのトークン列から判定する。
const { tokenizeJs } = require('../../skills/verify/scripts/lib/tokenize-js');
const { tokenizePhp } = require('../../skills/verify/scripts/lib/tokenize-php');

const NEWLINE = '<改行>';
const VOID_TYPE = /^(?:void|never|undefined|Promise<(?:void|never|undefined)>)$/;
const PHP_VOID_TYPE = /^(?:void|never)$/i;
const CONTROL_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with']);
// この直後の { は、関数の本体ではなく型のリテラルの始まりになる
const TYPE_CONTINUATIONS = new Set([':', '|', '&', '<', ',', '(', '[', '?', '=>', '=', 'keyof', 'typeof']);
const OPENERS = { '(': ')', '[': ']', '{': '}' };

/**
 * ソースをトークンに分割する
 *
 * @param {string} source
 * @param {boolean} allowJsx
 * @param {'php'|'ts'|'js'} [language]
 * @returns {{tokens: string[], lines: number[]}|null} 解析できなければ null
 */
function tokenize(source, allowJsx, language = 'js') {
  const normalized = source.replace(/\r\n/g, '\n');
  try {
    return language === 'php' ? tokenizePhp(normalized) : tokenizeJs(normalized, allowJsx);
  } catch {
    return null;
  }
}

/**
 * 開き括弧に対応する閉じ括弧を探す
 *
 * @param {string[]} tokens
 * @param {number} start 開き括弧の位置
 * @returns {number} 見つからなければ -1
 */
function findClosingIndex(tokens, start) {
  const open = tokens[start];
  const close = OPENERS[open];
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    if (tokens[i] === open) depth++;
    else if (tokens[i] === close && --depth === 0) return i;
  }
  return -1;
}

/**
 * 閉じ括弧に対応する開き括弧を探す
 *
 * @param {string[]} tokens
 * @param {number} end 閉じ括弧の位置
 * @returns {number} 見つからなければ -1
 */
function findOpeningIndex(tokens, end) {
  const close = tokens[end];
  const open = Object.keys(OPENERS).find((o) => OPENERS[o] === close);
  let depth = 0;
  for (let i = end; i >= 0; i--) {
    if (tokens[i] === close) depth++;
    else if (tokens[i] === open && --depth === 0) return i;
  }
  return -1;
}

/**
 * 改行の疑似トークンを読み飛ばす
 *
 * @param {string[]} tokens
 * @param {number} index
 * @param {number} step 1 なら後ろへ、-1 なら前へ進む
 * @returns {number}
 */
function skipNewlines(tokens, index, step) {
  let i = index;
  while (tokens[i] === NEWLINE) i += step;
  return i;
}

/**
 * { が関数の本体の始まりかを判定する
 *
 * 直前が => か、制御文でない ( ) のときを関数とみなす。
 *
 * @param {string[]} tokens
 * @param {number} index { の位置
 * @returns {boolean}
 */
function opensFunction(tokens, index) {
  const prev = skipNewlines(tokens, index - 1, -1);
  if (tokens[prev] === '=>') return true;
  if (tokens[prev] !== ')') return false;
  const open = findOpeningIndex(tokens, prev);
  return open > 0 && !CONTROL_KEYWORDS.has(tokens[skipNewlines(tokens, open - 1, -1)]);
}

/**
 * 型の注釈のトークンを読み取る
 *
 * @param {string[]} tokens
 * @param {number} start : の次の位置
 * @returns {{type: string, next: number}|null} 本体のない宣言なら null
 */
function readReturnType(tokens, start) {
  const type = [];
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === NEWLINE) continue;
    if (depth === 0) {
      if (t === '=>' && type.length > 0) return { type: type.join(''), next: i };
      if (t === '{' && type.length > 0 && !TYPE_CONTINUATIONS.has(type[type.length - 1])) return { type: type.join(''), next: i };
      if (t === ';' || t === '}') return null;
    }
    if (['(', '[', '{', '<'].includes(t)) depth++;
    else if ([')', ']', '}', '>'].includes(t)) depth--;
    else if (t === '>>') depth -= 2;
    else if (t === '>>>') depth -= 3;
    type.push(t);
  }
  return null;
}

/**
 * 関数が値を返すかを判定する
 *
 * 戻り値の型の注釈があればそれで判定する。なければ、arrow 関数の本体が式か、本体に値付きの return があるかで判定する。中の関数の return は数えない。
 *
 * @param {{tokens: string[], lines: number[]}} tokenized
 * @param {number} line 関数の宣言の行番号
 * @returns {boolean|null} 本体のない宣言や、判定できないときは null
 */
function hasReturnValue({ tokens, lines }, line) {
  const first = lines.indexOf(line);
  if (first === -1) return null;
  let i = first;
  while (i < tokens.length && tokens[i] !== '(' && tokens[i] !== '=>') i++;
  if (i >= tokens.length) return null;
  // ジェネレーターは呼ぶと反復子を返す
  if (tokens.slice(first, i).includes('*')) return true;

  let next = i;
  if (tokens[i] === '(') {
    const close = findClosingIndex(tokens, i);
    if (close === -1) return null;
    next = skipNewlines(tokens, close + 1, 1);
  }
  let type = null;
  if (tokens[next] === ':') {
    const annotation = readReturnType(tokens, next + 1);
    if (annotation === null) return null;
    type = annotation.type;
    next = annotation.next;
  }
  if (tokens[next] === '=>') {
    next = skipNewlines(tokens, next + 1, 1);
    if (tokens[next] !== '{') return type === null ? tokens[next] !== 'void' : !VOID_TYPE.test(type);
  }
  if (tokens[next] !== '{') return null;
  if (type !== null) return !VOID_TYPE.test(type);

  const end = findClosingIndex(tokens, next);
  if (end === -1) return null;
  const nested = [];
  for (let k = next + 1; k < end; k++) {
    if (tokens[k] === '{') nested.push(opensFunction(tokens, k));
    else if (tokens[k] === '}') nested.pop();
    else if (tokens[k] === 'return' && !nested.includes(true) && ![';', '}', NEWLINE].includes(tokens[k + 1])) return true;
  }
  return false;
}

/**
 * PHP の関数が値を返すかを判定する
 *
 * 戻り値の型の宣言があればそれで判定する。なければ、本体に値付きの return か yield があるかで判定する。中の無名関数の return は数えない。
 *
 * @param {{tokens: string[], lines: number[]}} tokenized
 * @param {number} line 関数の宣言の行番号
 * @returns {boolean|null} 本体のない宣言や、判定できないときは null
 */
function hasPhpReturnValue({ tokens, lines }, line) {
  const first = lines.indexOf(line);
  if (first === -1) return null;
  const fn = tokens.indexOf('function', first);
  const open = fn === -1 ? -1 : tokens.indexOf('(', fn);
  const close = open === -1 ? -1 : findClosingIndex(tokens, open);
  if (close === -1) return null;
  let next = close + 1;
  let type = '';
  if (tokens[next] === ':') {
    for (next++; next < tokens.length && tokens[next] !== '{' && tokens[next] !== ';'; next++) type += tokens[next];
    return !PHP_VOID_TYPE.test(type.replace(/^\?/, ''));
  }
  if (tokens[next] !== '{') return null;
  const end = findClosingIndex(tokens, next);
  if (end === -1) return null;
  for (let k = next + 1; k < end; k++) {
    if (tokens[k] === 'function') {
      const body = tokens.indexOf('{', k);
      const bodyEnd = body === -1 ? -1 : findClosingIndex(tokens, body);
      if (bodyEnd === -1) return null;
      k = bodyEnd;
    } else if (tokens[k] === 'yield' || (tokens[k] === 'return' && tokens[k + 1] !== ';')) {
      return true;
    }
  }
  return false;
}

module.exports = { tokenize, hasReturnValue, hasPhpReturnValue };
