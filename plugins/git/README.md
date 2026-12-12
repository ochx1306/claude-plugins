# git

Claude Code が実行する git の操作を見張り、コミットの粒度とメッセージをそろえるプラグイン。検査を通らないコミットを拒否し、保護ブランチでの操作や force push などの破棄操作の前に、ユーザーの確認を求める。

## できること

| 機能 | 動き |
|---|---|
| コミットの見張り | `/git:commit` の検査を通っていない `git commit` と、対象を明示しない `git add`（`-A`・`-u`・`.`）を拒否する |
| 保護ブランチの確認 | 設定した保護ブランチでのコミット・マージ・rebase などの前に、確認を求める。上流のブランチへの早送り（`git pull --ff-only` など）は確認しない |
| 破棄操作の確認 | force push、リモートのブランチの削除、未コミットの変更がある `git reset --hard`、`git clean`、作業ツリーの変更の破棄、`git stash drop` などの前に、確認を求める |
| `/git:commit` | 変更の粒度を判断し、メッセージを書いて検査し、コミットする |
| `/git:setup` | 設定を確かめ、自動モードを切り替える。ユーザーが打ったときだけ動く |
| `/git:changed-files` | ブランチ・コミット・範囲で変わったファイルを、変更・追加と削除に分けて一覧にする。PR の本文やリリースの申請に貼るためのもの |

見張るのは、Claude Code の Bash と PowerShell から実行する git のコマンドだけ。ターミナルでの手動の操作と、git のエイリアスは対象外。

## 自動モード

設定の `commit.auto` を `true` にしたリポジトリでは（`/git:setup auto on` で切り替えられる）、`/git:commit` がユーザーに確認せずにコミットまで進む。無人で実行するためのモードで、作業の区切りで頼まれなくてもコミットする。人が見るべき問題（機密の可能性があるファイルなど）があれば、新しく起動したサブエージェントにレビューさせてからコミットする。push はしない。

## 必要なもの

- Node.js（見張りと検査のスクリプトを実行するため）
- git

## インストール

```text
/plugin marketplace add ochx1306/claude-plugins
/plugin install git@ochx1306
```

## 設定

設定は `~/.claude/ochx1306/git/config.json` に置く。ファイルがなければ既定値を使う。最上位の設定がすべてのリポジトリに効き、`repos` の `path` に一致するルールで上書きできる。

```json
{
  "protectedBranches": ["main"],
  "commit": { "format": "conventional", "auto": true },
  "repos": [
    { "path": "C:/dev/example", "commit": { "auto": false } }
  ]
}
```

設定の項目の一覧は、`skills/commit/SKILL.md` の「設定」にある。
