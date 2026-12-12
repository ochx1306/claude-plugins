# mail

IMAP のメールボックスを、読み取り専用で一覧・検索・表示するプラグイン。テストで送ったメールや通知のメールが届いたかを、Claude Code に確かめさせるためのもの。送信・返信・削除・移動はできない。

## できること

| 機能 | 動き |
|---|---|
| `/mail:read` | 設定に書いたアカウントのメールを、一覧・検索・表示する。フォルダは読み取り専用で開き、既読の印も付けない |
| 接続情報の保護 | 接続情報のファイルのあるディレクトリを、Claude Code が開く操作を拒否する |

## 必要なもの

- Node.js 20 以降。
- IMAP でパスワードの認証ができるメールボックス（ポート 993 の TLS）。OAuth が必要なメールボックスには対応しない。

## インストール

```text
/plugin marketplace add ochx1306/claude-plugins
/plugin install mail@ochx1306
```

## 設定

接続情報は `~/.claude/ochx1306/mail/config.json` に、自分で書く。パスワードを含むため、Claude Code には書かせない（hook が拒否する）。

```json
{
  "default": "test",
  "accounts": {
    "test": {
      "description": "開発環境。テストで送ったメールと、例外の通知が届く",
      "host": "imap.example.com",
      "port": 993,
      "user": "test@example.com",
      "pass": "パスワード"
    }
  }
}
```

| 項目 | 意味 |
|---|---|
| `default` | `--account` を省いたときに使うアカウント |
| `accounts` | アカウントの名前と接続情報 |
| `description` | アカウントの説明。Claude Code がアカウントを選ぶときと、届くメールを見分けるときに読む。省いてもよい |
| `host`、`user`、`pass` | IMAP のサーバーと認証情報。必須 |
| `port` | 省くと 993 |

## 開発

`skills/read/scripts/mail.js` は、`src/mail.js` を依存ごと 1 つにまとめた生成物。直接編集しない。

```sh
npm install
npm run build
```

まとめた依存のライセンスは `skills/read/scripts/THIRD-PARTY-LICENSES.txt` に集める。
