# code-comments

PHP・JS・TS のコメントと docblock を、決まった原則と語彙で書かせる Claude Code のプラグイン。原則を毎セッション Claude に伝え、編集のたびにコメントを検査して、問題があれば Claude に直させる。

## できること

| 機能 | 動き |
|---|---|
| 原則の注入 | セッションの開始時に、コメントの原則（`rules/comments.md`）を Claude に伝える |
| 編集のたびの検査 | Claude が PHP・JS・TS のファイルを編集すると、変わった行のコメントと docblock を検査し、問題があれば差し戻す。対象は、git の作業ツリーにあるファイルだけ。ignore したファイルも対象にする。設定の `excludePaths` に書いたパスと、`.gitattributes` で `linguist-generated` を付けたファイルは検査しない |
| コミットの前の検査 | Claude が `git commit` を実行する前に、コミットに入る行を同じ決まりで検査し、問題があれば一度止める。シェルのコマンドで書き換えた行や、ユーザーが書いた行も対象になる。同じ指摘のままもう一度実行すると通る |
| 生成物の除外 | `.gitattributes` で `linguist-generated` を付けたファイルは検査しない |
| `/code-comments:check` | 編集のたびと同じ検査を、ブランチ全体やディレクトリに実行する |
| `/code-comments:list` | 差分で追加・変更したコメントを一覧にし、まとめて見直す |
| `/code-comments:verify` | 変更がコメントと空白だけで、実行されるコードが変わっていないことを確かめる |
| `/code-comments:docblock` | 関数名の語彙表と言語ごとの決まりに沿って、docblock を書く・整える |

検査する主なものは、docblock の位置のずれ、`@param` と引数の対応、`@returns` の有無、summary の書式と述語、変更経緯やあいまいな語、コメントアウトされたコード、本文が 3 行を超える docblock 以外のコメントなど。

## 必要なもの

- Node.js（検査のスクリプトを実行するため）
- git（変わった行を求めるため）

## インストール

```text
/plugin marketplace add ochx1306/claude-plugins
/plugin install code-comments@ochx1306
```

## 設定

設定は `~/.claude/ochx1306/code-comments/` に置く。どちらのファイルも、なければ既定値を使う。

| ファイル | 中身 |
|---|---|
| `config.json` | 言語ごとの docblock の決まりの上書き（`languages`）と、検査しないパス（`excludePaths`。リポジトリのルートからの前方一致）。`repos` でリポジトリごとに変えられ、リポジトリのルールの値が最上位の値を置き換える |
| `vocabulary.json` | ユーザーが承認して追加した関数名の語。`scripts/vocabulary.js add` で追加する |

言語ごとの決まりの既定値は `languages/`、関数名の語彙表の既定値は `vocabulary/` にある。書き方と語彙表の決まりは、`skills/docblock/SKILL.md` にある。
