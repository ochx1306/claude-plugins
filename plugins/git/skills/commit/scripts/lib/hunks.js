// ステージしていない変更を、変更のまとまり（hunk）ごとにステージする。
// 差分は latin1 で読んでバイト列を変えずに扱い、表示にだけ UTF-8 で読んだものを使う。git apply に渡す差分で、UTF-8 でないファイルを壊さないため。
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * ステージしていない変更の差分を、ファイルとまとまりに分けて返す
 *
 * 前後の文脈を含めない差分にし、続いた変更の行を 1 つのまとまりにする。
 *
 * @param {string} root リポジトリのルート
 * @param {string[]} paths 絞り込むパス。空ならすべて
 * @returns {{hash: string, files: {header: string[], binary: boolean, hunks: {id: number, header: string, lines: string[], text: string[]}[], path: string}[]}}
 *   hash は差分のハッシュ値。header と lines は latin1、text は表示用の UTF-8
 */
function readHunks(root, paths) {
  const result = spawnSync('git', ['diff', '--no-color', '--no-ext-diff', '-U0', '--', ...paths], { cwd: root, maxBuffer: 1024 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr.toString().trim() || 'git diff に失敗した');
  const raw = result.stdout;
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
  const bytes = raw.toString('latin1').split('\n');
  const texts = raw.toString('utf8').split('\n');

  const files = [];
  let file = null;
  let hunk = null;
  let id = 0;
  bytes.forEach((line, i) => {
    if (line.startsWith('diff --git ')) {
      const m = texts[i].match(/^diff --git a\/(.*) b\/(.*)$/);
      file = { header: [line], binary: false, hunks: [], path: m ? m[2] : texts[i].slice(11) };
      files.push(file);
      hunk = null;
    } else if (file && hunk === null && !line.startsWith('@@')) {
      if (line.startsWith('Binary files ')) file.binary = true;
      if (line !== '' || i < bytes.length - 1) file.header.push(line);
    } else if (file && line.startsWith('@@')) {
      id++;
      hunk = { id, header: line, lines: [], text: [] };
      file.hunks.push(hunk);
    } else if (hunk && (line.startsWith('+') || line.startsWith('-') || line.startsWith('\\'))) {
      hunk.lines.push(line);
      hunk.text.push(texts[i]);
    }
  });
  return { hash, files };
}

/**
 * 選んだまとまりだけをステージに追加する
 *
 * 作業ツリーは書き換えず、選んだまとまりの差分を git apply --cached でステージにだけ反映する。
 *
 * @param {string} root
 * @param {string} expectedHash readHunks が返したハッシュ値。表示のあとで差分が変わっていれば、番号がずれるため拒否する
 * @param {number[]} ids
 * @returns {{staged: number[], error: string|null}}
 */
function stageHunks(root, expectedHash, ids) {
  const { hash, files } = readHunks(root, []);
  if (hash !== expectedHash) return { staged: [], error: '表示のあとで、ステージしていない変更が変わった。hunks からやり直す' };
  const all = files.flatMap((f) => f.hunks.map((h) => h.id));
  const unknown = ids.filter((id) => !all.includes(id));
  if (unknown.length > 0) return { staged: [], error: `ない番号: ${unknown.join(', ')}` };
  const binary = files.filter((f) => f.binary && f.hunks.length === 0);
  if (binary.length > 0 && ids.length === 0) return { staged: [], error: '番号を指定する' };

  const patch = [];
  for (const file of files) {
    const selected = file.hunks.filter((h) => ids.includes(h.id));
    if (selected.length === 0) continue;
    patch.push(...file.header);
    for (const h of selected) patch.push(h.header, ...h.lines);
  }
  if (patch.length === 0) return { staged: [], error: '番号を指定する' };
  const applied = spawnSync('git', ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', '-'], {
    cwd: root,
    input: Buffer.from(`${patch.join('\n')}\n`, 'latin1'),
  });
  if (applied.status !== 0) return { staged: [], error: `git apply に失敗した: ${applied.stderr.toString().trim()}` };
  return { staged: ids, error: null };
}

/**
 * ファイルの中身を、作業ツリーを変えずにステージに追加する
 *
 * git add と同じく、改行コードなどの変換の設定をパスに合わせて通す。モードは、ステージにあるファイルのものを引き継ぐ。
 *
 * @param {string} root
 * @param {string} target リポジトリのルートからのパス
 * @param {string} source ステージに書く中身のファイル
 * @returns {{error: string|null}}
 */
function stageContent(root, target, source) {
  const hashed = spawnSync('git', ['hash-object', '-w', `--path=${target}`, source], { cwd: root, encoding: 'utf8' });
  if (hashed.status !== 0) return { error: `git hash-object に失敗した: ${hashed.stderr.trim()}` };
  const current = spawnSync('git', ['ls-files', '-s', '--', target], { cwd: root, encoding: 'utf8' }).stdout.trim();
  const mode = current ? current.split(' ')[0] : '100644';
  const updated = spawnSync('git', ['update-index', '--add', '--cacheinfo', `${mode},${hashed.stdout.trim()},${target}`], { cwd: root, encoding: 'utf8' });
  if (updated.status !== 0) return { error: `git update-index に失敗した: ${updated.stderr.trim()}` };
  return { error: null };
}

module.exports = { readHunks, stageHunks, stageContent };
