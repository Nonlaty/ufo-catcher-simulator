# UFO Catcher Simulator — Task 0

Three.js の WebGL2 描画、WASM 配信、Dedicated Worker、固定タイムステップ、共通計測を確認する小さな PoC です。物理エンジンとクレーン操作は未実装です。

## Windows で起動

Node.js 22 と npm を用意し、PowerShell でこのフォルダを開きます。

1. `npm install` で依存関係を取得します。
2. `npm run build` で TypeScript 型チェックと Vite ビルドを実行します。成功時は `dist/.nojekyll` と `dist/wasm/probe.wasm` が生成されます。
3. `npm run preview -- --host` または `npm run dev -- --host` を実行し、表示された Local URL をブラウザで開きます。終了は Ctrl+C です。
4. 箱、平行バー、影が表示され、エラーバッジが 0 であることを確認します。WASM の Content-Type、SIMD の実際の判定値、Worker Transferable、crossOriginIsolated を HUD で確認します。SIMD が false でも描画と Worker 検証は動作します。
5. Dispose Test (x10) を押し、ログの geometries / textures が増加していないことを確認します。Re-run EnvProbe で再検証できます。
6. Copy Report を押します。クリップボードが使えない場合は、全選択できるテキスト欄が開きます。レポートには UA、画面サイズ、プローブ、性能統計、時系列、ログが含まれます。共有前に内容を確認してください。
7. Start / Stop Session で計測と心拍監視を切り替えます。異常終了の疑似テストを押すと再読み込みされ、前回の記録を示すバナーが表示されます。

WASM バイナリは `node scripts/generate-probe.mjs` で再生成できます。検証用の `add(2, 3)` は 5 を返します。

## GitHub Pages の準備

公開前にファイルと公開内容を確認してください。リポジトリの Settings → Pages → Build and deployment → Source を GitHub Actions に設定します。承認後に main ブランチへ Push すると、ワークフローが `npm ci` とビルドを実行し、dist を公開します。Actions の deploy ジョブから公開 URL を確認できます。手動実行も可能です。

Vite は `base: './'` を使用します。WASM は public 配下の独立ファイルとして配信されます。ストリーミングが失敗した場合は ArrayBuffer で再試行し、経路とエラーをレポートに記録します。COOP / COEP や SharedArrayBuffer は必要ありません。

## iPhone Safari で確認

公開後、Safari で `https://<user>.github.io/<repo>/` を開きます。

1. アドレスバーの展開・収納時も箱、バー、影と操作ボタンが見えることを確認します。
2. HUD の WASM が OK かつ Content-Type が application/wasm、Worker Transferable が OK であることを確認します。SIMD はブラウザの実際の true / false を記録してください。通常の Pages 配信では crossOriginIsolated は false です。
3. エラーバッジが 0 であることを確認します。
4. Dispose Test (x10) を押し、ログで geometries / textures が増えていないことを確認します。
5. Copy Report でコピーまたはテキスト欄の表示を確認します。
6. 異常終了の疑似テストを押し、再読み込み後に警告バナーが出ることを確認します。直前ログをコピーできます。

問題があれば、エラーパネルと Copy Report の内容を共有してください。

## 計測の意味

- フレーム統計は直近 600 フレームとセッション全体を集計します。1% low は遅い方から 1% のフレーム時間の平均の逆数です。百分位は nearest-rank 法です。
- 1 分ごとのサマリーは計測したフレーム時間の累積に基づきます。バックグラウンド復帰時は時計をリセットします。
- Render ms は `renderer.render` の CPU 側の経過時間です。GPU の実行時間は測定していません。
- SubstepsClamp は 5 サブステップに到達したフレーム数です。上限を超える滞留ステップは破棄します。
- 物理ステップ時間、貫通、ジョイント乖離、吹っ飛びはすべて `N/A (Task 1+)` です。
- 心拍は 10 秒ごとに localStorage に保存します。正常停止は Stop Session で記録します。警告は未完了記録の存在を示し、終了原因は特定しません。

## 検証状況

型チェックと本番ビルド、生成ファイルの存在を確認しています。デスクトップのプレビューで描画、WASM / Worker、解放テスト、コピー操作、疑似再読み込みを確認できます。iPhone Safari と GitHub Pages 上の動作は公開後の実機確認が必要です。
