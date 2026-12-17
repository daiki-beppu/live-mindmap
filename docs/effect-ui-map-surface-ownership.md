# Effect UI の map surface の状態所有と child component 化の判断

Issue #2211 の設計メモ。結論は **現行の親 component が `MapSurfaceStored` を持つ構造を維持する**。`mapSurface` を child component へ切り出す大規模な移行はしない。

## 状態所有と購読寿命

| 状態・購読 | 現在の所有者 | 表示切替での扱い | child component 化すると |
|---|---|---|---|
| `snapshot` | 親（meeting は live feed、review は再生時刻の timeline） | 入力データの変化で再計算する。画面状態として保存しない | child の props になるだけで所有は変わらない |
| `speakerNames` | 親（live feed / review timeline） | 入力データの変化で再計算する。画面状態として保存しない | child の props になるだけで所有は変わらない |
| `mode` | 親（`live` / `review` / `still`） | 画面種別で決まる。人の操作で切り替わる状態ではない | child の props になるだけで所有は変わらない |
| `camera` | `MapSurfaceStored` | map/timeline の表示切替では保持する。自動追従・手動移動・ズームを失わない | child の寿命が表示切替で切れると初期化されるため、結局親へ戻す必要がある |
| `viewing`（選択・畳みの状態を含む） | `MapSurfaceStored` | map/timeline の表示切替では保持する。選択と畳みはノードを跨いで意味を持つ | child の寿命が切れると初期化されるため、親へ戻す必要がある |
| `motion` | `MapSurfaceStored` | snapshot 切替のアニメーション中だけ保持する | child 化で途中 unmount するとアニメーションが途切れる |
| `pointer` / `nodePress` / `gestureScale` / `scrollAxisLock` | `MapSurfaceStored` | 操作中だけ保持する。表示切替で積極的に残す必要はないが、操作中の切替で中断しない現在の挙動を変えたくない | child の寿命に縛られ、操作中にキャンセルされる可能性がある |
| `size` / `cssNodeHeights` | `MapSurfaceStored` | DOM 計測からの派生キャッシュ。再計測できる | child の DOM 寿命と一致するので child に置きやすいが、単独では分離する価値が小さい |
| `idleStamp` | `MapSurfaceStored` | idle 演出の世代管理。操作や反映で進む | child の寿命に縛られると世代が巻き戻る可能性がある |
| animation frame 購読 | `subscriptions(model)` が `motion` がある間だけ作る | `motion` の寿命と一致する | child component 内でも同じ寿命にできる |
| pointer 購読 | `subscriptions(model)` が `pointer` がある間だけ作る | ドラッグ中だけ document listener を持つ | child component 内でも同じ寿命にできる |
| idle 購読 | review 側の `makeSubscriptions` が待機中だけ作る | 親の再生状態と `idleStamp` に従う | child へ移すと review 固有の時間軸を child が知る必要がある |

## 判断

child component 化は採用しない。理由は次の 3 点。

1. `MapSurfaceStored` は重複した派生状態ではなく、camera・選択・畳み・操作・アニメーションという画面の可変状態だけを集めたものである。`mode`・`snapshot`・`speakerNames` を omit しているのは、それらが親の入力データから決まる派生値で、保存すると二重所有になるからである。
2. 分離したい DOM 計測と購読だけなら child 化できるが、表示切替で残すべき状態は結局親に残る。状態を親に残したまま child へ view だけ分けると、Model の一部を props として組み立て直す層が増え、現在の reducer の所有関係より分かりにくい。
3. meeting と review は同じ `sessionLayout` / `mapSurface` の reducer を共有し、Story・Scene・E2E が map/timeline 切替、選択、畳み、カメラ、字幕、音声再生の操作を現在の component 境界で固定している。child component 化は振る舞いを改善せず、移行リスクだけが大きい。

## Model 拡張の規則

現行構造を維持する代わりに、次の規則を守る。

- `MapSurfaceModel` に足す状態は、map surface 自身の可変状態だけにする。
- `snapshot`・`speakerNames`・`mode` を `MapSurfaceStored` に戻さない。親のデータから計算する値は omit を維持する。
- `size`・`cssNodeHeights` のような再計測できる値は保存してよいが、真の入力は DOM 計測であり、他の状態からコピーしない。
- camera・選択・畳みなど、表示切替で残す状態を child component のローカル状態へ移さない。
- 共有 reducer に足すイベントは meeting/review 両方で意味を持つものに限る。片方だけのイベントは親側でさばく。

## 将来 child component 化を再検討する条件

次のどれかが起きたときだけ、小さく切る移行を別 issue で検討する。

- map surface が meeting/review 以外の画面でも独立して開閉されるようになり、component の寿命自体を画面状態として管理したい。
- DOM 計測や gesture の責務が大きく増え、view/reducer ではなく interaction layer として分離する価値が出る。
- Effect UI の child component が親所有 Model の一部を自然に受け取り、購読だけを局所化できる形ができる。

その場合の切り分けは、まず pointer/animation frame 購読と DOM 計測だけを child へ移し、camera・選択・畳みは親に残す。保護する操作は、map/timeline 切替後の選択とカメラ保持、畳み状態、ドラッグ中の pointerup/cancel、snapshot 更新中のアニメーション、review の音声再生に追従する snapshot 切替で、既存の Story/Scene/E2E をそのまま通す。
