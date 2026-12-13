#!/usr/bin/env node
// PreToolUse の hook。接続情報のファイルのあるディレクトリを、ファイルのツールとシェルのコマンドで開く操作を拒否する。
// パスワードを会話に取り込まないため。アカウントの名前と説明は、mail.js accounts で確かめる。
const os = require('os');
const path = require('path');
const { CONFIG_DIR } = require('./lib/config-path');

const FILE_KEYS = ['file_path', 'notebook_path', 'path'];
// ホームの書き方によらず拾うため、.claude から先の部分で照合する
const COMMAND_PATTERN = /\.claude[\\/]+ochx1306[\\/]+mail(?:[\\/"'\s*]|$)/i;
// ヒアドキュメントと PowerShell の here-string の中身。コマンドの引数ではなく、書き込む文章やスクリプトのため
const HEREDOC_BODIES = [/<<-?[ \t]*(['"]?)([\w-]+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2(?=\n|$)/g, /@(['"])\r?\n[\s\S]*?\r?\n\1@/g];
// 空白を含む引用符の中身。パスだけを囲んだ引用符は空白を含まないため残り、文章やスクリプトだけを取り除ける
const SPACED_QUOTES = [/'[^']*\s[^']*'/g, /"(?:[^"\\]|\\.)*\s(?:[^"\\]|\\.)*"/g];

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
 * パスが接続情報のディレクトリの中かを判定する
 *
 * @param {string} target
 * @returns {boolean}
 */
function isInsideConfigDir(target) {
  const dir = normalizePath(CONFIG_DIR);
  const resolved = normalizePath(target);
  return resolved === dir || resolved.startsWith(dir + path.sep);
}

/**
 * シェルのコマンドから、引数ではない文章やスクリプトの部分を取り除く
 *
 * 文書に書き込む文章やインラインのスクリプトに設定のパスが書いてあるだけの操作を、開く操作とみなさないため。
 *
 * @param {string} command
 * @returns {string}
 */
function removeTextParts(command) {
  return [...HEREDOC_BODIES, ...SPACED_QUOTES].reduce((text, re) => text.replace(re, ' '), command);
}

/**
 * ツールの呼び出しが接続情報のディレクトリを開くかを判定する
 *
 * @param {string} toolName
 * @param {object} toolInput
 * @returns {boolean}
 */
function isConfigAccess(toolName, toolInput) {
  if (toolName === 'Bash' || toolName === 'PowerShell') return COMMAND_PATTERN.test(removeTextParts(String(toolInput.command ?? '')));
  return FILE_KEYS.some((key) => typeof toolInput[key] === 'string' && isInsideConfigDir(toolInput[key]));
}

let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  let event;
  try {
    event = JSON.parse(input);
  } catch {
    return;
  }
  if (!isConfigAccess(event.tool_name, event.tool_input ?? {})) return;
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `${CONFIG_DIR} にはメールの接続情報（パスワード）があるため、開かない。アカウントは /mail:read の accounts で確かめ、設定の変更はユーザーに頼む`,
    },
  }));
});
