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
  "repos": [
    { "path": "C:/dev/example", "excludePaths": ["docs/generated/", "CHANGELOG.md"] }
  ]
}
```

| 設定 | 意味 | 既定値 |
|---|---|---|
| `excludePaths` | 編集のたびの検査をしないパス。リポジトリのルートからの前方一致で、ディレクトリは末尾に `/` を付ける。`repos` の `path` に一致するルールのうち最も長いものの値が、最上位の値を置き換える | `[]` |
