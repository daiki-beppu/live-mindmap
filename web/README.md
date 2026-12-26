# web

マップとタイムラインを描く表示用のブラウザアプリ。ライブ中はサーバーが WebSocket で送るスナップショットを受け取り、自前の表示面（Effect UI）で描く（差分はサーバー側で適用する）。終了時の見返し HTML（`map.html`・`map-audio.html`）や `map.png` 撮影用の描画もこのパッケージからビルドする。

```sh
# 1 つ目のターミナル: 再生（--realtime で等速。既定のポートは 4319、LIVE_MINDMAP_PORT で変更）
pnpm --filter @live-mindmap/server cli play test/fixtures/short.transcript.json --realtime
# 2 つ目のターミナル: ブラウザアプリ（/ws を再生側へ proxy する）
pnpm --filter @live-mindmap/web dev
```

ライブのセッションでは、ルートで `pnpm dev` を実行すると、サーバーとこの表示が並行して起動する（使い方はルートの README）。
