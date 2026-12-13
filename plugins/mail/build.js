#!/usr/bin/env node
// src/mail.js を依存ごと skills/read/scripts/mail.js にまとめ、まとめた依存のライセンスを同じディレクトリに集める。
// プラグインには依存を入れる手順がないため、まとめたファイルをリポジトリに入れて配る。
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = __dirname;
const OUT_DIR = path.join(ROOT, 'skills', 'read', 'scripts');
const LICENSE_NAMES = /^(licen[cs]e|copying)(\.|$)/i;

/**
 * まとめたファイルに入ったパッケージのディレクトリを一覧にする
 *
 * @param {object} metafile esbuild の metafile
 * @returns {string[]} node_modules からの相対パス。名前の順
 */
function listBundledPackages(metafile) {
  const packages = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const match = input.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (match) packages.add(match[1]);
  }
  return [...packages].sort();
}

/**
 * パッケージのライセンスの本文を集める
 *
 * @param {string} name
 * @returns {string}
 */
function collectLicense(name) {
  const dir = path.join(ROOT, 'node_modules', name);
  const { version, license } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const texts = fs.readdirSync(dir)
    .filter((file) => LICENSE_NAMES.test(file))
    .map((file) => fs.readFileSync(path.join(dir, file), 'utf8').trim());
  const body = texts.length > 0 ? texts.join('\n\n') : `(ライセンスのファイルがない。package.json の license: ${license})`;
  return `${name}@${version}\n${'-'.repeat(60)}\n${body}\n`;
}

const result = esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src', 'mail.js')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  legalComments: 'none',
  metafile: true,
  outfile: path.join(OUT_DIR, 'mail.js'),
});
const packages = listBundledPackages(result.metafile);
const notice = `skills/read/scripts/mail.js に含めたパッケージのライセンス（build.js が生成する）\n\n${packages.map(collectLicense).join('\n')}`;
fs.writeFileSync(path.join(OUT_DIR, 'THIRD-PARTY-LICENSES.txt'), notice);
console.log(`まとめた: mail.js（パッケージ ${packages.length} 個）`);
