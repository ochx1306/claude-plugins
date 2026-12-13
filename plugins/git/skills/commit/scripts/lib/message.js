const path = require('path');
const vocabulary = require('../../vocabulary.json');

const FORMATS = {
  none: null,
  conventional: '^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\\([^)]+\\))?!?: \\S',
};
const TITLE_PREFIX = /^[a-z]+(\([^)]+\))?!?:\s*/;
const TRAILER = /^[A-Za-z-]+: /;
// 資料などの名前は、リポジトリの中のものや機能の名前を指すこともあるため、参照の言い回しが続くときだけを対象にする
const EXTERNAL_DOCUMENT = new RegExp(
  `(?:${vocabulary.externalDocuments.nouns.join('|')})(?:${vocabulary.externalDocuments.followers.join('|')})`,
  'g',
);
const FILE_LIKE =/(?<![\w./-])[\w.-]*(?:\/[\w.-]+)*\.[A-Za-z][\w]*(?![\w/-])|(?<![\w./-])[\w.-]+(?:\/[\w.-]+)+(?![\w/-])/g;

/**
 * 設定から書式の正規表現を返す
 *
 * @param {{format: string, pattern: string|null}} commit
 * @returns {{regex: RegExp|null, error: string|null}}
 */
function getFormat(commit) {
  const source = commit.pattern ?? FORMATS[commit.format];
  if (source === undefined) return { regex: null, error: `commit.format の ${commit.format} は使えない（none / conventional）` };
  if (source === null) return { regex: null, error: null };
  try {
    return { regex: new RegExp(source), error: null };
  } catch {
    return { regex: null, error: `commit.pattern の ${source} は正規表現として読めない` };
  }
}

/**
 * ブランチ名から、タイトルの先頭に付けるプレフィックスを抜き出す
 *
 * 正規表現にグループがあれば、最初のグループに一致した部分を使う。
 *
 * @param {{branchPrefix: string|null}} commit
 * @param {string|null} branch
 * @returns {{value: string|null, error: string|null}} 設定がないか、ブランチ名に一致しなければ value は null
 */
function extractBranchPrefix(commit, branch) {
  if (commit.branchPrefix === null) return { value: null, error: null };
  let regex;
  try {
    regex = new RegExp(commit.branchPrefix);
  } catch {
    return { value: null, error: `commit.branchPrefix の ${commit.branchPrefix} は正規表現として読めない` };
  }
  const match = branch === null ? null : branch.match(regex);
  if (match === null) return { value: null, error: null };
  return { value: match[1] ?? match[0], error: null };
}

/**
 * メッセージから検査の対象の行を抜き出す
 *
 * Co-Authored-By などのトレーラーはメッセージの内容ではないため除く。トレーラーは最後の段落にだけ書くものなので、タイトルとそれより前の段落の行は、fix: のようにトレーラーと同じ形でも除かない。
 *
 * @param {string} message
 * @returns {string[]}
 */
function extractContentLines(message) {
  const lines = message.replace(/\s+$/, '').split(/\r?\n/);
  const lastParagraph = lines.findLastIndex((line) => line.trim() === '') + 1;
  return lines.filter((line, i) => i === 0 || i < lastParagraph || !TRAILER.test(line));
}

/**
 * メッセージに含まれる、ファイルのパスらしい文字列を探す
 *
 * @param {string} text
 * @returns {string[]}
 */
function findFileLikeNames(text) {
  // URL、メールアドレス、ホーム配下のパスはリポジトリの中を指さないため除く
  const repoText = text.replace(/\S+:\/\/\S+/g, ' ').replace(/\S+@\S+/g, ' ').replace(/~[\\/]\S*/g, ' ');
  return [...new Set(repoText.match(FILE_LIKE) || [])];
}

/**
 * コミットメッセージを検査する
 *
 * errors はコミットを止める機械的な違反。notes は誤検出を含むため、AI が内容を見て判断する。
 *
 * @param {string} message
 * @param {{commit: object, untrackedPaths: string[], branchPrefix: string|null}} options branchPrefix はブランチ名から抜き出したプレフィックス
 * @returns {{errors: string[], notes: string[]}}
 */
function checkMessage(message, { commit, untrackedPaths, branchPrefix }) {
  const errors = [];
  const notes = [];
  const lines = message.replace(/\s+$/, '').split(/\r?\n/);
  const title = lines[0] || '';
  const withoutBranchPrefix = branchPrefix && title.startsWith(`${branchPrefix} `) ? title.slice(branchPrefix.length + 1) : title;
  const titleBody = withoutBranchPrefix.replace(TITLE_PREFIX, '');

  if (title.trim() === '') errors.push('タイトルが空');
  if (lines.length > 1 && lines[1].trim() !== '') errors.push('タイトルと本文の間に空行がない');
  if (/　/.test(title)) errors.push('タイトルに全角スペースがある');
  if (/[。.]$/.test(title)) errors.push('タイトルの末尾に句点がある');
  if (vocabulary.vagueTitles.includes(titleBody.trim().toLowerCase())) {
    errors.push(`タイトルが「${titleBody.trim()}」だけで、何が変わったかわからない`);
  }

  const format = getFormat(commit);
  if (format.error) errors.push(format.error);
  else if (format.regex && !format.regex.test(title)) errors.push(`タイトルが書式に合わない: ${format.regex.source}`);

  if (branchPrefix && !title.startsWith(`${branchPrefix} `)) {
    errors.push(`タイトルがブランチ名のプレフィックス「${branchPrefix} 」で始まらない`);
  }

  if ([...titleBody].length > commit.titleMaxLength) {
    notes.push(`タイトルが ${commit.titleMaxLength} 文字を超えている`);
  }

  const content = extractContentLines(lines.join('\n')).join('\n');
  for (const word of vocabulary.history) {
    if (content.includes(word)) notes.push(`経緯を書いている可能性がある語: ${word}`);
  }
  for (const word of vocabulary.externalReferences) {
    if (content.includes(word)) notes.push(`リポジトリにないものを参照している可能性がある語: ${word}`);
  }
  for (const phrase of new Set(content.match(EXTERNAL_DOCUMENT) || [])) {
    notes.push(`リポジトリにないものを参照している可能性がある語: ${phrase}`);
  }

  // .xlsx や Node.js のようなファイルでない語を拾わないよう、未追跡のファイルに実際にある名前だけを警告する
  const untrackedNames = new Set(untrackedPaths.map((p) => path.posix.basename(p)));
  for (const name of findFileLikeNames(content)) {
    const normalized = name.replace(/^\.\//, '').replace(/\/$/, '');
    const ignored = commit.ignoredPaths.some((p) => normalized.startsWith(p));
    if (ignored) errors.push(`コミットしない資料を参照している: ${name}`);
    else if (untrackedPaths.includes(normalized) || untrackedNames.has(normalized) || untrackedPaths.some((p) => p.startsWith(`${normalized}/`))) {
      notes.push(`追跡されていないファイルを参照している: ${name}`);
    }
  }

  return { errors, notes };
}

module.exports = { getFormat, extractBranchPrefix, checkMessage };
