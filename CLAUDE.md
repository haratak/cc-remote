# CC Remote

スマホからClaude Codeをtmux経由で遠隔操作するWebツール。

## 構成

- `server.js` — Node.js HTTPサーバー（標準モジュールのみ）。API + `client/dist/` 配信
- `client/` — Vite + React + TypeScript + shadcn/ui

## ビルド

```bash
cd client && npm run build
```

**重要: クライアント側のコード（`client/src/` 以下）を修正したら必ず `npm run build` を実行すること。**

ビルド時は `client/vite.config.ts` の `__BUILD_VERSION__` をインクリメントする（`v6` → `v7` など）。

## サーバー起動

```bash
node server.js          # デフォルトセッション "0"
node server.js obsidian # セッション指定
```

systemd user service（`~/.config/systemd/user/cc-remote.service`）で自動起動設定済み。

## HTTPS（PWA用）

```bash
sudo tailscale serve --bg 7888
```

`https://haratarch-1.taildf46b.ts.net/` でアクセス可能。
