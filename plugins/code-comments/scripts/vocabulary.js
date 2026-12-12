#!/usr/bin/env node
// 使い方:
//   node vocabulary.js show [ファイル]
//     ファイルに適用する docblock の設定と、関数名の語の語彙表を表示する。ファイルを省略すると JS の既定値を表示する
//   node vocabulary.js add verb <動詞> <述語> <補足>
//   node vocabulary.js add noun <名詞>
//     ユーザーが承認した語を、~/.claude/ochx1306/code-comments/vocabulary.json に追加する。語彙表にある動詞なら、意味の違う述語として加える
//   node vocabulary.js stats [ディレクトリ]
//     git が追跡している JS・TS のファイルから、関数名の先頭の語と docblock の述語の組を集計する
//   node vocabulary.js verify
//     語彙表のすべての動詞の述語が、語の決まりに当たらないことを確かめる。語彙表か語の決まりを変えたときに実行する
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { USER_VOCABULARY_PATH, loadSettings, loadVocabulary, classifyWord } = require('./lib/settings');
const { SOURCE_PATHSPECS, scanComments } = require('./lib/scan');
const { findFunctions, findLineAbove, extractFirstWord, trimBlockLines } = require('./lib/checks');
const { getLanguage } = require('./lib/settings');
const vocabulary = require('../vocabulary.json');

const WORD = /^[a-z]+$/;
// 述語は「作成する」「切り替える」のような、ウ段のひらがなで終わる動詞の終止形にする。接頭辞の付いた動詞だけは「名詞を動詞」の句にできる
const PREDICATE = /^(?:[^を\s]+を)?[\p{sc=Han}\p{sc=Katakana}\p{sc=Hiragana}ー]*[うくぐすずつぬぶむる]$/u;
// 動詞の表にある動詞にこれらが付いた語（unescape など）は、1 語の述語で表しにくいため句を認める
const PREFIXES = ['un', 'de', 're', 'dis', 'in', 'mis', 'pre'];
const KIND_LABELS = { verb: '動詞', noun: '名詞', 'third-person': '三人称単数' };

/**
 * ファイルに適用する設定と語彙表を表示する
 *
 * @param {string|undefined} file
 * @returns {number} 終了コード
 */
function show(file) {
  const { words, error, ...rules } = loadSettings(file && path.resolve(file));
  console.log(JSON.stringify({ ...rules, error }, null, 2));
  const sorted = [...words].sort(([a], [b]) => a.localeCompare(b));
  const source = (s) => (s === 'user' ? '、ユーザーが追加' : '');
  console.log('\n動詞 → 述語（補足）');
  for (const [word, entry] of sorted.filter(([, e]) => e.kind === 'verb')) {
    for (const sense of entry.senses) console.log(`${word} → ${sense.predicate}（${sense.note}${source(sense.source)}）`);
  }
  console.log('\n名詞（述語は返す）');
  for (const [word, entry] of sorted.filter(([, e]) => e.kind === 'noun')) console.log(`${word}${source(entry.senses[0].source).replace('、', '（')}${entry.senses[0].source === 'user' ? '）' : ''}`);
  console.log('動詞の三人称単数（creates など）は、述語を判定するにする');
  return error ? 1 : 0;
}

/**
 * 動詞が「接頭辞 + 動詞の表にある動詞」でできているかを判定する
 *
 * @param {string} verb
 * @param {Map<string, {kind: string}>} words
 * @returns {boolean}
 */
function hasVerbPrefix(verb, words) {
  return PREFIXES.some((p) => verb.startsWith(p) && words.has(verb.slice(p.length)) && words.get(verb.slice(p.length)).kind === 'verb');
}

/**
 * 動詞の述語と補足を検査する
 *
 * @param {string} verb
 * @param {string|undefined} predicate
 * @param {string|undefined} note
 * @param {Map<string, {kind: string, senses: {predicate: string, note: string}[]}>} words
 * @returns {string|null} 問題がなければ null
 */
function checkVerb(verb, predicate, note, words) {
  if (!predicate || !PREDICATE.test(predicate)) return '述語は「作成する」「返す」のような動詞の終止形にする';
  if (predicate.includes('を') && !hasVerbPrefix(verb, words)) {
    return '「名詞を動詞」の句は、接頭辞と動詞の表にある動詞でできた動詞（unescape など）だけに使える';
  }
  if (!note || note.trim() === '') return '補足を書く。同じ述語のほかの動詞や、同じ動詞のほかの述語と区別できる説明にする';
  const conflict = findConflict(predicate);
  if (conflict) return `「${predicate}」は${conflict}に当たるため、述語にできない`;
  for (const [word, entry] of words) {
    if (entry.kind !== 'verb') continue;
    const same = entry.senses.find((s) => s.predicate === predicate && s.note === note);
    if (same) return `述語と補足の組（${predicate}、${note}）が ${word} と重なる。補足で区別する`;
  }
  if (words.has(verb) && words.get(verb).kind !== 'verb') return `${verb} は名詞として語彙表にある`;
  return null;
}

/**
 * ユーザーが承認した語を、ユーザーの語彙表に追加する
 *
 * @param {string|undefined} kind verb か noun
 * @param {string|undefined} word
 * @param {string|undefined} predicate 動詞のときの述語
 * @param {string|undefined} note 動詞のときの補足
 * @returns {number} 終了コード
 */
function add(kind, word, predicate, note) {
  if (!['verb', 'noun'].includes(kind)) {
    console.error('add verb <動詞> <述語> <補足> か add noun <名詞> にする');
    return 2;
  }
  if (!word || !WORD.test(word)) {
    console.error('語は英小文字だけにする（関数名の先頭の語）');
    return 2;
  }
  const { words, error } = loadVocabulary();
  if (error) {
    console.error(error);
    return 2;
  }
  const problem = kind === 'verb' ? checkVerb(word, predicate, note, words) : words.has(word) && `${word} はすでに語彙表にある`;
  if (problem) {
    console.error(problem);
    return 1;
  }
  const user = fs.existsSync(USER_VOCABULARY_PATH) ? JSON.parse(fs.readFileSync(USER_VOCABULARY_PATH, 'utf8')) : {};
  if (kind === 'verb') user.verbs = { ...user.verbs, [word]: [...((user.verbs || {})[word] || []), { predicate, note }] };
  else user.nouns = [...(user.nouns || []), word];
  fs.mkdirSync(path.dirname(USER_VOCABULARY_PATH), { recursive: true });
  fs.writeFileSync(USER_VOCABULARY_PATH, `${JSON.stringify(user, null, 2)}\n`);
  console.log(`${KIND_LABELS[kind]}の ${word}${kind === 'verb' ? ` → ${predicate}（${note}）` : ''} を ${USER_VOCABULARY_PATH} に追加した`);
  return 0;
}

/**
 * summary の末尾の述語を抜き出す
 *
 * @param {string} summary
 * @returns {string} 最後の助詞か読点より後ろの部分
 */
function extractLastPredicate(summary) {
  return summary.replace(/。$/, '').split(/[をにでがはとか、]/).pop();
}

/**
 * 述語が当たる語の決まりを探す
 *
 * 語彙表の述語で書いた summary が、禁止語や置き換えの検査に当たらないようにするため、語彙表の述語は語の決まりに当たってはならない。
 *
 * @param {string} predicate
 * @returns {string|null} 当たる語の決まりの説明。当たらなければ null
 */
function findConflict(predicate) {
  const rule = [...vocabulary.banned, ...vocabulary.replacements].find((r) => new RegExp(r.pattern).test(`〜を${predicate}`));
  return rule ? `語の決まり（${rule.label || rule.pattern}: ${rule.reason}）` : null;
}

/**
 * 語彙表のすべての動詞の述語が、語の決まりに当たらないことを検証する
 *
 * @returns {number} 終了コード
 */
function verifyVocabulary() {
  let count = 0;
  for (const [word, entry] of loadVocabulary().words) {
    if (entry.kind !== 'verb') continue;
    for (const { predicate } of entry.senses) {
      const conflict = findConflict(predicate);
      if (!conflict) continue;
      console.log(`${word} の述語「${predicate}」が${conflict}に当たる`);
      count++;
    }
  }
  console.log(`述語と語の決まりの衝突: ${count} 件`);
  return count > 0 ? 1 : 0;
}

/**
 * 関数名の先頭の語と docblock の述語の組を集計して、Markdown の表で表示する
 *
 * @param {string} dir
 * @returns {number} 終了コード
 */
function showStats(dir) {
  const files = execFileSync('git', ['ls-files', '-z', '--', ...SOURCE_PATHSPECS], { cwd: dir, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const loaded = loadVocabulary();
  const pairs = new Map();
  for (const name of files) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    const lines = source.split(/\r?\n/);
    const language = getLanguage(name);
    const { blocks, stringLines } = scanComments(source, language);
    const docByEnd = new Map(blocks.filter((b) => b.isDoc).map((b) => [b.end, b]));
    for (const fn of findFunctions(lines, stringLines, language)) {
      const word = extractFirstWord(fn.name);
      if (word === '' || fn.accessor !== null || fn.name === 'constructor' || fn.name.startsWith('__')) continue;
      const doc = docByEnd.get(findLineAbove(lines, fn.line));
      const summary = doc && trimBlockLines(doc.lines).find((l) => l.text !== '' && !l.text.startsWith('@'));
      const known = classifyWord(word, loaded.words);
      const predicate = summary ? extractLastPredicate(summary.text) : '（docblock なし）';
      const status = !known ? 'なし' : `${KIND_LABELS[known.kind]}、${known.predicates.includes(predicate) ? '一致' : `違う（${known.predicates.join('・')}）`}`;
      const key = `${word}\0${predicate}\0${status}`;
      const entry = pairs.get(key) || { count: 0, examples: [] };
      entry.count++;
      if (entry.examples.length < 3 && !entry.examples.includes(fn.name)) entry.examples.push(fn.name);
      pairs.set(key, entry);
    }
  }
  console.log('| 語 | 述語 | 件数 | 語彙表 | 例 |\n|---|---|---|---|---|');
  const rows = [...pairs].sort(([a, x], [b, y]) => a.split('\0')[0].localeCompare(b.split('\0')[0]) || y.count - x.count);
  for (const [key, { count, examples }] of rows) {
    const [word, predicate, status] = key.split('\0');
    console.log(`| ${word} | ${predicate} | ${count} | ${status} | ${examples.join(', ')} |`);
  }
  return 0;
}

const [command, ...args] = process.argv.slice(2);
if (command === 'show') process.exitCode = show(args[0]);
else if (command === 'add') process.exitCode = add(args[0], args[1], args[2], args[3]);
else if (command === 'stats') process.exitCode = showStats(path.resolve(args[0] || '.'));
else if (command === 'verify') process.exitCode = verifyVocabulary();
else {
  console.error('使い方: vocabulary.js show [ファイル] | add verb <動詞> <述語> <補足> | add noun <名詞> | stats [ディレクトリ] | verify');
  process.exitCode = 2;
}
