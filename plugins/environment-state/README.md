# environment-state

パソコンの状態（電池、ネットワーク、時刻、CPU、ディスク）のうち、設定で選んだものを、メッセージごとに Claude に伝える Claude Code のプラグイン。出先で重いコマンドを動かさない、テザリングで大きなダウンロードを始めない、といった判断を、状態を毎回伝えなくても Claude にさせるため。

## できること

| 項目 | 伝える内容 | 状態に応じた指示 |
|---|---|---|
| 時刻 | いまの日時と曜日 | ― |
| 電池 | 電源につながっているかと、電池の残り | 電池のときは、重いコマンドを自分から動かさない |
| ネットワーク | 家、職場、テザリング、登録していないネットワーク、つながっていないのどれか。名前は伝えない | テザリングでは大きなダウンロードを自分から始めない。登録していないネットワークでは、認証情報を扱う操作の前に確かめる |
| CPU | 普段と比べて遅くなっていないか | 遅いときは、時間切れのような失敗でパソコンの遅さを疑う |
| ディスク | 作業のディレクトリのドライブの空き | 少ないときは、大きなファイルを作る前に知らせる |

設定がなければ、状態は伝えず、セッションの初めに一度だけ、設定を促す文を伝える。

## 必要なもの

- Node.js
- Windows（電池とネットワークを読むため。ほかの OS では、時刻、CPU、ディスクだけを使える）

## インストール

```text
/plugin marketplace add ochx1306/claude-plugins
/plugin install environment-state@ochx1306
```

インストールしたら、`/environment-state:setup` で渡す項目を選ぶ。電池、ネットワーク、CPU を選ぶと、状態を集めるタスクをタスク スケジューラーに登録する。

## 設定

設定は `~/.claude/ochx1306/environment-state/config.json` に置く。`/environment-state:setup` が書くが、手で直してもよい。

```json
{
  "items": {
    "time": true,
    "battery": true,
    "network": true,
    "cpu": true,
    "disk": false
  },
  "network": {
    "home": ["家の Wi-Fi の SSID"],
    "work": ["職場の Wi-Fi の SSID"],
    "tethering": ["テザリングの SSID"]
  },
  "cpu": { "slowRatio": 2 },
  "disk": { "lowGiB": 20 }
}
```

| 設定 | 意味 | 既定値 |
|---|---|---|
| `items` | 伝える項目。書いていない項目は伝えない | すべて false |
| `network.home`、`network.work`、`network.tethering` | 家、職場、テザリングのネットワークの名前。`/environment-state:setup` で、いまの接続を登録できる | `[]` |
| `cpu.slowRatio` | 普段（最近の約 1 日の測定値の中央値）の何倍の時間がかかったら遅いとみなすか | `2` |
| `disk.lowGiB` | 空きが何 GiB より少なければ少ないとみなすか | `20` |

項目の電池、ネットワーク、CPU を変えたら、`/environment-state:setup` でタスクを登録し直す。

## 外す

`/environment-state:setup uninstall` でタスクを削除し、必要なら設定と状態のファイルも消す。そのあと `/plugin` でプラグインを無効にする。
