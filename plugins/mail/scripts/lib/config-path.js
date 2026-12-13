// 接続情報のファイルの場所。パスワードを含むため、リポジトリにコミットせずホームに置き、hook が開く操作を拒否する。
const os = require('os');
const path = require('path');

const CONFIG_DIR = path.join(os.homedir(), '.claude', 'ochx1306', 'mail');
// 環境変数は、試すときに別のファイルを指すためのもの。hook が守るのは CONFIG_DIR の中だけ
const CONFIG_PATH = process.env.MAIL_CONFIG ?? path.join(CONFIG_DIR, 'config.json');

module.exports = { CONFIG_DIR, CONFIG_PATH };
