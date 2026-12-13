---
name: docblock
description: PHP・JS・TS の関数の docblock を、関数名の語彙表と言語ごとの決まりに沿って書く・整える。「docblock を書いて」「docblock を足して」「docblock を整えて」と言われたとき、missing-docblock・unknown-word・predicate-mismatch・param-missing・returns-missing などの検出結果をまとめて直すときに使う。
argument-hint: "[ファイルかディレクトリ]"
allowed-tools: Bash(node "${CLAUDE_SKILL_DIR}/../../scripts/vocabulary.js" *), Bash(node "${CLAUDE_SKILL_DIR}/../../scripts/check-comments.js" *)
---

## 目的

docblock の書き方を、言語ごとの決まりと関数名の語彙表にそろえる。summary の述語は関数名の先頭の語から決まるため、ニュアンスで述語を選ばない。

## 手順

### 1. 決まりと語彙表を確かめる

対象のファイルごとに、適用される決まりと語彙表を表示する。

```sh
node "${CLAUDE_SKILL_DIR}/../../scripts/vocabulary.js" show <ファイル>
```

| 項目 | 意味 |
|---|---|
| `types` | `forbidden` ならタグに型を書かない、`required` なら型を書く（JS・TS は `{型}`）、`native` なら宣言のない引数と戻り値にだけ型を書く（PHP）、`any` なら問わない |
| `params` | `all` ならすべての引数に `@param` を書く、`any` なら 1 つでも書いたらすべて書く |
| `returns` | `value` なら値を返す関数にだけ `@returns` を書き、返さない関数には書かない。`off` なら問わない |
| `names` | `true` なら、関数名の先頭の語が語彙表にあるかも検査する |
| `varDocblock` | PHP だけ。`one-line` なら `@var` だけの docblock を 1 行の `/** @var 型 説明 */` にする。`any` なら問わない |

### 2. 対象を見つける

```sh
node "${CLAUDE_SKILL_DIR}/../../scripts/check-comments.js" --all <ファイルかディレクトリ>
```

引数がなければ、作業ツリーの変更を対象にする（`--all` を付けない）。

### 3. 書く・直す

docblock は、summary・詳細・タグの 3 層にし、層の間に空行を 1 行入れる。

```ts
/**
 * ユーザーを作成する
 *
 * 表示名が空なら、メールアドレスの @ より前を表示名にする。
 *
 * @param name 表示名
 * @param email メールアドレス
 * @returns 作成したユーザー
 */
export function createUser(name: string, email: string): User {
```

- **summary**: 必須。1 文で、文末に「。」を付けない。述語は、関数名の先頭の語から次のように決める。
  - 先頭が動詞（`create`）: 語彙表の述語（作成する）。述語が複数ある動詞（`read` の読み込む・読み取る）は、補足を見て意味の合うほうを選ぶ。
  - 先頭が名詞の表にある語: 返す。
  - 先頭が動詞の三人称単数（`creates`）: 判定する。「〜かを判定する」と書く。
  - 大文字で始まる名前、`constructor`、getter と setter、PHP の `__` で始まるメソッド: 決まりはない。
  - snake_case の名前（`get_user`）も、先頭の語（`get`）で決める。
- **詳細**: 任意。コードを読んでもわからない理由や前提だけを書く。
- **タグ**: `params`・`returns`・`types` の決まりに従う。何を返すかは、summary ではなく `@returns` に書く。

PHP では、タグを PHPDoc の書き方にする。戻り値は `@return`、引数は `@param 型 $名前 説明` と書く。

```php
/**
 * 利用者を返す
 *
 * @param $id 利用者の番号
 * @param array<int, string> $tags 絞り込むタグ
 * @param array $options 取得の条件
 * @return 見つからなければ null
 */
public function getUser(int $id, array $tags, $options): ?User
```

- 型を宣言した引数と戻り値には、宣言と同じ型を書かない（`$id` の `int`、戻り値の `?User`）。宣言より詳しい型（`$tags` の `array<int, string>`）は書く。
- 型を宣言していない引数と戻り値には、型を書く（`$options` の `array`）。
- 値を返さない関数には `@return` を書かない。ただし、戻り値の型を宣言していないときは `@return void` を書いてよい。
- プロパティや変数の型だけを示す docblock は、summary を書かずに `@var` だけにしてよい。

### 4. 語彙表にない語は提案する

関数名の先頭の語が語彙表にないとき（`unknown-word`）は、語彙表にない述語を自分で決めて書かない。次のどちらかをユーザーに提案し、承認を待つ。

- 語彙表にある語を使った名前に変える。
- 語彙表に追加する。動詞なら述語と補足の組にし（例: `fetch → 取り寄せる（遠くのサーバーからデータを取ってくる）`）、名詞なら述語は返すになる。

承認されたら、スクリプトで追加する。手で JSON を書き換えない。

```sh
node "${CLAUDE_SKILL_DIR}/../../scripts/vocabulary.js" add verb <動詞> <述語> <補足>
node "${CLAUDE_SKILL_DIR}/../../scripts/vocabulary.js" add noun <名詞>
```

追加は `~/.claude/ochx1306/code-comments/vocabulary.json` に入り、このマシンでだけ使われる。追加の決まりは次のとおりで、スクリプトが確かめる。

| 決まり | 理由 |
|---|---|
| 述語は動詞の終止形にする。「名詞を動詞」の句は、接頭辞と表の動詞でできた動詞（`unescape` → エスケープを戻す）だけに使える | 述語が 1 つの関数にしか合わない具体的なものにならないようにするため |
| 補足を必ず書く。述語と補足の組は、表の中で重ならない | 同じ述語の動詞（`is`・`has` の判定する）や、同じ動詞の意味の違い（`build` の組み立てる・ビルドする）を、補足で区別するため |
| 表にある動詞に、意味の違う述語を足せる | 英語の 1 語に複数の意味があるため。意味が分かれているかは、承認のときにユーザーが判断する |
| 語の決まり（禁止語・置き換え）に当たる述語は追加できない | 語彙表の述語で書いた summary が、ほかの検査に当たらないようにするため |

### 5. 検査し直す

手順 2 のコマンドで、出た問題がなくなったことを確かめる。

## 語彙表の見直し

語彙表の既定値は、プラグインの `vocabulary/verbs.json`（動詞と、述語と補足の組）と `vocabulary/nouns.json`（名詞）にある。見直すときは、リポジトリで実際に使っている関数名の先頭の語と述語の組を集計する。

```sh
node "${CLAUDE_SKILL_DIR}/../../scripts/vocabulary.js" stats <リポジトリのルート>
```

## 設定

言語ごとの決まりの既定値は、プラグインの `languages/ts.json`、`languages/js.json`、`languages/php.json` にある。`~/.claude/ochx1306/code-comments/config.json` で上書きできる。`repos` の `path` に一致するルールのうち、最も長いものを最上位の設定に重ねる。

```json
{
  "languages": { "js": { "params": "all" } },
  "repos": [
    { "path": "C:/dev/example", "languages": { "ts": { "names": false } } }
  ]
}
```
