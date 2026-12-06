# instructions の設計

相談で決めた内容と、その理由。使い方は README.md にある。

- どの環境とリポジトリでも守らせる作業の指示を、SessionStart hook で注入する。CLAUDE.md はプラグインに入れられず、`~/.claude/CLAUDE.md` は環境ごとに置く必要があるため。本文は `plugins/instructions/rules/instructions.md` にある。
- 入れるのは、どの作業でも効かせたい指示だけにする。特定のプラグインの作業に関わる原則（コメントの原則など）は、そのプラグインが注入する。マシンやプロジェクトに固有のことは memory に残す。
- 毎セッション読み込まれるため、短く保つ。
