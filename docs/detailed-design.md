# CC Remote 詳細設計書

## 1. 文書概要

- 文書名: CC Remote 詳細設計書
- 対象システム: CC Remote
- 対象版: 2026-04-03 時点の実装
- 作成目的: 現在の実装構造、API、画面仕様、tmux 連携方式、provider 差分、運用上の制約を整理し、今後の保守・拡張の基準とする

本書は、具体的なファイル構成ではなく、論理コンポーネント・API・画面振る舞いを中心に整理した詳細設計である。

## 2. システム概要

CC Remote は、tmux 上で動作する AI CLI セッションをブラウザから遠隔操作するための Web アプリケーションである。主用途はスマートフォンや別端末から、`claude` / `codex` を中心とした対話セッションを確認・操作することにある。

システムは大きく以下の 3 層で構成される。

1. フロントエンド
   React + TypeScript + Vite による SPA。SSE で端末表示を購読し、HTTP API で入力・切替操作を行う。
2. アプリケーションサーバー
   Node.js 標準ライブラリのみで実装した HTTP サーバー。tmux と同期し、API と静的配信を担当する。
3. 実行基盤
   tmux セッション / ペイン、および各ペイン上で起動している `claude` / `codex` CLI。

## 3. システム構成

```text
+-----------------------+
| Browser / PWA Client  |
| React SPA             |
+----------+------------+
           | HTTP / SSE
           v
+-----------------------+
| Node.js Server        |
| - static file serving |
| - SSE streaming       |
| - tmux command bridge |
+----------+------------+
           | execSync
           v
+-----------------------+
| tmux                  |
| session / window /    |
| pane                  |
+----------+------------+
           | interactive terminal
           v
+-----------------------+
| Claude Code / Codex   |
| CLI process           |
+-----------------------+
```

## 4. 設計方針

- WebSocket は使わず、画面更新は SSE で片方向配信する
- tmux への入力はサーバーから `tmux send-keys` で行う
- provider 固有 API は持たず、あくまで「tmux 上の対話型 CLI を遠隔操作する」構造を保つ
- UI は provider 非依存を基本としつつ、検出できる差分だけを小さく吸収する
- サーバーは軽量性を優先し、Express などのフレームワークを使わない

## 5. 技術スタック

### 5.1 サーバー

- Node.js
- 使用モジュール: `http`, `fs`, `os`, `path`, `child_process`
- HTTP サーバー: 単一プロセス構成
- tmux 連携: `execSync` による外部コマンド実行

### 5.2 クライアント

- React 19
- TypeScript
- Vite 8
- Tailwind CSS 4
- shadcn/ui ベースの UI 部品
- `lucide-react`

### 5.3 実行環境

- Linux ユーザー環境
- tmux 常駐前提
- systemd user service による常駐運用を想定

## 6. サーバー詳細設計

### 6.1 プロセス構成

サーバーは単一プロセス・単一インスタンスで動作する。状態はメモリ上に保持される。

主なグローバル状態は以下。

- `PORT = 7888`
- `CAPTURE_INTERVAL = 300`
- `currentTarget`
  現在操作対象の tmux ターゲット。`session:window` または `session:window.pane` 形式。

重要な制約として、`currentTarget` はサーバー全体で 1 つだけであり、クライアントごとの独立した操作対象は持たない。つまり、複数クライアントが同時に接続した場合、同じ対象を共有する。

### 6.2 静的ファイル配信

サーバーは `client/dist` を静的配信する。

- `/` は `index.html`
- 既知 API に一致しない GET は SPA fallback として `index.html` を返す
- MIME type は拡張子ベースで付与する

補助リソースとして以下もサーバーが動的生成する。

- `/manifest.json`
- `/icon.svg`
- `/sw.js`

### 6.3 tmux 連携方式

tmux 操作はすべて `execSync` で実行する。代表的な利用例は以下。

- 現在表示内容取得: `tmux capture-pane -p -e`
- 現在コマンド取得: `tmux display-message -p '#{pane_current_command}'`
- キー送信: `tmux send-keys`
- セッション一覧: `tmux list-sessions`
- ペイン一覧: `tmux list-panes`
- セッション生成: `tmux new-session -d`

設計上の特徴:

- 実装はシンプルだが、tmux 応答遅延は HTTP レスポンスや SSE 更新に直接影響する
- サーバーから見て tmux は唯一の真実源であり、独自セッション管理は持たない

### 6.4 provider 判定

provider は以下の 2 段階で判定する。

1. `pane_current_command` から判定
   - 正規化値が `claude` / `codex` に一致
   - コマンド名に `claude` / `codex` を含む
2. ペインテキストから判定
   - Codex らしさ:
     `OpenAI Codex`, `codex_apps`, `tab to queue message`, `Use /fast`, `gpt-*`
   - Claude らしさ:
     `Claude Code`, `claude-sonnet`, `claude-opus`, `Press ctrl-c again to exit`

判定結果は以下の 3 値。

- `claude`
- `codex`
- `unknown`

### 6.5 端末出力ストリーミング

`GET /stream` は SSE を返す。

動作仕様:

- 300ms 間隔で `tmux capture-pane -S -200` を実行
- 内容・対象・provider の変化があった場合のみ push
- ANSI エスケープ付き文字列を HTML 化した `html` と、ANSI 除去済みの `plain` を同時に送る

SSE payload 形式:

```json
{
  "html": "<span ...>...</span>",
  "plain": "terminal text",
  "provider": "codex",
  "needsApproval": false,
  "approvalOptions": 0,
  "approvalCommand": "",
  "timestamp": 1710000000000
}
```

`html` は ANSI 色を維持した表示用、`plain` は provider 判定や Markdown 風レンダリング判定用である。

### 6.6 ANSI HTML 変換

サーバーは tmux 出力の ANSI エスケープを HTML に変換する。

目的:

- CLI 上の色や強調をブラウザ上に維持する
- 改行を跨いでも span 状態が崩れにくい形に整形する

この設計により、生ターミナル感を維持しつつ、クライアント側で追加整形しやすくしている。

### 6.7 入力送信

`POST /send` は、現在の `currentTarget` にテキストを送信する。

実装仕様:

1. `tmux send-keys -l` で本文を送る
2. `codex` の場合のみ 120ms 待機
3. `tmux send-keys Enter` で送信確定

provider ごとの差分:

- `claude`: そのまま Enter
- `codex`: 即 Enter を取りこぼすケースがあるため 120ms 遅延
- `unknown`: Claude 相当で Enter

### 6.8 承認要求検出

承認 UI は tmux 出力をヒューリスティックに解析して生成する。

#### Claude 向け検出

- `Do you want to proceed`
- `1. Yes`, `2. No`
- `Esc to cancel`

#### Codex 向け検出

- `approval`, `approve`, `allow`, `sandbox`, `tool call`, `apply_patch` などの語
- `continue`, `cancel`, `proceed`, `run this` などのプロンプト語
- `Bash(...)`, `apply_patch(...)`, `exec_command(...)` などのツールシグネチャ
- 末尾付近に `2.` / `3.` 選択肢があること

抽出値:

- `needsApproval`
- `approvalOptions`
  2 または 3
- `approvalCommand`
  末尾付近のツール呼び出し要約

### 6.9 セッション・ウィンドウ・ペイン管理

#### セッション一覧

`GET /sessions`

- `tmux list-sessions`
- 返却値:
  - `name`
  - `windows`
  - `attached`
  - `active`

#### ペイン一覧

`GET /windows`

- 現在セッション内の全ペインを列挙
- 各ペインについて provider を再判定
- 返却値:
  - `windowIndex`
  - `windowName`
  - `paneIndex`
  - `command`
  - `provider`
  - `active`
  - `target`

#### セッション切替

`POST /session`

- `currentTarget = session`
- 対象セッションのアクティブウィンドウへ論理的に切替

#### ペイン切替

`POST /window`

- 推奨入力: `{ "target": "session:window.pane" }`
- 後方互換: `{ "index": number }`

#### セッション新規作成

`POST /session/create`

- セッション名は英数字、`-`, `_` のみ許可
- 起動ディレクトリは指定値、未指定時はホーム
- 実処理: `tmux new-session -d -s <name> -c <dir>`

### 6.10 ファイル・ディレクトリ参照

#### ディレクトリ一覧

`GET /dirs`

- 基準ディレクトリ配下のサブディレクトリ一覧を返す
- hidden directory は除外
- New Session ダイアログ用

#### ファイル一覧

`GET /files`

- 現在ペインの `pane_current_path` を基準に動作
- 相対 `dir` 指定でディレクトリ移動
- hidden file は除外

この API は「現在ディレクトリとその親/子孫の移動」を許容する実装であり、厳密なサンドボックスではない。

#### ファイル検索

`GET /files/search?q=...`

- 基準は現在ペインの `pane_current_path`
- `find` でファイル名検索
- hidden directory 除外
- 最大 50 件

### 6.11 スキル・コマンド収集

`GET /commands` は provider ごとに返却内容を切り替える。

#### Claude

- 組み込みコマンドを固定配列で返す
  - `/help`
  - `/clear`
  - `/compact`
  - `/cost`
  - `/status`
  - `/init`
  - `/memory`
  - `/review`
  - `/doctor`
  - `/login`
  - `/logout`
  - `/bug`
  - `/config`
- 追加で ancestor 上の `.claude/skills` から skill 定義を収集
- `SKILL.md` / `instructions.md` に対応
- 返却時の prefix は `/`

#### Codex

- ancestor 上の `.claude/skills` と `.codex/skills` の両方を探索
- さらにユーザー環境上の Codex plugin cache 配下の plugin skill を探索
- 返却時の prefix は `$`
- plugin skill は `$plugin:skill` 形式へ正規化

#### スキル定義の読み取り

- frontmatter の `name`, `description` を優先
- `description` がなければ本文先頭行から要約

### 6.12 ステータス API

`GET /status`

返却値:

- `session`
- `windowIndex`
- `windowName`
- `command`
- `provider`
- `currentTarget`

ヘッダー表示や現在 provider 表示の基準になる。

### 6.13 PWA 補助

#### Manifest

- `/manifest.json` をサーバー生成
- `display: standalone`
- `start_url: /`

#### Service Worker

- `/sw.js` をサーバー生成
- キャッシュ名: `cc-remote-v1`
- 静的キャッシュ対象:
  - `/`
  - `/icon.svg`
- 一部 API は SW の `respondWith` 対象外とし、ネットワーク直通にする

## 7. クライアント詳細設計

### 7.1 画面構成

画面は大きく以下で構成される。

1. ヘッダー
   接続状態、provider、文字サイズ、リフレッシュ、現在セッション情報、ビルド番号
2. ターミナル表示領域
   ANSI HTML または Markdown 風整形結果を描画
3. 承認カード
   provider が承認入力待ちと推定された場合に表示
4. クイックアクション
   Enter, Tab, Esc, Ctrl+C などの送信ボタン
5. セッション/ペインタブ
   tmux の操作対象を切り替える
6. 入力エリア
   Skills, File, テキストエリア, Send

### 7.2 主状態

ルート画面コンポーネントが主状態を保持する。

代表 state:

- `connected`
- `terminalHtml`
- `terminalPlain`
- `needsApproval`
- `approvalCommand`
- `approvalOptions`
- `inputText`
- `panes`
- `sessions`
- `status`
- `currentTarget`
- `currentProvider`
- `fileBrowserOpen`
- `commandPaletteOpen`
- `newSessionOpen`
- `fontScaleIndex`

### 7.3 初期化と定期同期

初期表示時に以下を実行する。

- `loadPanes()`
- `loadSessions()`
- `loadStatus()`
- `EventSource("/stream")` 接続

加えて、5 秒間隔で一覧系データを再取得する。

### 7.4 端末表示方式

表示元データは SSE の `html` / `plain`。

描画ルール:

- 基本は `html` をそのまま `dangerouslySetInnerHTML` で描画
- provider が `claude` または `codex`
- かつ `plain` に Markdown らしい記法がある

この条件を満たすと `renderMarkdownLikeHtml()` を通して、以下のブロックを整形表示する。

- 見出し
- 箇条書き
- 番号リスト
- 引用
- コードフェンス

この処理はフル Markdown パーサではなく、tmux ログに対する軽量ヒューリスティック変換である。

### 7.5 自動スクロール

- 端末末尾付近にいる場合のみ自動追従
- ユーザーが上にスクロールした場合は追従停止
- 再度末尾近くに戻ると追従再開

### 7.6 文字サイズ設定

全体文字サイズは `fontScaleIndex` で制御する。

- 候補値: `0.9`, `1.0`, `1.1`, `1.2`, `1.3`
- 保存先: `localStorage("cc-remote-font-scale")`
- 適用方法: CSS 変数 `--app-font-scale`

設計意図:

- ブラウザズームではなく、アプリ側の文字サイズ設定として扱う
- レイアウト崩れを抑えつつ、全体の可読性を調整する

### 7.7 承認 UI

`needsApproval === true` の場合に承認カードを表示する。

表示要素:

- provider バッジ
- 抽出した `approvalCommand`
- `1`, `2`, `3`, `Esc` 相当の操作ボタン

実際の入力は `/key` API 経由で tmux に送る。

### 7.8 Skills パレット

スキル選択ダイアログは provider を受け取り、`/commands?provider=...` を取得する。

仕様:

- Claude: `/` 系コマンド + skill
- Codex: `$` 系 skill
- 選択時は `insertText` を入力欄へ挿入

UI 上のボタン表記は `/` ではなく `Skills`。

### 7.9 File Browser

ファイル選択ダイアログは以下の 2 モードを持つ。

- ディレクトリ移動しながら選ぶ
- 検索で絞る

選択したパスは入力欄へ挿入する。用途はプロンプト内でファイル参照を渡すためであり、アップロード機構ではない。

### 7.10 New Session

新規セッション作成ダイアログは新しい tmux セッションを生成する UI である。

機能:

- セッション名入力
- 開始ディレクトリ選択
- `/dirs` から候補取得
- `/session/create` 実行後、親画面へ反映

## 8. API 詳細仕様

### 8.1 GET API

| パス | 概要 | 主な返却 |
|---|---|---|
| `/stream` | tmux 出力の SSE 配信 | `html`, `plain`, `provider`, `needsApproval` |
| `/sessions` | tmux セッション一覧 | `sessions`, `currentTarget` |
| `/windows` | 現在セッション内ペイン一覧 | `panes`, `currentTarget` |
| `/status` | 現在対象の要約状態 | `session`, `windowIndex`, `command`, `provider` |
| `/files` | ファイル一覧 | `cwd`, `dir`, `files` |
| `/files/search` | ファイル検索 | `cwd`, `files` |
| `/commands` | provider 対応コマンド/スキル一覧 | `provider`, `commands` |
| `/dirs` | ディレクトリ一覧 | `current`, `dirs` |
| `/manifest.json` | PWA manifest | manifest JSON |
| `/icon.svg` | アプリアイコン | SVG |
| `/sw.js` | service worker | JS |

### 8.2 POST API

| パス | 入力 | 概要 |
|---|---|---|
| `/send` | `{ text }` | 現在対象へ本文送信 + Enter |
| `/key` | `{ key }` | 許可済みキーのみ送信 |
| `/window` | `{ target }` or `{ index }` | ペイン切替 |
| `/session` | `{ session }` | セッション切替 |
| `/session/create` | `{ name, dir }` | セッション新規作成 |

### 8.3 `/key` 許可キー

- `Enter`
- `Tab`
- `Escape`
- `Up`
- `Down`
- `Left`
- `Right`
- `C-c`
- `C-d`
- `C-z`
- `C-l`
- `C-a`
- `C-e`
- `y`
- `n`
- `q`
- `Space`
- `BSpace`
- `1`
- `2`
- `3`

## 9. 主要画面フロー

### 9.1 初期表示

1. ブラウザが `index.html` を取得する
2. `App` が `sessions`, `windows`, `status` を取得する
3. SSE 接続を開始する
4. サーバーが tmux 内容変化を検知するとクライアントへ push する
5. クライアントが端末表示を更新する

### 9.2 メッセージ送信

1. ユーザーが入力欄へ文字を入れる
2. Send ボタン押下
3. クライアントが `POST /send` を呼ぶ
4. サーバーが provider を判定する
5. `tmux send-keys -l` で文字送信
6. `codex` の場合のみ 120ms 待つ
7. `tmux send-keys Enter`
8. 次回 SSE 更新で出力を反映

### 9.3 承認応答

1. サーバーが tmux 出力から承認待ちを検知
2. SSE に `needsApproval=true` を含める
3. クライアントが承認カードを表示
4. ユーザーが `1`, `2`, `3`, `Esc` などを押す
5. クライアントが `POST /key`
6. tmux 上の CLI に応答が送られる

### 9.4 Skills 挿入

1. ユーザーが Skills ボタンを押す
2. スキル選択ダイアログが provider を見て `/commands?provider=...` を呼ぶ
3. 候補一覧を表示
4. 選択した `insertText` を入力欄へ入れる
5. ユーザーが必要に応じて追記し送信する

### 9.5 新規セッション作成

1. ユーザーが新規セッション UI を開く
2. `/dirs` で候補ディレクトリ取得
3. 名前と開始ディレクトリを指定
4. `POST /session/create`
5. tmux に新規セッション生成
6. `currentTarget` をそのセッションへ切替
7. 一覧再取得で UI 更新

## 10. provider 別仕様

### 10.1 Claude

- provider 名: `claude`
- Skills/Commands の prefix: `/`
- 組み込みコマンド一覧あり
- 承認検出は `Yes/No`, `Do you want to proceed` 系文言が中心

### 10.2 Codex

- provider 名: `codex`
- Skills の prefix: `$`
- 組み込みコマンド一覧は返さず、skill 中心
- plugin cache 上の skill も収集対象
- 送信時は Enter 前に 120ms 待機
- 承認検出は tool call / sandbox / apply_patch 系文言中心

### 10.3 Unknown

- provider 不明時のフォールバック
- 送信は通常の本文 + Enter
- 承認検出は Codex 風を先に試し、該当しなければ Claude 風を試す

## 11. 非機能設計

### 11.1 性能

- 端末キャプチャ周期は 300ms
- 一覧系更新は 5 秒周期
- tmux 実行は同期式のため、重い処理や tmux 遅延があると描画応答に影響する

### 11.2 可用性

- SSE 切断時はクライアントが 3 秒後に再接続する
- 画面リロードで復旧可能
- サーバー再起動時も tmux 側セッションは維持される

### 11.3 保守性

- サーバーは単一ファイルで把握しやすい
- 一方で責務が集約しており、API 拡張や provider 増加で肥大化しやすい

### 11.4 セキュリティ

- 認証・認可は未実装
- tmux へキー送信できるため、公開範囲の制御が必須
- ファイル参照 API は厳密サンドボックスではない
- 運用時は LAN/VPN 範囲の限定、あるいはリバースプロキシ側での制御が前提

## 12. 制約・既知課題

- `currentTarget` が全クライアント共有であり、ユーザー単位の独立操作はできない
- Markdown レンダリングはヒューリスティックであり、完全な Markdown 互換ではない
- provider 判定はテキストベースのため、CLI 表示変更で誤判定しうる
- 承認検出もヒューリスティックであり、将来の UI 変更に弱い
- tmux コマンドが同期式で、負荷が高いと UI 更新に遅れが出る
- ファイル検索は `find` ベースであり、大規模ディレクトリでは遅くなる可能性がある

## 13. 今後の拡張候補

- クライアントごとの `currentTarget` 分離
- Markdown レンダリングの強化
- provider ごとの承認状態判定器の分離
- スキル一覧のカテゴリ表示
- ファイルブラウザのアクセス制御強化
- 操作ログ保存
- 認証導入
- ファイル閲覧・簡易編集機能（14.4 参照）
- ホストシステムモニター（13.1 参照）

### 13.1 ホストシステムモニター

ホストマシンの状態をクライアント画面に常時表示する機能。ヘッダー右上等に固定配置し、ターミナル表示やページ遷移に関係なく常に見える状態にする。

**表示候補**:
- CPU 温度
- CPU 使用率
- メモリ使用量 / 空き
- スワップ使用量
- GPU 温度 / 使用率（該当する場合）
- ロードアベレージ

**実装方針**:
- サーバー側に `/system-stats` エンドポイントを追加。数秒間隔でポーリングまたは SSE に相乗り
- Linux の `/sys/class/thermal/`, `/proc/meminfo`, `/proc/stat` 等から取得
- クライアント側はヘッダーにコンパクトなバッジ/インジケーターとして表示
- 閾値超過時に色を変える（例: CPU温度 80℃以上で赤）

## 14. アーキテクチャ: tmux capture-pane 方式 vs PTY 直接接続方式

現在のアーキテクチャと、将来的に検討しうる代替アーキテクチャの比較。

### 14.1 現行方式: tmux capture-pane ポーリング

サーバーが 300ms 間隔で `tmux capture-pane` を実行し、ANSI 出力をサーバー側で HTML に変換して SSE で配信する。入力は `tmux send-keys` で送る。

**メリット**:
- tmux のセッション管理・ペイン管理・デタッチ/アタッチがそのまま使える
- CLI 側に一切手を入れずに動作する（Claude, Codex, Gemini 等なんでも操作可能）
- 実装がシンプル（サーバー側は exec + 文字列処理のみ）

**デメリット**:
- ポーリング間隔（300ms）による遅延の下限がある
- ANSI エスケープが行境界をまたぐため、行単位の DOM 差分更新ができない
- `dangerouslySetInnerHTML` による全体置換が必要（仮想 DOM の恩恵なし）
- append モードで HTML 文字列が肥大化するリスク（現在は replace ベースで対処）

### 14.2 代替方式: PTY + xterm.js + WebSocket

CLI プロセスの PTY（疑似端末）ストリームを直接 WebSocket でクライアントに転送し、クライアント側の xterm.js がターミナルレンダリングを担当する。

**メリット**:
- リアルタイム描画（ポーリング遅延なし）
- xterm.js が ANSI 解釈・差分描画・スクロールバッファを全て管理
- ChatGPT 等の AI サービスのストリーミング表示に近い体験
- サーバー側の ANSI→HTML 変換が不要

**デメリット**:
- tmux が提供するセッション管理・ペイン管理・デタッチを自前で実装する必要がある
- xterm.js のバンドルサイズ（約 400KB gzip）
- WebSocket の接続管理、再接続ハンドリング
- 複数ペインの同時表示・切り替えの UX 設計が必要

### 14.3 移行を検討するモチベーション

現時点で体感上の問題は少ないが、以下の状況になれば移行の検討が合理的になる:

- **描画遅延が問題になる場合**: CLI の出力が高速で、300ms ポーリングでは取りこぼしや遅延が体感できるとき（例: 大量のログ出力、高速なストリーミング応答）
- **双方向操作が必要になる場合**: リサイズ追従、マウスイベント、コピー＆ペーストなど、`send-keys` では表現しきれない操作が求められるとき
- **tmux 依存を外したい場合**: tmux なしの環境（コンテナ、リモートサーバー等）でも動かしたいとき
- **複数クライアントの独立表示**: 複数のブラウザから同じセッションに接続し、それぞれが独立したスクロール位置・表示状態を持ちたいとき

逆に、tmux のセッション/ペイン管理を活用し続ける限り、現行方式のコスパは高い。

### 14.4 現行方式の既知の限界: エディタ操作

capture-pane 方式はテキスト送信＋承認で完結する AI CLI 操作には十分だが、vim 等のターミナルエディタでは本質的に厳しい:

- **表示がホスト側のペインサイズに固定される**: クライアント側で独立してスクロールできない。ファイルを開いていても、ホスト側の表示範囲外は見えない
- **操作が困難**: vim のモーダル操作やキーバインドを send-keys + モバイルタッチで再現するのは非現実的
- **リサイズ非対応**: クライアントの画面サイズとホスト側ペインサイズが独立しているため、表示が崩れる

この問題は PTY + xterm.js 方式でも部分的にしか解決しない（リサイズ追従は可能になるが、モバイルでの vim 操作自体が困難な点は変わらない）。

**対応方針**: ターミナル内エディタに頼らず、cc-remote 自体にファイル閲覧・簡易編集機能を独立した UI として持つ。現在のファイルブラウザ（`@` 参照挿入）を拡張し、ファイル内容の表示・編集・保存を可能にする方向が現実的。

## 15. 補足

本アプリケーションは「AI プロバイダと直接通信する Web クライアント」ではなく、「tmux 上の対話型 CLI を遠隔制御する薄い操作レイヤ」である。この前提を崩さない限り、Claude や Codex 以外の CLI も provider 判定と UI 差分吸収を追加することで同じ枠組みに載せられる。
