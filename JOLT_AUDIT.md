# Task 2 Jolt 監査とローカル検証

## 配布物と初期化

`jolt-physics` は npm ラッパー **1.1.2** に固定しています。C++ コアは **5.7.0**、コミット `1a14e5e68d25c425a70fd1f04dcad21339176615` です。ラッパーの [1.1.2 のビルド設定](https://github.com/jrouwe/JoltPhysics.js/tree/1.1.2)と [コアのバージョン定義](https://github.com/jrouwe/JoltPhysics/blob/1a14e5e68d25c425a70fd1f04dcad21339176615/Jolt/Jolt.h)を確認しました。

公式パッケージの単スレッド分離版 `jolt-physics/wasm` を選択しました。単スレッド SIMD 版は配布されていないため SIMD は無効です。`SharedArrayBuffer` や COOP/COEP は不要です。`?url` で WASM を参照し、Vite の `base: './'` で相対配信します。プラグインは追加していません。ローダーは `instantiateWasm` で `instantiateStreaming` を試し、失敗時に複製した Response の `arrayBuffer()` を使います。

`node_modules/jolt-physics/dist` の主な配布物の実測サイズは以下です。型定義の共通本体は `types.d.ts` です。

| ファイル | バイト |
|---|---:|
| jolt-physics.wasm.js | 970,094 |
| jolt-physics.wasm.wasm | 2,027,832 |
| jolt-physics.multithread.wasm.js | 976,830 |
| jolt-physics.multithread.wasm.wasm | 2,469,718 |
| jolt-physics.wasm-compat.js | 3,235,858 |
| jolt-physics.multithread.wasm-compat.js | 3,822,289 |
| jolt-physics.debug.wasm-compat.js | 12,221,033 |
| jolt-physics.debug.multithread.wasm-compat.js | 15,330,187 |
| jolt-physics.js | 5,486,734 |
| types.d.ts | 207,227 |

本番ビルドには Jolt の分離 WASM 1 個と、ラッパーを含む遅延読み込み JS 1 個だけを出力します。Vite は Emscripten の `node:module` をブラウザ向けに外部化する警告と、大きい JS チャンクの警告を出します。ビルドは成功しています。

## 実物 API と制約

監査対象はインストール済みの `node_modules/jolt-physics/dist/types.d.ts` と実行時の WASM です。

| 対象 | 確認内容 |
|---|---|
| ワールド | `new JoltInterface(settings)`、`Step(dt, collisionSteps)`、`GetPhysicsSystem()`、`GetBodyInterface()`。`GetPhysicsSettings()` / `SetPhysicsSettings(settings)` と要求された `mPenetrationSlop`、`mSpeculativeContactDistance`、`mNumVelocitySteps`、`mNumPositionSteps`、`mBaumgarte`、`mPointVelocitySleepThreshold`、`mMinVelocityForRestitution` は存在します。Stage A は既定値を維持します。 |
| 形状 | `BoxShapeSettings(halfExtent, convexRadius?, material?)`、`CapsuleShapeSettings(halfHeight, radius, material?)`、`StaticCompoundShapeSettings` / `MutableCompoundShapeSettings`、`AddShapeShape(position, rotation, shape, userData)`、`OffsetCenterOfMassShapeSettings(offset, shapeSettings)` と `OffsetCenterOfMassShape(shape, offset)` が存在します。箱の半寸法は外形です。半径を事前減算しません。2 mm 爪の半径は 0.5 mm にクランプします。 |
| 質量 | `MassProperties.mMass`、`mInertia`、`ScaleToMass(mass)`、`EOverrideMassProperties_CalculateInertia` / `EOverrideMassProperties_MassAndInertiaProvided` が存在します。実装は後者で明示設定し、`GetInverseInertiaDiagonal()` と `GetInertiaRotation()` から実値を記録します。 |
| 剛体 | `BodyCreationSettings(shape, position, rotation, motionType, layer)`、`EMotionType_*`、`EMotionQuality_LinearCast`、`mEnhancedInternalEdgeRemoval`、`mAllowSleeping`、`ActivateBody(id)` が存在します。Stage B の睡眠閾値はワールド全体に適用します。 |
| 関節 | `HingeConstraintSettings`、`SliderConstraintSettings`、`mNumVelocityStepsOverride`、`mNumPositionStepsOverride`、`MotorSettings`、`SetMotorState`、`SetTargetAngle` / `SetTargetPosition` / `SetTargetVelocity` が存在します。`SetForceLimit` / `SetTorqueLimit` は存在せず、`mMinForceLimit` / `mMaxForceLimit` と `mMinTorqueLimit` / `mMaxTorqueLimit` を設定します。 |
| 摩擦・反発 | `PhysicsSystem.SetCombineFriction` / `SetCombineRestitution` は公開されていません。`ContactListenerJS.OnContactAdded` / `OnContactPersisted` の `ContactSettings.mCombinedFriction` / `mCombinedRestitution` を設定します。反発は Average、摩擦は Rapier の結合規則に合わせます。 |
| 接触力 | `OnContactSolved` と接触ペア別の確定インパルスは公開されていません。`sEstimateCollisionResponse` は使用せず、ステップ後のクレーン Y 運動量収支から接触反力を算出します。詳細は下記を参照してください。 |
| 独立深度 | `NarrowPhaseQuery.CollideShape(shape, scale, centerOfMassTransform, settings, baseOffset, collector, broadPhaseFilter, objectLayerFilter, bodyFilter, shapeFilter)` と `CollideShapeResult.mPenetrationDepth` を使用します。`CollisionDispatch` の直接呼び出しは使用できません。`currentDist = -mPenetrationDepth`、Jolt で取得できない `contactDist` / `solverContactDist` は null です。裏抜け判定は共通実装を使用します。 |
| 原点 | `Body.GetPosition()` を形状原点として使用します。`GetCenterOfMassPosition()` は重心位置なので描画や判定には使いません。 |

## Y 接触反力の計測

`Step(dt, 1)` 前後で head・left・right の重心 Y 運動量を合計します。ステップ後の `GetTotalLambdaMotor()` と `GetTotalLambdaPositionLimits()` を合算して dt で割り、スライダーの Y 力に換算します。両方とも正符号が head の +Y に対応することを、非接触移動と下限への単独移動で実測しました。

接触があったステップでは `max(0, ΔP/dt − Fslider − Fgravity − Fdamping)` を使います。重力は両アームに作用し、head の重力係数は 0 です。減衰力はステップ前のアーム運動量に `−0.05` を掛けて近似します。接触のないステップは出力を 0 にします。これは可動部全体の正味の Y 反力です。接触ペア別の力や水平成分は取得できません。`forceMagnitude`、`maxForce`、`contactForce` も Jolt では上向き Y 成分のみです。

`parameters()` の `momentumRate`、`sliderForce`、`gravityForce`、`dampingForce`、`residual` に直近ステップの収支を N 単位で記録します。位置制限力積と接触フラグも記録します。速度減衰の離散化や接触通知の有無により誤差が残り得ます。

`node scripts/diagnose-jolt-momentum.mjs` で符号と非接触残差を再確認できます。Stage B の非接触区間の最大絶対残差は 120 Hz で約 0.00181 N、240 Hz で約 0.00091 N でした。下限力積の符号テストも正符号で RMS 約 0.00184 N でした。

摩擦の確認は `node scripts/verify-jolt-friction.mjs` で実行できます。テスト用バンドル内だけで箱とシリコンバー間の摩擦を変更しました。`mCombinedFriction` の読み戻しは 0.90 / 0.10、T1-D P0 Stage B 120 Hz の滑りはそれぞれ 28.670 / 139.786 mm、最大ヨー角は 59.294° / 33.161° でした。通常実装の摩擦と T1-D の条件は変更していません。

## SI 慣性監査

P0 の箱の指定質量は 0.25 kg、アームは Stage A 0.08 kg、Stage B 0.22 kg です。実行時のアーム局所逆慣性対角は Stage A で約 `(937.5, 50000, 937.5)`、Stage B で約 `(291.26, 736.20, 291.26)` でした。指定慣性から計算した値と整合し、今回の明示指定では 1 m 球相当への置換は観測していません。各実行の指定値と実値は Copy Report の `audit.inertia` に記録します。実装した凸半径は `audit.convexRadius` に記録します。

## 検証方法

Windows ではプロジェクト直下で `npm run build` を実行します。`npm run dev -- --host` で起動し、`?engine=jolt` または `?engine=rapier` を付けて開きます。試験設定でエンジン、Stage、爪厚、Hz を切り替え、Run T1 Suite、手動操作、Copy Report、Dispose Test を確認します。

ヘッドレス検証には以下を使用できます。

```text
node scripts/verify-jolt-loader.mjs
node scripts/verify-jolt.mjs
node scripts/verify-jolt.mjs --thin
node scripts/verify-engine-lifecycle.mjs
node scripts/verify-rapier-regression.mjs
node scripts/verify-pages-build.mjs
```

iPhone Safari では、既存の HTTPS 配信 URL に `?engine=jolt` を付け、試験設定を開いて左右の見切れと回転時の表示を確認してください。スイート、Copy Report、エラーログ、Dispose Test も確認します。実機と公開 URL の検証は別途必要です。

## 実行結果

型チェックと Vite ビルドは成功しました。`dist/.nojekyll` と `dist/wasm/probe.wasm` を確認しました。Jolt の JS チャンクと WASM はそれぞれ 936,943 / 2,027,832 バイトです。Rapier WASM は 3,292,228 バイトです。

ビルド出力の構成とサイズは以下のとおりです。ハッシュ部分はビルドごとに変わります。

| 出力 | バイト |
|---|---:|
| `.nojekyll` | 1 |
| `index.html` | 560 |
| `assets/echoWorker-*.js` | 215 |
| `assets/index-*.css` | 6,185 |
| `assets/index-*.js` | ビルドごとに変動 |
| `assets/jolt-physics.wasm-*.wasm` | 2,027,832 |
| `assets/joltLoader-*.js` | 936,943 |
| `assets/rapier_wasm3d_bg-*.wasm` | 3,292,228 |
| `assets/rapier-*.js` | 104,005 |
| `wasm/probe.wasm` | 41 |

ローカル HTTP サーバーでリポジトリ名のサブパスを再現し、相対 URL と 3 個の WASM の MIME・ストリーミングコンパイル、probe の `add(2, 3) = 5` を確認しました。実際の GitHub Pages 配信は未検証です。

Node 上で実際のアダプタと共通判定を使用した 37 ランスイートの結果です。合格数には先頭の再現性確認 2 ランを含みます。合否は暫定基準です。

| 設定 | 120 Hz | 240 Hz |
|---|---:|---:|
| Stage A 2 mm | 8 / 37 | 10 / 37 |
| Stage B 5 mm | 32 / 37 | 32 / 37 |
| Stage B 2 mm | 32 / 37 | 32 / 37 |

T1-A の P0 における停止時のフィルタ済み `stopForceN` を示します。

| 設定 | S0 N | S1 N | S2 N |
|---|---:|---:|---:|
| Stage A 120 Hz | 2.638 | 7.687 | 12.803 |
| Stage A 240 Hz | 4.364 | 9.286 | 13.379 |
| Stage B 120 Hz | 7.999 | 12.367 | 16.337 |
| Stage B 240 Hz | 8.316 | 12.316 | 16.316 |

Stage B の静的な力の目安はモーター上限とアームの重量の和で約 8.316 / 12.316 / 16.316 N です。120 Hz の S0 は停止時の中央値が約 0.317 N 低く、瞬間値とフィルタ値は一致しません。両 Hz で S0 < S1 < S2 を確認しました。

各スイートで WASM ヒープは 134,217,728 バイト、各ランの終了時に測った空き容量は 122,234,320 バイトで一定でした。12 回の Rapier / Jolt 交互生成・破棄でも Jolt の破棄後空き容量は一定でした。これらは短時間の観測です。長時間稼働のリーク不存在を保証するものではありません。

Jolt の streaming と MIME 不一致時の arrayBuffer フォールバックをローカルで検証しました。Rapier は HEAD の元アダプタと全 4 設定・計 148 ランの結果が一致しました。実測時間は比較対象から除外しています。

Jolt の T1-D は全設定で合格 0 件でした。Stage A では T1-C も合格 0 件です。現時点で物理挙動や比較精度が合格水準に達したとは判断できません。Windows ブラウザ操作、WebGL の Dispose Test、iPhone Safari 実機表示は未確認です。ブラウザ接続はタイムアウトし、Windows Computer Use は Chrome の使用を許可されませんでした。
