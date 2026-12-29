# Task 4 監査とローカル検証

## 設計

- Jolt 1.1.2 / C++ 5.7.0、単スレッド・非 SIMD の既存 WASM を使用。追加パッケージはありません。
- SI、Y-up。頭 28 g は 12 g の芯と 4 g の放射パッド4個、胴 8 g、手足各 1 g で合計 40 g です。仰向けで身長軸を Z 方向に配置します。
- パッドは芯に向かう SliderConstraint で接続し、ストロークを 0〜12 mm に制限します。位置モーターは 42 Hz、減衰比 0.7 です。周囲の形状そのものが動きます。見た目の頂点変形は使いません。
- 全身の隣接衝突を含む同一個体内の衝突を無効化しました。別個体、爪、床、シールドとは衝突します。3体配置では個体ごとに異なるグループ ID を使います。
- 首と手足は SwingTwistConstraint、爪は接線軸の HingeConstraint です。爪は Dynamic で、目標角とトルク上限で駆動します。ガントリーのみ Kinematic です。
- 爪の広い角丸面で接触を作ります。摩擦は ContactListenerJS から設定し、素金属 0.35、シリコン 0.75、床 0.30、ぬい同士 0.60 です。
- 圧縮はパッドのスライダー変位です。ジョイント異常は許容ストロークを超えた量、柔軟関節のアンカー・角度制限逸脱、爪ヒンジのアンカーずれから算出します。
- 把持包囲は3本の爪先の X/Z 平面上の三角形と重心位置で判定します。

## 実物 API

参照先は `node_modules/jolt-physics/dist/types.d.ts` です。

| API | 確認内容 |
|---|---|
| SixDOFConstraintSettings | 存在。MakeFreeAxis、MakeFixedAxis、SetLimitedAxis を公開。SixDOFConstraint に SetLimitsSpringSettings、GetMotorSettings、SetMotorState、SetTargetPositionCS があります。 |
| SwingTwistConstraintSettings | 存在。mNormalHalfConeAngle、mPlaneHalfConeAngle、mTwistMinAngle、mTwistMaxAngle、mMaxFrictionTorque、スイング／ツイストの MotorSettings を公開。 |
| ConeConstraintSettings / PointConstraintSettings | 存在。今回の圧縮にはスライダーを採用し、回転の柔軟性には SwingTwist を採用しました。 |
| SpringSettings | mMode、mFrequency、mDamping、mStiffness を公開。FrequencyAndDamping は有効質量により換算剛性が変わります。 |
| HingeConstraintSettings | mHingeAxis1/2、mNormalAxis1/2、mLimitsMin/Max、mNumVelocityStepsOverride、mNumPositionStepsOverride、mMotorSettings を使用。トルク限界は MotorSettings.mMinTorqueLimit / mMaxTorqueLimit です。 |
| GroupFilterTable / CollisionGroup | GroupFilterTable(inNumGroups)、CollisionGroup(filter, groupID, subGroupID) が存在します。個体内は同じサブグループです。 |
| BoxShape | 半寸法と凸半径を指定。外形の半寸法を事前減算せず、半径を最小半寸法の半分以下に制限します。適用値はレポートに記録します。 |
| ContactListenerJS | OnContactAdded / Persisted はポインターで接触設定を受け取ります。mCombinedFriction を書き込みます。接触ソルバー確定力の JS コールバックは使用できず、反力は運動量収支から算出します。 |
| MotionProperties | GetInverseInertiaDiagonal と GetInertiaRotation を取得。質量・慣性は MassAndInertiaProvided で明示し、主慣性比を最大 4:1 に制限します。 |

反力は head と3本爪の Y 運動量変化率から、スライダーのモーター・位置リミット力積、重力、線形減衰を差し引きます。接触がないステップの残差も監査します。接触点ごとの力ではありません。

## 慣性と圧縮の実測

P0 の各部品について、取得した逆主慣性の代表値は下表のとおりです。単位は kg・m² の逆数です。全個体の検証では要求した主慣性とのずれが 2% 未満であることを検査します。

| 部品 | 質量 | 逆主慣性 |
|---|---:|---|
| 芯 | 12 g | 199681 / 215517 / 235849 |
| パッド各4個 | 各4 g | 484183 / 547845 / 1602564 |
| 胴 | 8 g | 331492 / 331492 / 370370 |
| 手足各4個 | 各1 g | 13745705 / 13745705 / 41666668 |

重力を無効にした独立校正で芯とパッドに反対向きの 1 N を加えました。実際の形状位置から測った圧縮は 120 Hz で 4.78453 mm、240 Hz で 4.78553 mm でした。実把持時の圧縮は接触位置や力に依存します。

120 Hz の T2-A P0 で3本の開き角は約 0.487 rad、閉じ動作中の最小角は約 0.264 / 0.220 / 0.109 rad でした。全試験の非接触残差最大は 120 Hz で 0.00261 N、240 Hz で 0.00615 N 未満でした。

## ローカル結果

Node による Jolt WASM ヘッドレス検証です。各ケースは P0〜P4 の5件です。別途 A/P0 の再現性2回は両周波数で差 0 mm でした。

| 周波数 | T2-A | T2-B | T2-C | スイート合計 |
|---|---:|---:|---:|---:|
| 120 Hz | 3/5 | 0/5 | 4/5 | 9/17 |
| 240 Hz | 3/5 | 0/5 | 5/5 | 10/17 |

T2-A の一部は圧縮帯域外です。T2-B は復元率 90% に届かず、一部で速度上限も超えました。120 Hz の B/P0 は復元率 46.6%、最大重心速度 1.633 m/s、240 Hz は 51.3%、1.532 m/s でした。両条件で落下は検知しました。120 Hz の C/P2 は移動量不足でした。これらを合格扱いにしていません。

| 120 Hz | Jolt Step のみ平均 / p95 / 最大 |
|---|---|
| 1体、17ラン | 0.498 / 0.924 / 8.795 ms |
| 3体、60秒の模擬時間 | 0.883 / 1.897 / 11.177 ms |

3体ストレスは10サイクルを完走し、中心の個体を10回持ち上げました。WASM ヒープ容量は各サイクルで 128 MiB でした。3体を10回生成・破棄した後の空き領域はすべて 133059304 bytes でした。容量の不変だけでリーク不存在を証明するものではありません。

ビルド、サブパス配信確認、Rapier の既存148ラン一致、Jolt の既存4条件各37ラン完走、12回のエンジン切替検証を実行しました。既存 Jolt 試験の合否は既存基準による結果であり、全件合格を意味しません。GPU の GLMem と Safari 実機は未確認です。

## Task 5 向け読み取り調査

Rapier 0.21.0 の `dynamics/soft_body.d.ts` に SoftBody、SoftBodyDesc、SoftBodySolver が存在します。SoftBodyDesc.volumetric(vertices: Float32Array, indices: Uint32Array, cellSize: number, skinned?: boolean): SoftBodyDesc | null と SoftMeshBinding.skinned() が公開されています。RigidBodyType.SoftFrame は列挙値で、isSoftFrame() も存在します。SpringImpulseJoint と JointData.spring も存在します。SoftFrame、SpringJoint という名前のクラス、および volumetric_skinned という名前の API は確認できません。Rapier 実装は変更していません。

## 再検証

Windows のプロジェクト直下で以下を実行します。

```powershell
npm run build
node scripts/verify-pages-build.mjs
node scripts/verify-plush-physics.mjs
node scripts/verify-plush.mjs --hz=120
node scripts/verify-plush.mjs --hz=240
node scripts/verify-plush.mjs --stress
node scripts/verify-rapier-regression.mjs
node scripts/verify-jolt.mjs
node scripts/verify-engine-lifecycle.mjs
npm run dev -- --host
```

PC ブラウザで `/?test=t2` を開き、Run T2 Suite、Stress Loop、爪表面切替、3体配置、手動操作、Dispose Test (x10)、Copy Report を確認してください。試験1は `/?test=t1&engine=rapier` または `/?test=t1&engine=jolt` です。

iPhone Safari は公開済みの対象ビルドが用意できた場合に `https://<user>.github.io/<repo>/?test=t2` を開きます。縦横回転、設定ポップオーバー、3D表示、スイート、ストレス、Dispose Test、Copy Report を確認してください。実機の FPS と物理時間は PC の測定値から推定できません。今回、公開操作は行っていません。
