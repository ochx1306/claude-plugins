# markdown

日本語の Markdown 文書を、見出し・強調・括弧・文字の記法ルールに沿って書かせる Claude Code のプラグイン。ルールの多くはスクリプトで検査し、Claude が `.md` を編集するたびに、変わった行の問題を差し戻す。

## できること

| 機能 | 動き |
|---|---|
| `/markdown:style` | 記法ルールに沿って文書を書く（作成モード）か、既存の文書の問題を指摘して直す（レビューモード） |
| 編集のたびの検査 | Claude が `.md` を編集すると、変わった行を検査し、問題があれば差し戻す。対象は、git の作業ツリーにあるファイルだけ。ignore したファイルも対象にする。設定の `excludePaths` に書いたパスと、`.gitattributes` で `linguist-generated` を付けたファイルは検査しない |

検査する主なものは、見出しのレベルの飛び、イタリック、日本語の文の中のダブルクォーテーション、和文と英数字の間のスペース、リストの文末の「。」、言語を指定していないコードブロック、リンク切れなど。記法ルールの全文と理由は `skills/style/references/rules.md` に、検査のルールの一覧は `skills/style/references/checks.md` にある。

## 必要なもの

- Node.js（検査のスクリプトを実行するため）
- git（変わった行を求めるため）

## インストール

```text
/plugin marketplace add ochx1306/claude-plugins
/plugin install markdown@ochx1306
```

## 設定

設定は `~/.claude/ochx1306/markdown/config.json` に置く。ファイルがなければ既定値を使う。

```json
{
  "excludePaths": ["vendor/"],
  "terms": ["楽天Edy"],
  "repos": [
    { "path": "C:/dev/example", "excludePaths": ["docs/generated/", "CHANGELOG.md"], "terms": ["PayPay銀行"] }
  ]
}
```

| 設定 | 意味 | 既定値 |
|---|---|---|
| `excludePaths` | 編集のたびの検査をしないパス。リポジトリのルートからの前方一致で、ディレクトリは末尾に `/` を付ける。`repos` の `path` に一致するルールのうち最も長いものの値が、最上位の値を置き換える | `[]` |
| `terms` | 和文と英数字の間にスペースを入れない表記の語（サービス名などの固有名詞）。語の内側の切れ目は `space` の指摘から外し、語の外側との切れ目は検査する。大文字と小文字を区別した完全一致で照合する。`repos` の `path` に一致するルールのうち最も長いものの値を、最上位の値に足し合わせる | `[]` |

`excludePaths` は置き換え、`terms` は足し合わせになる。`terms` は、どのリポジトリでも使う語を最上位に、そのリポジトリだけの語をルールに書く。

語は検査スクリプトで登録できる。`--repo` を付けると、今のリポジトリに一致するルールに登録する（ルールがなければ作る）。

```sh
node skills/style/scripts/check.js terms add <語> [--repo]
```
