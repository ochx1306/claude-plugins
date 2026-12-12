# claude-plugins

Claude Code に、コメント・Markdown・git の操作の決まりを守らせるプラグインのマーケットプレイス。

## プラグイン

| プラグイン | できること |
|---|---|
| [code-comments](plugins/code-comments/README.md) | PHP・JS・TS のコメントと docblock の原則を毎セッション伝え、編集のたびに検査する |
| [markdown](plugins/markdown/README.md) | 日本語の Markdown を記法ルールに沿って書かせ、編集した行を検査する |
| [git](plugins/git/README.md) | コミットの粒度とメッセージを検査し、保護ブランチでの操作や破棄操作の前に確認を求める。変わったファイルを一覧にする |
| [instructions](plugins/instructions/README.md) | どの環境でも守らせたい作業の指示を、毎セッション伝える |
| [environment-state](plugins/environment-state/README.md) | 電池、ネットワーク、時刻、CPU、ディスクのうち選んだ状態を、メッセージごとに伝える |
| [mail](plugins/mail/README.md) | IMAP のメールボックスを読み取り専用で一覧・検索・表示する。接続情報のファイルは開かせない |

## インストール

```text
/plugin marketplace add ochx1306/claude-plugins
/plugin install <プラグイン名>@ochx1306
```

どのプラグインも Node.js を使う。code-comments・markdown・git は git も使う。

## 設定

設定のあるプラグインは、`~/.claude/ochx1306/<プラグイン名>/` に設定ファイルを置く。中身は各プラグインの README にある。

## 更新

プラグインの `plugin.json` の `version` が上がったときに更新が届く。GitHub から追加しても、ローカルのディレクトリから追加しても同じ。

## 開発

- 設計の理由: [docs/design.md](docs/design.md) と各プラグインの `DESIGN.md`
- まだ手を付けていない作業: [docs/todo.md](docs/todo.md)

## ライセンス

MIT。[LICENSE](LICENSE) を参照。
