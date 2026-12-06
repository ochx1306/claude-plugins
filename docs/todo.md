# やること

まだ手を付けていない作業の一覧。プラグインごとの未決事項と次の作業は、各プラグインの DESIGN.md にもあり、ここには一覧にするため同じものを載せる。終えたものは消す。

## code-comments

### 実際のコードで試す

誤検出と見逃しを集める。特に、TS の docblock の決まり（`@param` をすべて、値を返す関数だけ `@returns`、関数名の語彙表）は、kosmogenesis で 974 件出たため、使いながら直す必要がある。

### kosmogenesis との付き合い方

プラグインを更新すると、kosmogenesis の TS を編集するたびに、新しい決まりでの指摘が出る。974 件の内訳は、`param-missing` 348 件、`returns-missing` 338 件、`predicate-mismatch` 168 件、`unknown-word` 86 件など。

案（未確認）:

- `~/.claude/ochx1306/code-comments/config.json` の `repos` で、kosmogenesis の TS の決まりを一時的に緩める。
- 少しずつ書き直す。語彙表にない語（`serialize` は表にあるが、`utf8`・`uint16`・`〜Record` などの名前）は、名前を変えるか、承認して語彙表に足す。

### JS の docblock の決まり

今の JS は、関数名と述語、`@returns`、タグの型を検査していない。TS を試してから決める。決めるときは、このリポジトリの JS の docblock（summary が「〜を返す」のものが多い）を書き直すことになる。

### Bash・PowerShell での書き換えの検査

編集のたびの検査は Edit・MultiEdit・Write でだけ動き、node のスクリプトや sed で書き換えた行を検査しない。

決まっていること（2026-12-06、ユーザーが決めた）:

- 直し方は案 A。PreToolUse（Bash・PowerShell）でコードのファイルの状態を記録し、PostToolUse で変わったファイルの差分の、追加した行を検査する。

案（未確認）:

- 記録はサイズと更新時刻だけにし、中身を写すのは HEAD・index と違うファイルだけにする。変更のないファイルの前の中身は `git show :path` で得る。
- 差分は `git diff --no-index -U0` で求める。記録は OS の一時ディレクトリの `claude-code-comments/<session_id>/<tool_use_id>/` に置き、1 日より古いものは PreToolUse で消す。
- git を呼ぶコマンドは検査しない（`checkout`・`stash pop` などで、自分で書いていない行が出るため）。対象は作業ディレクトリのリポジトリだけ。
- 限界: バックグラウンドのコマンドは、PostToolUse の後の書き換えを拾えない。

## markdown

### 実際の文書で試す

誤検出と見逃しを集める。

## git

### 前からある指摘

`skills/commit/scripts/commit.js` の `runCheck` の docblock に、「記録を残す」の「残す」がある（`replace-word`）。

## リポジトリ全体

### ルートの README

GitHub で開いたときの説明がない。各プラグインには README がある。

案（未確認）: マーケットプレイスの追加の方法と、プラグインの一覧（各 README へのリンク）だけを書く。

### LICENSE

`claude plugin validate` の、公開ディレクトリに出すときの条件として出ている。ディレクトリに出さないなら要らない。

## 待っているもの

### my-vm-manager のプラグイン

my-vm-manager を git に入れてから再開する。配るツールのプラグインは、ツール側のリポジトリに置き、このマーケットプレイスからは `git-subdir` で参照する案を提示している（未確認）。
