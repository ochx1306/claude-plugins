const path = require('path');
const { scanComments } = require('./scan');
const { loadSettings, classifyWord } = require('./settings');
const { tokenize, hasReturnValue, hasPhpReturnValue } = require('./returns');

const vocabulary = require(path.join(__dirname, '..', '..', 'vocabulary.json'));
const banned = vocabulary.banned.map((b) => ({ ...b, re: new RegExp(b.pattern) }));
const replacements = vocabulary.replacements.map((r) => ({ ...r, re: new RegExp(r.pattern) }));
const history = vocabulary.history.map((p) => new RegExp(p, 'i'));
const VOCABULARY_SCRIPT = path.join(__dirname, '..', 'vocabulary.js');

const JS_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'function', 'return', 'super']);
// 無名関数は名前がないため、名前のある宣言だけを対象にする
const PHP_FUNCTION = /^\s*(?:(?:abstract|final|public|protected|private|static|readonly)\s+)*function\s+&?([A-Za-z_\x80-\uffff][\w\x80-\uffff]*)\s*\(/;
const PHP_VARIABLE = /\$([A-Za-z_\x80-\uffff][\w\x80-\uffff]*)/;
const JS_FUNCTION = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*[<(]/;
// 関数の中のヘルパーまで拾うと誤検出が多いため、トップレベルの宣言だけを対象にする
// 即時実行の関数（= (() => や = (function）は値を作る式で、関数の宣言ではないため除く
const JS_ARROW = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?!\(\s*(?:async\s+)?(?:\(|function\b))(?:async\s+)?(?:function\b|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?=>)/;
// getter と setter は値のように使う名前なので、関数名の動詞を検査しない
const ACCESSOR = /^\s+(?:(?:public|private|protected|static|override|abstract)\s+)*(get|set)\s+[A-Za-z_$]/;
const JS_METHOD_WITH_MODIFIER = /^\s+(?:(?:public|private|protected|static|async|override|abstract|readonly|get|set)\s+)+\*?([A-Za-z_$][\w$]*)\s*[<(]/;
// 修飾子のないメソッドは関数呼び出しと区別しにくいため、シグネチャが 1 行で { で終わるものだけを対象にする
const JS_METHOD = /^\s+\*?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\([^)]*\)\s*(?::\s*[^{;=]+)?\{\s*$/;

const CODE_LIKE = [
  /;\s*$/,
  /^[{}()[\]]+;?$/,
  /^(?:const|let|var|return|if|for|while|function|import|export|new)\b.*[;({=]/,
  /^[A-Za-z_$][\w$.]*\(.*\)\s*;?$/,
];
const JAPANESE = /[ぁ-んァ-ヶ一-龠]/;
// 識別子や型として書いた部分。経緯の語と同じ綴りの英単語（`changed` など）を、文の言葉と取り違えないため
const CODE_SPANS = [
  /`[^`]*`/g,
  /\{[^{}]*\}/g,
  /[\w$]+(?:[-./:][\w$]+)+/g,
  /\b[a-z][a-z0-9]*[A-Z][\w$]*/g,
  /\b\w*_\w*/g,
];
const DIVIDER = [/^[-=*#/~_+]{3,}$/, /^[-=*#~]{2,}.*[-=*#~]{2,}$/];
// クラス名だけの括弧は、外すと指す先がわからなくなることがあるため対象にしない。半角の括弧は関数呼び出しと区別するため、直前が識別子のものを除く
const PAREN_REFERENCE = /(?:（|(?<![\w$])\()[\w$./\\-]*(?:\.(?:jsx?|mjs|cjs|tsx?|mts|cts|json|sql)|\(\))[）)]/;
// 内側から順に取り除くため、中に同じ種類の括弧を含まないものだけに合わせる
const BRACKETED = /「[^「」]*」|『[^『』]*』|（[^（）]*）/g;
const ALIGNED_TAG = /^@\w+.*\s{2,}\S/;
// 宣言ではなく文に型を伝える注釈。続けて並べる書き方があるため、1 行のものは孤立の検査から除く
const INLINE_ANNOTATION = /^@(?:var|type)\b/;
// 直後の宣言を説明しない docblock。単独で置く書き方のため、孤立・直後の空行・summary の有無の検査から除く
const STANDALONE_TAG = /^@(?:typedef|callback|import|file|fileoverview|overview|module|license|packageDocumentation)\b/;
const INHERIT_DOC = /@inheritdoc\b/i;
// docblock 以外のコメントの本文の行数の上限。コメントを最小限にする原則を、機械的に判定できる形にしたもの
const MAX_COMMENT_LINES = 3;

/**
 * 関数宣言を探す
 *
 * @param {string[]} lines
 * @param {Set<number>} stringLines 行頭が複数行の文字列の途中にある行。テストの中で文字列として書いたコードを宣言とみなさないため除く
 * @param {'php'|'ts'|'js'} [language]
 * @returns {{line: number, name: string, accessor: 'get'|'set'|null}[]}
 */
function findFunctions(lines, stringLines, language = 'js') {
  const php = language === 'php';
  const patterns = php ? [PHP_FUNCTION] : [JS_FUNCTION, JS_ARROW, JS_METHOD_WITH_MODIFIER, JS_METHOD];
  const found = [];
  lines.forEach((text, i) => {
    if (stringLines.has(i + 1)) return;
    for (const re of patterns) {
      const m = text.match(re);
      if (m && (php || !JS_KEYWORDS.has(m[1]))) {
        const accessor = php ? null : text.match(ACCESSOR);
        found.push({ line: i + 1, name: m[1], accessor: accessor ? accessor[1] : null });
        break;
      }
    }
  });
  return found;
}

/**
 * 関数宣言のすぐ上の行を探す
 *
 * デコレーターと PHP のアトリビュートは docblock と宣言の間に入るため読み飛ばす。
 *
 * @param {string[]} lines
 * @param {number} line 関数宣言の行番号
 * @returns {number} 該当する行がないときは 0
 */
function findLineAbove(lines, line) {
  let i = line - 2;
  while (i >= 0 && /^\s*(?:@\w|#\[)/.test(lines[i])) i--;
  return i + 1;
}

/**
 * 関数の引数の名前を一覧にする
 *
 * @param {string[]} lines
 * @param {number} line 関数宣言の行番号
 * @param {'php'|'ts'|'js'} [language]
 * @returns {string[]|null} 引数の括弧が見つからないときと、分割代入のように名前のない引数があるときは null。PHP の名前は $ を除く
 */
function listFunctionParams(lines, line, language = 'js') {
  if (language === 'php') {
    const signature = readPhpSignature(lines, line);
    return signature && signature.params.map((p) => p.name);
  }
  // 引数が複数行にわたるときのため、宣言行から 20 行までを対象にする
  const text = lines.slice(line - 1, line + 19).join('\n');
  const open = text.indexOf('(');
  const arrow = text.indexOf('=>');
  if (open === -1 || (arrow !== -1 && arrow < open)) return null;

  const parts = [];
  let current = '';
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if ('([{<'.includes(c)) {
      depth++;
      if (depth === 1) continue;
    } else if (')]}'.includes(c) || (c === '>' && text[i - 1] !== '=')) {
      depth--;
      if (depth === 0) {
        parts.push(current);
        break;
      }
    } else if (c === ',' && depth === 1) {
      parts.push(current);
      current = '';
      continue;
    }
    current += c;
  }

  const names = [];
  for (const part of parts) {
    const t = part.trim();
    if (t === '') continue;
    const m = t.replace(/^(?:(?:public|private|protected|readonly|override)\s+)+/, '').match(/^(?:\.\.\.)?([A-Za-z_$][\w$]*)/);
    if (!m) return null;
    names.push(m[1]);
  }
  return names;
}

/**
 * PHP の関数のシグネチャから、引数と戻り値の型の宣言を読み取る
 *
 * @param {string[]} lines
 * @param {number} line 関数宣言の行番号
 * @returns {{params: {name: string, type: string|null}[], returnType: string|null}|null} 引数の括弧が見つからないときと、名前のない引数があるときは null
 */
function readPhpSignature(lines, line) {
  // 引数が複数行にわたるときのため、宣言行から 20 行までを対象にする
  const text = lines.slice(line - 1, line + 19).join('\n');
  const open = text.indexOf('(', text.search(/\bfunction\b/));
  if (open === -1) return null;
  const parts = [];
  let current = '';
  let depth = 0;
  let quote = null;
  let close = -1;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') current += text[i++];
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if ('([{'.includes(c)) {
      depth++;
      if (depth === 1) continue;
    } else if (')]}'.includes(c)) {
      depth--;
      if (depth === 0) {
        parts.push(current);
        close = i;
        break;
      }
    } else if (c === ',' && depth === 1) {
      parts.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  if (close === -1) return null;

  const params = [];
  for (const part of parts) {
    const t = part.replace(/#\[[^\]]*\]/g, '').split('=')[0].trim();
    if (t === '') continue;
    const m = t.match(PHP_VARIABLE);
    if (!m) return null;
    const type = t.slice(0, m.index).replace(/^(?:(?:public|private|protected|readonly)\s+)+/, '').replace(/(?:&|\.\.\.|\s)+$/, '').trim();
    params.push({ name: m[1], type: type === '' ? null : type });
  }
  const returns = text.slice(close + 1).match(/^\s*:\s*([^{;]+?)\s*(?:[{;]|$)/);
  return { params, returnType: returns ? returns[1].trim() : null };
}

/**
 * PHPDoc のタグの本文の先頭から型を読み取る
 *
 * 型の中の空白（array<int, User> など）で区切らないよう、括弧の外の空白までを型とする。
 *
 * @param {string} rest タグ名の後の本文
 * @returns {string|null} 先頭が変数名か日本語なら null
 */
function readPhpDocType(rest) {
  if (rest === '' || /^(?:&|\.\.\.)?\$/.test(rest) || JAPANESE.test(rest[0])) return null;
  let depth = 0;
  let i = 0;
  for (; i < rest.length; i++) {
    const c = rest[i];
    if ('<([{'.includes(c)) depth++;
    else if ('>)]}'.includes(c)) depth--;
    else if (/\s/.test(c) && depth <= 0) break;
  }
  return rest.slice(0, i);
}

/**
 * PHP の型を、比較できる形に正規化する
 *
 * @param {string} type
 * @returns {string} 小文字にし、空白と先頭の \ を除き、?T を T|null にして、合併型の並びをそろえたもの
 */
function normalizePhpType(type) {
  const compact = type.replace(/\s+/g, '').toLowerCase();
  const nullable = compact.startsWith('?') ? `${compact.slice(1)}|null` : compact;
  return nullable.split('|').map((t) => t.replace(/^\\/, '')).sort().join('|');
}

/**
 * docblock の @param の名前を一覧にする
 *
 * @param {{lines: {text: string}[]}} block
 * @param {'php'|'ts'|'js'} [language]
 * @returns {string[]} options.name のような入れ子の @param は、先頭の名前にまとめる。PHP の名前は $ を除く
 */
function listDocParams(block, language = 'js') {
  const names = [];
  for (const { text } of block.lines) {
    if (!/^@param\b/.test(text)) continue;
    if (language === 'php') {
      const m = text.match(PHP_VARIABLE);
      if (m && !names.includes(m[1])) names.push(m[1]);
      continue;
    }
    let rest = text.slice('@param'.length).trim();
    if (rest.startsWith('{')) rest = rest.slice(findClosingBrace(rest) + 1).trim();
    const m = rest.match(/^\[?(?:\.\.\.)?([A-Za-z_$][\w$]*)/);
    if (m && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

/**
 * 先頭の { に対応する } を探す
 *
 * @param {string} text { で始まる文字列
 * @returns {number} 見つからないときは文字列の末尾の位置
 */
function findClosingBrace(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth === 0) return i;
  }
  return text.length - 1;
}

/**
 * docblock がファイル全体の説明かを判定する
 *
 * @param {string[]} lines
 * @param {number} start docblock の開始行の行番号
 * @returns {boolean} docblock より前に空行・<?php・'use strict'・行コメントしかなければ true
 */
function isFileHeader(lines, start) {
  return lines.slice(0, start - 1).every((l) => /^\s*(?:<\?php\s*$|\/\/|#(?!\[)|['"]use strict['"];?\s*$|$)/.test(l));
}

/**
 * 関数の docblock の有無と、docblock と関数の対応を検査する
 *
 * @param {string[]} lines
 * @param {Set<number>} stringLines 行頭が複数行の文字列の途中にある行
 * @param {Map<number, object>} docByEnd docblock の最終行の行番号から docblock への対応
 * @param {(line: number) => boolean} isAdded
 * @param {(line: number) => boolean} isChanged 追加された行と、削除された箇所の前後の行なら true
 * @param {object} settings loadSettings の戻り値
 * @param {() => {tokens: string[], lines: number[]}|null} getTokens 値を返すかの判定に使うトークン列を返す
 * @returns {{line: number, rule: string, message: string}[]}
 */
function checkFunctions(lines, stringLines, docByEnd, isAdded, isChanged, settings, getTokens) {
  const findings = [];
  const php = settings.language === 'php';
  for (const fn of findFunctions(lines, stringLines, settings.language)) {
    const above = findLineAbove(lines, fn.line);
    const doc = docByEnd.get(above);
    // 関数の間に別の関数を入れると、もとの関数の宣言行は変わらず、すぐ上の行だけが追加された行になる
    const touched = isChanged(fn.line) || isChanged(above) || (doc && doc.lines.some((l) => isChanged(l.line)));
    if (!touched) continue;

    const word = extractFirstWord(fn.name);
    // PHP の __ で始まるメソッドは、言語が名前を決めているため名前を検査しない
    const special = fn.name === 'constructor' || (php && fn.name.startsWith('__'));
    const named = fn.accessor === null && !special && word !== '';
    const entry = named ? classifyWord(word, settings.words) : null;
    if (settings.names && named && entry === null) {
      findings.push({
        line: fn.line,
        rule: 'unknown-word',
        message: `${fn.name} の先頭の語「${word}」が語彙表にない。語彙表の語を使った名前に変えるか、語彙表への追加をユーザーに提案する。動詞なら述語と組にし、名詞なら述語は返すになる。承認されたら node "${VOCABULARY_SCRIPT}" add verb ${word} <述語> か add noun ${word} で追加する`,
      });
    }

    if (!doc) {
      let l = above;
      while (l > 0 && lines[l - 1].trim() === '') l--;
      // 空行をはさんだ docblock は checkDetached が報告する
      if (!docByEnd.has(l)) findings.push({ line: fn.line, rule: 'missing-docblock', message: `${fn.name} に docblock がない` });
      continue;
    }

    const documented = listDocParams(doc, settings.language);
    const actual = listFunctionParams(lines, fn.line, settings.language);
    if (actual !== null && !doc.lines.some((l) => INHERIT_DOC.test(l.text))) {
      if (documented.some((name) => !actual.includes(name))) {
        findings.push({
          line: fn.line,
          rule: 'docblock-mismatch',
          message: `docblock の @param（${documented.join(', ')}）が ${fn.name} の引数（${actual.join(', ') || 'なし'}）と合わない。別の関数の docblock か、引数名の変更や綴りの違いかを確認する`,
        });
        continue;
      }
      // params が any の言語では、@param を 1 つも書いていない docblock は書き方の方針の問題なので、突き合わせない
      if (settings.params === 'all' || documented.length > 0) findings.push(...checkParamList(fn, documented, actual));
    }
    findings.push(...(php ? checkPhpTagTypes(fn, doc, readPhpSignature(lines, fn.line), settings) : checkTagTypes(fn, doc, settings)));
    if (settings.returns === 'value' && fn.accessor !== 'set' && !special) {
      const tokens = getTokens();
      const returns = tokens === null ? null : (php ? hasPhpReturnValue : hasReturnValue)(tokens, fn.line);
      const documentedReturns = doc.lines.some((l) => /^@returns?\b/.test(l.text));
      if (returns === true && !documentedReturns) {
        findings.push({ line: fn.line, rule: 'returns-missing', message: `${fn.name} は値を返すが、@returns がない` });
      } else if (returns === false && documentedReturns && !(php && isPhpVoidReturn(doc))) {
        findings.push({ line: fn.line, rule: 'returns-unneeded', message: `${fn.name} は値を返さないため、@returns を書かない` });
      }
    }

    const summary = trimBlockLines(doc.lines).find((l) => l.text !== '');
    if (!summary || summary.text.startsWith('@')) continue;
    const used = summary.text.replace(/。$/, '').match(buildPredicateRegExp(settings.words));
    // 語彙表の述語は関数名の語と組で決まるため、関数名を検査する言語でだけ述語を決める
    const expected = entry && settings.names ? entry.predicates : undefined;
    if (used && expected && !expected.includes(used[1])) {
      findings.push({
        line: fn.line,
        rule: 'predicate-mismatch',
        message: `${fn.name} の述語は「${expected.join('」か「')}」だが、summary の述語は「${used[1]}」。別の関数の docblock になっていないか確認する`,
      });
      continue;
    }
    // @param と接頭辞で判定できないずれと、宣言を変えたときの docblock の書き直し漏れを、AI に確認させる
    if (isAdded(fn.line) && !doc.lines.some((l) => isAdded(l.line))) {
      findings.push({
        line: fn.line,
        rule: 'docblock-review',
        message: `docblock は変更されていないが、宣言が変わった。関数名 ${fn.name} と summary「${summary.text}」が合っているか確認する`,
      });
    }
  }
  return findings;
}

/**
 * タグの型の書き方を検査する
 *
 * @param {{line: number, name: string}} fn
 * @param {{lines: {text: string}[]}} doc
 * @param {{language: string, types: string}} settings
 * @returns {{line: number, rule: string, message: string}[]}
 */
function checkTagTypes(fn, doc, settings) {
  const tags = doc.lines.filter((l) => /^@(?:param|returns?)\b/.test(l.text));
  const typed = (l) => /^@\w+\s+\{/.test(l.text);
  if (settings.types === 'forbidden' && tags.some(typed)) {
    return [{ line: fn.line, rule: 'tag-type', message: `${fn.name} の @param か @returns に型がある。${settings.language.toUpperCase()} では型をシグネチャに書き、タグに書かない` }];
  }
  if (settings.types === 'required' && tags.some((l) => !typed(l))) {
    return [{ line: fn.line, rule: 'tag-type', message: `${fn.name} の @param か @returns に型がない。${settings.language.toUpperCase()} ではタグに {型} を書く` }];
  }
  return [];
}

/**
 * PHP の @param と @return の型の書き方を検査する
 *
 * native では、宣言のない引数と戻り値には型を求め、宣言と同じ型は重ねて書かせない。宣言より詳しい型は認める。
 *
 * @param {{line: number, name: string}} fn
 * @param {{lines: {text: string}[]}} doc
 * @param {{params: {name: string, type: string|null}[], returnType: string|null}|null} signature
 * @param {{types: string}} settings
 * @returns {{line: number, rule: string, message: string}[]}
 */
function checkPhpTagTypes(fn, doc, signature, settings) {
  const findings = [];
  const add = (message) => findings.push({ line: fn.line, rule: 'tag-type', message });
  for (const { text } of doc.lines) {
    const tag = text.match(/^@(param|returns?)\b\s*(.*)$/);
    if (!tag) continue;
    const docType = readPhpDocType(tag[2]);
    const label = tag[1] === 'param' ? `@param ${(tag[2].match(PHP_VARIABLE) || ['$?'])[0]}` : '@return';
    if (settings.types === 'forbidden' && docType !== null) add(`${fn.name} の ${label} に型がある。PHP では型をシグネチャに書き、タグに書かない`);
    if (settings.types === 'required' && docType === null) add(`${fn.name} の ${label} に型がない`);
    if (settings.types !== 'native' || signature === null) continue;
    const name = tag[1] === 'param' ? (tag[2].match(PHP_VARIABLE) || [])[1] : null;
    if (tag[1] === 'param' && name === undefined) continue;
    const native = name === null ? signature.returnType : (signature.params.find((p) => p.name === name) || {}).type;
    if (native === undefined) continue;
    if (native === null && docType === null) add(`${fn.name} の ${label} に型がない。宣言がないため、タグに型を書く`);
    if (native !== null && docType !== null && normalizePhpType(native) === normalizePhpType(docType)) {
      add(`${fn.name} の ${label} の型 ${docType} が宣言と同じ。宣言より詳しい型でなければ、タグに書かない`);
    }
  }
  return findings;
}

/**
 * PHP の docblock の @return の型が void かを判定する
 *
 * 戻り値の型を宣言していない PHP では、@return void が値を返さないことを示す唯一の情報になるため、書いてよい。
 *
 * @param {{lines: {text: string}[]}} doc
 * @returns {boolean}
 */
function isPhpVoidReturn(doc) {
  return doc.lines.some((l) => /^@return\s+\\?void\b/i.test(l.text));
}

/**
 * docblock が @var だけかを判定する
 *
 * @param {{text: string}[]} inner trimBlockLines の戻り値
 * @returns {boolean}
 */
function isVarOnly(inner) {
  const texts = inner.map((l) => l.text).filter((t) => t !== '');
  return texts.length === 1 && /^@var\b/.test(texts[0]);
}

/**
 * 語彙表の述語を一覧にする
 *
 * 三人称単数の動詞の名前に使う判定すると、名詞の名前に使う返すも含める。
 *
 * @param {Map<string, {senses: {predicate: string}[]}>} words
 * @returns {string[]} 重複のない述語
 */
function listPredicates(words) {
  return [...new Set([...[...words.values()].flatMap((w) => w.senses.map((sense) => sense.predicate)), '判定する', '返す'])];
}

/**
 * 語彙表の述語で終わる文に合う正規表現を組み立てる
 *
 * @param {Map<string, {senses: {predicate: string}[]}>} words
 * @returns {RegExp} 1 つ目のグループが述語
 */
function buildPredicateRegExp(words) {
  const predicates = listPredicates(words).sort((a, b) => b.length - a.length);
  return new RegExp(`(${predicates.join('|')})$`);
}

/**
 * 引数に対する @param の不足と順序を検査する
 *
 * @param {{line: number, name: string}} fn
 * @param {string[]} documented すべて引数にある @param の名前
 * @param {string[]} actual 引数の名前。TS の this 引数は実行時の引数ではないため対象にしない
 * @returns {{line: number, rule: string, message: string}[]}
 */
function checkParamList(fn, documented, actual) {
  const params = actual.filter((name) => name !== 'this');
  const missing = params.filter((name) => !documented.includes(name));
  if (missing.length > 0) {
    return [{ line: fn.line, rule: 'param-missing', message: `${fn.name} の引数（${missing.join(', ')}）に @param がない` }];
  }
  if (documented.join('\0') !== params.join('\0')) {
    return [{ line: fn.line, rule: 'param-order', message: `@param の順序（${documented.join(', ')}）が ${fn.name} の引数（${params.join(', ')}）と違う` }];
  }
  return [];
}

/**
 * 関数名の先頭の語を抜き出す
 *
 * @param {string} name camelCase か snake_case の関数名
 * @returns {string} 小文字で始まらない名前は空文字列
 */
function extractFirstWord(name) {
  const m = name.match(/^_*([a-z]+)(?=[A-Z0-9_]|$)/);
  return m ? m[1] : '';
}

/**
 * コメントだけの行を探す
 *
 * @param {string[]} lines
 * @param {{line: number, column: number}[]} lineComments
 * @param {{start: number, end: number, column: number, endColumn: number, isDoc: boolean}[]} blocks
 * @returns {Set<number>} docblock の行は含まない
 */
function findCommentOnlyLines(lines, lineComments, blocks) {
  const result = new Set();
  for (const c of lineComments) {
    if (lines[c.line - 1].slice(0, c.column).trim() === '') result.add(c.line);
  }
  for (const b of blocks) {
    const alone = lines[b.start - 1].slice(0, b.column).trim() === '' && lines[b.end - 1].slice(b.endColumn).trim() === '';
    if (b.isDoc || !alone) continue;
    for (let l = b.start; l <= b.end; l++) result.add(l);
  }
  return result;
}

/**
 * docblock が単独で置くものかを判定する
 *
 * @param {{lines: {text: string}[]}} block
 * @returns {boolean}
 */
function isStandalone(block) {
  return block.lines.some((l) => STANDALONE_TAG.test(l.text));
}

/**
 * 孤立した docblock と、直後に空行がある docblock を検査する
 *
 * @param {string[]} lines
 * @param {{start: number, end: number, lines: {text: string}[]}[]} docs
 * @param {Set<number>} commentOnly コメントだけの行の行番号
 * @param {(line: number) => boolean} isChanged 追加された行と、削除された箇所の前後の行なら true
 * @returns {{line: number, rule: string, message: string}[]}
 */
function checkPlacement(lines, docs, commentOnly, isChanged) {
  const findings = [];
  const docByStart = new Map(docs.map((b) => [b.start, b]));
  const isInline = (b) => b.start === b.end && INLINE_ANNOTATION.test(b.lines[0].text);

  for (const b of docs) {
    // /** ... */ foo() のように同じ行にコードが続くものは、判定から除く
    if (!lines[b.end - 1].trim().endsWith('*/') || isFileHeader(lines, b.start)) continue;

    let next = b.end + 1;
    while (next <= lines.length && lines[next - 1].trim() === '') next++;
    let code = next;
    while (code <= lines.length && (lines[code - 1].trim() === '' || commentOnly.has(code))) code++;

    let touched = false;
    for (let l = b.start; l <= Math.min(code, lines.length); l++) touched = touched || isChanged(l);
    if (!touched) continue;

    if (isStandalone(b)) continue;
    let orphanReason = null;
    if (!isInline(b)) {
      const following = docByStart.get(code);
      if (code > lines.length) orphanReason = 'ファイルの終わり';
      else if (following && !isInline(following)) orphanReason = '別の docblock';
      else if (lines[code - 1].trim().startsWith('}')) orphanReason = '閉じ括弧';
    }
    if (orphanReason) {
      const summary = b.lines.find((l) => l.text !== '');
      findings.push({
        line: b.start,
        rule: 'docblock-orphan',
        message: `孤立した docblock（直後が${orphanReason}）:「${summary ? summary.text : ''}」。関数の間に別の関数を入れたか、関数を消して docblock だけ残した可能性がある`,
      });
    } else if (next !== b.end + 1 && next <= lines.length) {
      findings.push({ line: b.end, rule: 'docblock-detached', message: 'docblock の直後に空行がある。説明する宣言の直上に置く' });
    }
  }
  return findings;
}

/**
 * docblock の行から、開始行と終了行の空の部分を取り除く
 *
 * @param {{line: number, text: string}[]} blockLines
 * @returns {{line: number, text: string}[]}
 */
function trimBlockLines(blockLines) {
  const lines = [...blockLines];
  if (lines.length > 1 && lines[0].text === '') lines.shift();
  if (lines.length > 1 && lines[lines.length - 1].text === '') lines.pop();
  return lines;
}

/**
 * docblock のかたまりの間の空行を検査する
 *
 * @param {{line: number, text: string}[]} lines trimBlockLines の戻り値
 * @returns {{line: number, rule: string, message: string}[]}
 */
function checkDocblockLayout(lines) {
  const findings = [];
  let blankRun = 0;
  let inTags = false;
  let summaryLength = 0;
  let summaryDone = false;

  lines.forEach((l, i) => {
    if (l.text === '') {
      blankRun++;
      if (blankRun === 2) findings.push({ line: l.line, rule: 'docblock-blank-line', message: '空行が 2 行以上続いている。かたまりの間は 1 行にする' });
      if (summaryLength > 0) summaryDone = true;
      return;
    }
    const isTag = l.text.startsWith('@');
    if (isTag && !inTags) {
      inTags = true;
      if (i > 0 && blankRun === 0) {
        findings.push({ line: l.line, rule: 'docblock-blank-line', message: 'タグの前に空行を 1 行入れる' });
      }
    }
    if (!isTag && !inTags && !summaryDone) summaryLength++;
    blankRun = 0;
  });

  if (summaryLength > 1) {
    findings.push({
      line: lines[0].line,
      rule: 'summary-lines',
      message: 'summary は 1 行で書き、詳細との間に空行を 1 行入れる',
    });
  }
  return findings;
}

/**
 * 括弧とその中身を取り除く
 *
 * 「文末の「。」」のように、括弧の中で句点に言及した summary を 2 文とみなさないために使う。
 *
 * @param {string} text
 * @returns {string}
 */
function stripBrackets(text) {
  let current = text;
  for (let previous = null; previous !== current; ) {
    previous = current;
    current = current.replace(BRACKETED, '');
  }
  return current;
}

/**
 * summary の書式と述語を検査する
 *
 * @param {{line: number, text: string}} summary
 * @param {boolean} isFunction 関数の docblock なら true。語彙表は関数の述語のため、ほかの docblock では述語を検査しない
 * @param {Map<string, {senses: {predicate: string}[]}>} words
 * @returns {{line: number, rule: string, message: string}[]}
 */
function checkSummary(summary, isFunction, words) {
  const findings = [];
  const text = summary.text;
  const add = (rule, message) => findings.push({ line: summary.line, rule, message });

  if (text.endsWith('。')) add('summary-period', 'summary の文末に「。」をつけない');
  if (stripBrackets(text).slice(0, -1).includes('。')) add('summary-sentences', 'summary は 1 文で書く。補足は行を分け、空行の後に詳細として書く');
  const body = text.replace(/。$/, '');
  if (/(です|ます|でした|ません)$/.test(body)) {
    add('summary-style', '常体で書く');
  } else if (isFunction && ![...banned, ...replacements].some((b) => b.re.test(body)) && !buildPredicateRegExp(words).test(body)) {
    add('summary-predicate', `述語が語彙表にない（文末: 「${body.slice(-8)}」）。語彙表: ${listPredicates(words).join(' / ')}`);
  }
  return findings;
}

/**
 * 識別子や型として書いた部分を空白に置き換える
 *
 * @param {string} text
 * @returns {string}
 */
function maskCodeSpans(text) {
  return CODE_SPANS.reduce((masked, re) => masked.replace(re, (span) => ' '.repeat(span.length)), text);
}

/**
 * コメント本文の語彙・経緯語・括弧の参照・TODO・コメントアウトされたコード・区切り線・タグのそろえを検査する
 *
 * @param {{line: number, text: string}} comment
 * @param {boolean} isDoc docblock の行なら true。docblock はコード例を含むため、コードと区切り線の検査をしない
 * @returns {{line: number, rule: string, message: string}[]}
 */
function checkCommentText(comment, isDoc) {
  const findings = [];
  const { line, text } = comment;
  const add = (rule, message) => findings.push({ line, rule, message });

  for (const b of banned) {
    if (b.re.test(text)) add('banned-word', `「${b.pattern}」は使わない（${b.reason}）`);
  }
  for (const r of replacements) {
    if (r.re.test(text)) add('replace-word', `「${r.label || r.pattern}」は「${r.suggest}」にする（${r.reason}）`);
  }
  const prose = maskCodeSpans(text);
  const hit = history.find((re) => re.test(prose));
  if (hit) {
    add('history', `変更経緯を書いていないか確認する（「${prose.match(hit)[0]}」）。経緯はコミットメッセージや PR 説明に書く`);
  }
  if (PAREN_REFERENCE.test(text)) {
    add('paren-reference', `括弧でパスやメソッド名を添えない（「${text.match(PAREN_REFERENCE)[0]}」）。移動するとコメントだけが古くなる。括弧を外すと指す先がわからなくなるものは残す`);
  }
  if (isDoc && ALIGNED_TAG.test(text)) {
    add('aligned-tag', 'タグの型や名前を空白で縦にそろえない。区切りは半角スペース 1 つにする');
  }
  // 本文中で TODO などの単語を使っているコメントを除くため、先頭にあるものだけを対象にする
  if (/^(TODO|FIXME|XXX)\b/.test(text) &&!/(#\d+|[A-Z][A-Z0-9]+-\d+)/.test(text)) {
    add('todo-ticket', 'TODO にチケット番号がない');
  }
  if (!isDoc && !JAPANESE.test(text) && CODE_LIKE.some((re) => re.test(text))) {
    add('commented-code', 'コメントアウトされたコードに見える。不要なら削除する');
  }
  if (!isDoc && DIVIDER.some((re) => re.test(text))) {
    add('divider', '区切り線や見出しだけのコメントは書かない');
  }
  return findings;
}

/**
 * docblock 以外のコメントの行数を検査する
 *
 * 続いた行コメントは 1 つのコメントとして数える。本文のない行は数えないため、記号だけの行の書き方で結果は変わらない。
 * ファイルの先頭のコメントは、ファイルの使い方の説明に使うため対象にしない。
 *
 * @param {string[]} lines
 * @param {{line: number, column: number, text: string}[]} lineComments
 * @param {{start: number, end: number, isDoc: boolean, lines: {line: number, text: string}[]}[]} blocks
 * @param {Set<number>} commentOnly コメントだけの行の行番号
 * @param {(line: number) => boolean} isAdded
 * @returns {{line: number, rule: string, message: string}[]}
 */
function checkCommentLength(lines, lineComments, blocks, commentOnly, isAdded) {
  const docLines = new Set(blocks.filter((b) => b.isDoc).flatMap((b) => b.lines.map((l) => l.line)));
  const firstCode = lines.findIndex((text, i) => {
    const line = i + 1;
    if (commentOnly.has(line) || docLines.has(line)) return false;
    return !/^\s*(?:#!.*|['"]use strict['"];?\s*)?$/.test(text);
  }) + 1;
  const isHeader = (end) => firstCode === 0 || end < firstCode;

  const comments = [];
  let run = null;
  for (const c of lineComments) {
    if (!commentOnly.has(c.line)) continue;
    if (run && c.line === run.end + 1) {
      run.end = c.line;
      run.lines.push(c);
    } else {
      run = { start: c.line, end: c.line, lines: [c] };
      comments.push(run);
    }
  }
  comments.push(...blocks.filter((b) => !b.isDoc));

  const findings = [];
  for (const c of comments) {
    const count = c.lines.filter((l) => l.text !== '').length;
    if (count <= MAX_COMMENT_LINES || isHeader(c.end) || !c.lines.some((l) => isAdded(l.line))) continue;
    findings.push({ line: c.start, rule: 'long-comment', message: `コメントが ${count} 行ある。コードを読んでもわからないことだけを、1〜2 文に絞る` });
  }
  return findings;
}

/**
 * 追加された行のコメントを検査する
 *
 * @param {string} source
 * @param {Set<number>|null} added 追加された行番号。null ならすべての行を対象にする
 * @param {Set<number>} [nearDeletion] 削除された箇所の前後の行番号。関数と docblock の結び付きの検査だけで対象にする
 * @param {object} [settings] loadSettings の戻り値。省略すると JS の既定値を使う
 * @returns {{line: number, rule: string, message: string}[]} 行番号の順
 */
function checkSource(source, added, nearDeletion = new Set(), settings = loadSettings()) {
  const isAdded = (line) => added === null || added.has(line);
  const isChanged = (line) => isAdded(line) || nearDeletion.has(line);
  const lines = source.split(/\r?\n/);
  const { lineComments, blocks, stringLines } = scanComments(source, settings.language);
  const findings = [];
  if (settings.error) findings.push({ line: 1, rule: 'settings', message: `${settings.error}ため、既定の設定で検査した` });
  let tokens;
  const getTokens = () => {
    if (tokens === undefined) tokens = tokenize(source, settings.jsx, settings.language);
    return tokens;
  };

  const docs = blocks.filter((b) => b.isDoc);
  const functionDocEnds = new Set(findFunctions(lines, stringLines, settings.language).map((fn) => findLineAbove(lines, fn.line)));
  findings.push(...checkFunctions(lines, stringLines, new Map(docs.map((b) => [b.end, b])), isAdded, isChanged, settings, getTokens));
  const commentOnly = findCommentOnlyLines(lines, lineComments, blocks);
  findings.push(...checkPlacement(lines, docs, commentOnly, isChanged));
  findings.push(...checkCommentLength(lines, lineComments, blocks, commentOnly, isAdded));

  for (const c of lineComments) {
    if (isAdded(c.line)) findings.push(...checkCommentText(c, false));
  }

  for (const b of blocks) {
    if (!b.lines.some((l) => isAdded(l.line))) continue;
    for (const l of b.lines) {
      if (isAdded(l.line) && l.text !== '') findings.push(...checkCommentText(l, b.isDoc));
    }
    if (!b.isDoc) continue;
    const inner = trimBlockLines(b.lines);
    if (settings.language === 'php' && isVarOnly(inner)) {
      if (settings.varDocblock === 'one-line' && b.start !== b.end) {
        findings.push({ line: b.start, rule: 'var-one-line', message: '@var だけの docblock は、1 行の /** @var 型 説明 */ にする' });
      }
      continue;
    }
    if (b.start === b.end && INLINE_ANNOTATION.test(inner[0].text)) continue;
    const summary = inner.find((l) => l.text !== '');
    if (!summary || summary.text.startsWith('@')) {
      // @inheritdoc は説明を親から引き継ぐ書き方のため、summary を求めない
      if (isStandalone(b) || b.lines.some((l) => INHERIT_DOC.test(l.text))) continue;
      findings.push({ line: b.start, rule: 'summary-missing', message: 'docblock に summary がない' });
      continue;
    }
    findings.push(...checkSummary(summary, functionDocEnds.has(b.end), settings.words), ...checkDocblockLayout(inner));
  }

  return findings.sort((a, b) => a.line - b.line);
}

module.exports = { checkSource, findFunctions, findLineAbove, extractFirstWord, trimBlockLines };
