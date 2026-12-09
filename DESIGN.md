# DESIGN.md · 久遠真 Live2D 调参台

阶段 3 写 `src/ui/` 之前先读这份。它是规则，不是历史；来龙去脉和每项选择的出处见 `docs/ryugi/specs/2026-12-09-kuonshinlive2d-design.md` 指向的定稿文档（2026-12-09 Sin 批准）。

## 1. 方向：夜路仪表

- **产品：** Sin 在 Mac Mini 前看着久遠真调 18 个参数，眼睛一直在角色身上，调参台只在需要时被读一眼。
- **性格：** 冷静、精确、不抢戏。
- **世界：** 十点半以后回寝室的夜路，月光从右上方来。界面灰阶是近中性的石墨（色相 296°，色度为方向原值 × 0.4），夜紫只留在角色身上；唯一的强调色是发梢的月光奶白 `#f6ead0`。
- **时刻：** 舞台本身：近黑的夜里，右上方落下一点月光，照在她身上。
- **签名：** 每条滑块轨道上默认值的位置有一颗月光色小四角星；双击滑块回到它。正式图形向 Sin 要图，到之前用 Lucide `sparkle` 8px 占位。

审美锚点：Vercel Geist · Colors（10 档语义色阶）、Unicorn Studio（舞台边小号灰字元信息）、Rauno Freiberg（单一强调色、高频操作不加动画）。

## 2. Tokens

**唯一来源：** `src/ui/styles/tokens.css`，内容与下面的代码块一字不差；Tailwind 4 用 `@theme inline` 引用这些变量。组件里不出现任何裸色值、裸尺寸、裸时长。

**主题：** V1 固定深色，`<html data-appearance="dark">` 写死，不跟随系统、不做切换。浅色值保留在 token 里备用，V1 不验收。

**色阶用法（Geist）：** gray 1–3 是组件底（默认 / 悬停 / 按下），4–6 是边框（默认 / 悬停 / 激活），7 强对比底，8 弱文字，9 次文字，10 主文字；bg-1 是页面与调参台，bg-2 是舞台。alpha 档只在需要透出背后舞台时用。颜色角色名写在 `:root, [data-appearance]` 上，让每个带明暗属性的元素重新解析（否则嵌套的深色区块会拿到浅色值）；与明暗无关的 token 只写在 `:root`。

```css
:root,
[data-appearance='light'] {
  --gray-bg2: #ebebed;
  --gray-bg1: #f7f6f8;
  --gray-1: #f0f0f2;
  --gray-2: #ebebed;
  --gray-3: #e6e6e9;
  --gray-4: #dbdade;
  --gray-5: #cecdd2;
  --gray-6: #bebdc3;
  --gray-7: #8d8b94;
  --gray-8: #6a6772;
  --gray-9: #4d4b55;
  --gray-10: #151419;
  --gray-alpha-1: rgba(21, 20, 25, 0.03);
  --gray-alpha-2: rgba(21, 20, 25, 0.05);
  --gray-alpha-3: rgba(21, 20, 25, 0.07);
  --gray-alpha-4: rgba(21, 20, 25, 0.1);
  --gray-alpha-5: rgba(21, 20, 25, 0.14);
  --gray-alpha-6: rgba(21, 20, 25, 0.2);
  --color-surface-raised: #ffffff;
  --color-accent: #3b2f5c;
  --color-accent-hover: #4a3d70;
  --color-on-accent: #f6ead0;
  --color-negative: #c62f36;
  --color-warning: #9a5b00;
  --color-positive: #117a45;
  --color-scrim: rgba(21, 20, 25, 0.32);
  --shadow-float: 0 8px 24px rgba(21, 20, 25, 0.08), 0 0 0 1px rgba(21, 20, 25, 0.08);
  --shadow-active: 0 1px 2px rgba(21, 20, 25, 0.06);
  --stage-moonlight: transparent;
}

[data-appearance='dark'] {
  --gray-bg2: #0b0a0d;
  --gray-bg1: #111015;
  --gray-1: #19171e;
  --gray-2: #1e1c24;
  --gray-3: #222029;
  --gray-4: #2e2c36;
  --gray-5: #3a3742;
  --gray-6: #484650;
  --gray-7: #6a6772;
  --gray-8: #898692;
  --gray-9: #a8a6af;
  --gray-10: #ebeaee;
  --gray-alpha-1: rgba(235, 234, 238, 0.03);
  --gray-alpha-2: rgba(235, 234, 238, 0.05);
  --gray-alpha-3: rgba(235, 234, 238, 0.07);
  --gray-alpha-4: rgba(235, 234, 238, 0.1);
  --gray-alpha-5: rgba(235, 234, 238, 0.14);
  --gray-alpha-6: rgba(235, 234, 238, 0.2);
  --color-surface-raised: #1e1c24;
  --color-accent: #f6ead0;
  --color-accent-hover: #fff6e2;
  --color-on-accent: #110e1b;
  --color-negative: #f2726f;
  --color-warning: #e9b764;
  --color-positive: #5fcf98;
  --color-scrim: rgba(11, 10, 13, 0.64);
  --shadow-float: 0 0 0 1px #2e2c36;
  --shadow-active: inset 0 1px 0 rgba(235, 234, 238, 0.06);
  --stage-moonlight: rgba(246, 234, 208, 0.07);
}

/* 颜色角色名：在每个带 data-appearance 的元素上重新解析，深色里不会拿到浅色值 */
:root,
[data-appearance] {
  --color-stage: var(--gray-bg2);
  --color-bg: var(--gray-bg1);
  --color-surface: var(--gray-1);
  --color-surface-hover: var(--gray-2);
  --color-surface-active: var(--gray-3);
  --color-separator: var(--gray-4);
  --color-border-hover: var(--gray-5);
  --color-border-active: var(--gray-6);
  --color-strong: var(--gray-7);
  --color-text-tertiary: var(--gray-8);
  --color-text-secondary: var(--gray-9);
  --color-text: var(--gray-10);
  --color-fill: var(--gray-alpha-2);
  --color-hairline-on-stage: var(--gray-alpha-4);
  --color-focus: var(--color-accent);
}

/* 与明暗无关的 token 只放在根上，子元素继承 */
:root {
  --font-ui: 'Geist Variable', 'PingFang SC', -apple-system, system-ui, sans-serif;
  --font-mono: 'Geist Mono Variable', ui-monospace, 'SF Mono', monospace;
  --font-voice: 'LXGW WenKai', 'PingFang SC', serif;
  --font-body: var(--font-ui);
  --type-title: 500 14px/20px var(--font-ui);
  --type-body: 400 13px/20px var(--font-ui);
  --type-label: 400 12px/16px var(--font-ui);
  --type-readout: 400 12px/16px var(--font-mono);
  --type-caption: 400 12px/16px var(--font-mono);
  --type-chip: 400 14px/20px var(--font-voice);
  --type-voice: 400 14px/22px var(--font-voice);

  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --space-10: 40px;
  --panel-padding: 16px;
  --section-gap: 12px;

  --size-panel: 360px;
  --size-row: 32px;
  --size-control: 28px;
  --size-lock: 24px;
  --size-readout: 44px;
  --size-icon: 16px;
  --size-icon-sm: 14px;

  --radius-float: 10px;
  --radius-control: 6px;
  --radius-inner: 4px;

  --motion-quick: 140ms cubic-bezier(0.22, 1, 0.36, 1);
  --motion-float: 200ms cubic-bezier(0.22, 1, 0.36, 1);
  --motion-layout: 320ms cubic-bezier(0.22, 1, 0.36, 1);
  --float-blur: 0px;
}

/* 窄屏（< 768px）：触控尺寸 */
@media (max-width: 767px) {
  :root {
    --size-row: 44px;
    --size-control: 40px;
    --size-lock: 40px;
  }
}
```

### 各 token 的用途

| Token | 用途 |
| --- | --- |
| `--color-stage` | 舞台底（画布容器背景） |
| `--stage-moonlight` | 舞台右上月光：画布容器背景叠 `radial-gradient(ellipse 70% 60% at 92% -6%, var(--stage-moonlight), transparent 70%)` |
| `--color-bg` | 页面、调参台底 |
| `--color-surface` / `-hover` / `-active` | 分段控件底、开关轨道；悬停；按下、开关关闭态轨道 |
| `--color-surface-raised` | 提示、tooltip、舞台说明卡、窄屏抽屉 |
| `--color-separator` / `--color-border-hover` / `--color-border-active` | 分区线与控件描边；描边悬停；描边激活、抽屉把手 |
| `--color-strong` | 禁用拇指、强对比底 |
| `--color-text` / `-secondary` / `-tertiary` | 主文字与滑块拇指；读数、未选档位、滑块已填充段；分区标题、舞台角标、计数 |
| `--color-accent` | **只用于**当前镜头档位、当前表情、开着的开关、锁定标识、默认值星标、焦点环 |
| `--color-accent-hover` / `--color-on-accent` | 选中项悬停；强调色上的字与开关圆点 |
| `--color-negative` / `--color-warning` / `--color-positive` | 加载失败原因；未检测到人脸的圆点；角标「面捕中」 |
| `--gray-alpha-5` | 滑块轨道未填充段 |
| `--color-scrim` | 预留模态遮罩（V1 抽屉非模态，不用） |
| `--font-mono` + `tabular-nums` | 所有数字：读数、计数、角标 |
| `--font-voice`（霞鹜文楷） | 只用在久遠真「说话」的地方：表情名、提示正文、舞台说明卡正文；只用 14px 及以上 |
| `--type-title` / `-body` / `-label` | 面板与提示标题；开关名、参数名、按钮；分区标题、文字按钮、提示行 |
| `--type-readout` / `-caption` / `-chip` / `-voice` | 参数读数与计数；舞台角标；表情名；提示与说明卡正文 |
| `--panel-padding` / `--section-gap` | 调参台左右内边距；分区间距 |
| `--size-row` / `--size-control` / `--size-lock` | 滑块行、开关行、分组头；按钮、分段、表情格；锁定标识槽位（窄屏 44 / 40 / 40） |
| `--size-readout` | 读数固定宽度（`-30.0` 实测 36px） |
| `--radius-float` / `-control` / `-inner` | 浮层、说明卡、抽屉顶角；按钮与分段外框（10 − 4）；分段选中块（6 − 2） |
| `--shadow-float` / `--shadow-active` | 浮层边界（深色只是 1px 边，不用投影）；按下态 |
| `--float-blur` | 保持 0：不用背后模糊（会让 WebGL 舞台每帧多做一次模糊） |
| `--motion-quick` / `-float` / `-layout` | 开关、选中、悬停；提示进出（淡入 + 上移 8px）；面板收起 / 展开 |

实测对比度（深色）：主 / 次 / 弱文字对页面 15.8 / 7.9 / 5.3 : 1，弱文字对组件底 5.0、对舞台 5.5；失败色对浮层 5.9，提醒 9.2，运行中对页面 9.8。

## 3. 字体、间距、圆角、动效

- 字体只有三种：Geist Variable（界面，中文落到苹方）、Geist Mono Variable（数字）、霞鹜文楷 `lxgw-wenkai-webfont@1.7.0`（说话处）。不用斜体，不用大写英文标签。
- 间距全部在 4px 网格上：4 / 8 / 12 / 16 / 20 / 24 / 32 / 40。同组内的间距小于组与组之间。
- 圆角按嵌套关系算：内 = 外 − 内边距，最小 4。除浮层、按钮、分段、表情格外，其它东西不加圆角；调参台贴边，不加圆角。
- 深色里分层靠表面台阶 + 1px 边，不靠投影；分组靠一行组头和间距，不套卡片。
- 动画只动 `transform` 和 `opacity`；一条曲线 `cubic-bezier(0.22, 1, 0.36, 1)`。不做动画的东西：参数读数、帧率、锁定标识出现、分组展开收起、键盘触发的操作。`prefers-reduced-motion` 下提示只淡入，面板收起瞬时。
- 镜头档位切换的 350–450ms 缓动和 `setViewportInset` 的 400ms 缓动都在引擎里，界面不再叠动画。

## 4. 版式

| 页面类型 | 舞台 | 调参台 | 浮层与角标 |
| --- | --- | --- | --- |
| 桌面（视口宽 ≥ 768） | 画布永远铺满视口，展开与收起都不改尺寸（不重建 drawing buffer） | 右侧浮层，宽 `--size-panel`（360）、满高；头部 48（「久遠真」+ 弱文字「Live2D」）；内容在面板内部滚动；收起用 `transform: translateX(100%)` + `--motion-layout` | 收起按钮钉在页面右上 `right 8px, top 10px`，28 × 28，展开与收起同坐标，收起后带 `--color-surface-raised` 底与 `--shadow-float`；角标左上 `left 20px, top 16px`；提示在舞台**可见区**底部居中，距底 24 |
| 窄屏（视口宽 < 768） | 画布铺满整屏 | Base UI Drawer 非模态底部抽屉，吸附三档 112px / 50% / 90%；顶角 `--radius-float`，把手 36 × 4（`--color-border-active`）；没有面板头和收起按钮；触控尺寸 44 / 40 / 40 | 角标同桌面；提示贴在抽屉上方 16 |

**引擎构图（`setViewportInset`）：**

- 桌面面板展开时调用 `setViewportInset({ right: 360, bottom: 0 })`，收起时 `{ right: 0, bottom: 0 }`。在 `attach` 之后、模型就绪之前先调用一次展开值，这样打开页面时角色不会横向滑动。
- 窄屏在抽屉吸附到某一档后调用一次 `{ right: 0, bottom: min(抽屉高度, 视口高 × 50%) }`；拖动过程中不逐帧调用。抽屉超过半屏后构图不再缩小，直接盖住角色。
- 半身构图：呆毛到腰占可见高度 90%，水平居中在可见区。

## 5. 组件

### 5.1 按钮与镜头档位

- 镜头档位：Base UI ToggleGroup 单选，两档「半身 / 全身」，选中是月光底（`--color-accent` + `--color-on-accent`），外框 `--radius-control`、选中块 `--radius-inner`、内边距 2。
- 图标按钮（重置镜头、收起面板）：28 × 28，图标 16，必须有 `aria-label` 和 Base UI Tooltip。重置镜头紧贴档位右侧，只把缩放归 1.00、平移归零，不换档。
- 文字按钮「重置参数」：在「参数」分区标题右侧；只清全部滑块锁并把物理强度归 1.00，不动表情、眼镜、镜头和输入模式。
- 提示里的主次按钮：主「重试」实色（`--color-text` 底）在右，次「关闭」细边。
- **从不：** 普通动作按钮用月光色；图标按钮没有名字；镜头做成下拉。

### 5.2 参数滑块行（18 条）

- 一行四列：名称 72、原生 `input type="range"` 轨道自适应、读数 `--size-readout` 右对齐、锁槽 `--size-lock`。名称只写中文，Cubism 原名放在悬停提示里。
- **镜像：** 没锁定时，`src/ui/live-readouts.ts` 每秒最多 30 次读 `engine.readParams(buf)`，直写 `input.value`、`--fill` 与读数文本；显示值没变就不碰 DOM；用户正在拖的那条不回写。不经过 React。
- **锁定：** 拖动或键盘改值调用 `engine.setParam`；是否锁定从 `state.lockedParams` 回读；锁定时锁槽亮出月光色锁，点锁调用 `unlockParam`。没锁定时锁槽留空，不显示开锁图标。
- **双击：** 调用 `setParam(id, 默认值)`，回到星标位置并保持锁定。
- **读数格式：** 转头、抬头、歪头、转身、前倾、侧身 1 位小数带正负号（`+12.5`）；`[-1, 1]` 参数 2 位小数带正负号（`+0.32`）；`[0, 1]` 参数与物理强度 2 位小数不带符号（`1.00`）。瞬时切换，不做滚动动画。
- **键盘：** ← → 步进（角度类 0.1，其余 0.01），Shift + ← → 大步进（角度类 5，其余 0.1，需补 keydown）；焦点环画在拇指上（`0 0 0 2px var(--color-bg), 0 0 0 4px var(--color-focus)`）。
- **物理强度：** 读 `state.physicsScale`、写 `setPhysicsScale`，没有锁；锁槽照留，保证读数列对齐。
- 拇指：12px，`--color-text`；悬停 4px `--gray-alpha-4` 圈，拖动 6px `--gray-alpha-5` 圈。轨道 2px，已填充段 `--color-text-secondary`。模型未就绪时整列禁用，读数保持最后的值。
- **从不：** 读数不定宽；数字滚动动画；每行都摆开锁图标。

### 5.3 开关与输入模式

- 顺序：眼镜、鼠标跟随、自动演示、摄像头面捕。Base UI Switch 28 × 16，开 = 月光底 + `--color-on-accent` 圆点，`--motion-quick`。眼镜默认关、鼠标跟随默认开。
- 三个模式开关的选中态全部由 `state.inputMode` 派生，界面不维护第二套状态：打开鼠标跟随 / 自动演示调用 `setInputMode`，摄像头面捕调用 `toggleCameraTracking(true / false)`，关掉当前开着的模式调用 `setInputMode('manual')`。三个都关 = 手动。
- 面捕启动中（`cameraTracking.phase === 'initializing'`）：开关开着但半透明、不可再点，标签后跟弱文字「启动中…」，不新增一行。
- 面捕报错时引擎把开关和模式退回之前的状态，界面只弹降级提示（5.6）。
- **从不：** 两个模式同时开着；失败后开关停在开；换成单选或分段（表达不了「全关」）。

### 5.4 表情预设格

- 5 格一行等宽、间距 4：平静求真、好奇、认真专注、微愣、困倦疲惫；`--type-chip`；高 `--size-control`。Base UI ToggleGroup 单选，选中是月光底，默认平静求真。
- 点表情调用 `setExpression`，不动眼镜。自动演示中高亮跟着时间轴走，点表情会退出演示（引擎处理）。
- 面捕中整组禁用、去掉高亮，「表情」标题行右侧写弱文字「面捕时表情跟着你的脸走」——写在标题行里，不新增一行，下面的滑块不挪；关掉面捕后恢复之前的表情。
- **从不：** 折成两行；加表情符号或彩色；面捕时还能点。

### 5.5 折叠分组

- 五组：头部 3、眼部 6、眉部与口型 4、身体与呼吸 4、物理 1。组头是一行（箭头 14 在左、组名、右侧 mono 计数），没有卡片和边框。Base UI Collapsible，整行可点，`aria-expanded` 同步。
- **首次打开 5 组全部展开**，18 条一次铺开；超出视口的部分在面板内部滚动，舞台不动。
- 展开收起不做动画。收起的组里有锁定参数时，组头在计数前显示月光色锁和锁定条数。
- **从不：** 每组套卡片；展开时做高度动画；收起后看不出里面锁了参数。

### 5.6 浮层提示

- **面捕降级提示**（`cameraTracking.phase === 'degraded'`）：Base UI Toast，宽 320、`--radius-float`；标题「面捕没有打开」，正文一句原因（`--type-voice`），按钮「关闭」（`dismissCameraTrackingError`）与「重试」（`toggleCameraTracking(true)`）。不自动消失；`INSECURE_CONTEXT` 只给「关闭」。
- **未检测到人脸**（`phase === 'active' && !faceDetected`）：高 28 的状态条，`--color-warning` 圆点 +「未检测到人脸」，无按钮。「连续 1 秒」由引擎判断，界面看到 `faceDetected` 变化就立即显示或隐藏。
- **面捕启动中：** 状态条「正在打开摄像头…」，成功后消失，失败换成降级提示。
- 位置：舞台可见区底部居中，距底 24（窄屏贴抽屉上方 16）；同一时刻最多一条，新的替换旧的；进出用 `--motion-float`（淡入 + 上移 8px）。
- **从不：** 红色通栏；叠好几条；降级提示几秒后自己消失。

| 错误码 | 正文（`{之前的模式}` = 鼠标跟随 / 自动演示 / 手动） |
| --- | --- |
| `NO_CAMERA` | 没找到摄像头，已切回{之前的模式}。 |
| `PERMISSION_DENIED` | 摄像头权限被拒绝了，已切回{之前的模式}。在地址栏允许摄像头后可以重试。 |
| `DEVICE_BUSY` | 摄像头被别的应用占着，已切回{之前的模式}。关掉那个应用再重试。 |
| `INSECURE_CONTEXT` | 这个页面不是 https 或 localhost，浏览器不让开摄像头。 |
| `MODEL_LOAD_FAILED` | 面捕模型 15 秒内没加载完，已切回{之前的模式}。 |

### 5.7 舞台角标

- 内容：`镜头 · 倍率 · 帧率 fps · 输入模式`，例如「半身 · 1.00× · 60 fps · 鼠标跟随」。
- 输入模式取值：鼠标跟随、自动演示、手动、面捕启动中、面捕中；「面捕中」整段 `--color-positive` 并带圆点（摄像头在用时必须看得见）。输入模式放在**最后一段**，字数变化不推动前面的数字。
- 倍率取 `stats.cameraZoom`，两位小数加 ×，5ch 右对齐（跟 30Hz 读数循环直写）；帧率取 `stats.fps` 滚动平均整数，3ch 右对齐（Advisor (a) 勘误：本机 100Hz+ 屏幕实测三位数帧率，原 2ch 会溢出触发 AC-19 推挤），每 500ms 写一次 DOM；镜头档位与输入模式来自 `getState()`。倍率与帧率和读数一样直写 DOM，不进 React。
- `--type-caption`、`--color-text-tertiary`，左上 `left 20px, top 16px`，`pointer-events: none`。模型加载中只显示「半身 · 1.00×」；不支持 WebGL2 时整行隐藏。
- **从不：** 放右上角（那是收起按钮）；加底色做成 HUD 卡片；帧率每帧刷新。

## 6. 页面状态

| 状态 | 引擎信号 | 舞台 | 调参台 |
| --- | --- | --- | --- |
| 模型加载中 | `load.status === 'loading'` | 不显示角色；可见区中央 160 宽细线循环滑动（reduced-motion 下静止）+ 弱文字「正在加载模型」 | 整体禁用（内容 40% 不透明、不可点） |
| 正常 | `ready`、`inputMode === 'pointer'` | 角色半身；角标「… · 鼠标跟随」 | 可用，5 组全部展开 |
| 收起 · 纯观赏 | 同上 | 可见区变整屏，角色缓动到中间 | 滑出；只剩右上浮动展开按钮 |
| 模型加载失败 | `load.status === 'error'` | 可见区中央说明卡（`--color-surface-raised`、宽 360）：标题「模型没加载出来」，正文「引擎报了下面这个错，修好文件后点重试。」，`--color-negative` 等宽显示引擎 `message` 原文；`retryable` 时有「重试」（`retryLoad`） | 禁用 |
| 不支持 WebGL2 | `load.status === 'unsupported_webgl2'` | 说明卡：「这个浏览器打不开 WebGL2」+「久遠真要用 WebGL2 渲染。换新版 Chrome、Edge 或 Safari 再打开。」无按钮；角标隐藏 | 禁用 |
| 面捕初始化中 | `cameraTracking.phase === 'initializing'` | 状态条「正在打开摄像头…」；角标模式段「面捕启动中」 | 面捕开关「启动中…」；表情组禁用 |
| 面捕运行中 | `phase === 'active'`、`faceDetected` | 角标模式段绿色「● 面捕中」 | 鼠标跟随关、面捕开；表情组禁用 |
| 未检测到人脸 | `phase === 'active'`、`!faceDetected` | 状态条「● 未检测到人脸」 | 同运行中 |
| 面捕降级提示 | `phase === 'degraded'` | 降级提示（5.6 文案表） | 面捕开关已回关，之前的模式恢复 |

流程：加载中 →（完成）正常 /（WebGL2 不可用）不支持 /（失败）加载失败 →（重试）加载中；正常 ⇄ 收起；正常 →（打开面捕）初始化 →（就绪）运行中 ⇄（1 秒无人脸 / 人脸回来）未检测到人脸；初始化 →（5 种错误之一）降级提示 →（关闭）正常。窄屏同一套状态，调参台换成底部抽屉。

**稳态要求：** 上表任意两个状态之间切换，调参台里所有滑块、开关、表情格和收起按钮的屏幕坐标都不变（AC-19）；状态文字只能写进已有的行或浮层，不新增文档流里的行。

## 7. 依赖引擎的约定

界面依赖以下引擎行为（由 Main 在 `TechStack.md` 确认）：

1. `setViewportInset({ right, bottom })` 为必需方法；画面出第一帧之前的调用直接生效，之后每次调用用 400ms 镜头曲线缓动。
2. WebGL2 上下文用 `alpha: true`，每帧清成透明；舞台底色与月光由界面画在画布容器上。
3. `faceDetected` 已包含「连续 1 秒」防抖。
4. 加载失败的 `message` 原样展示，界面不解析。
5. 角标读 `stats.cameraZoom` 与 `stats.fps`。

## 8. 不要这样

- 盒子套盒子：面板里再套卡片、分组外再加边框。
- 月光色用在选中 / 锁定以外的任何地方。
- 用渐变、发光、模糊玻璃、投影营造「高级感」；深色里靠台阶和 1px 边分层。
- 甜美卖萌：粉蓝配色、表情符号、可爱插画、感叹号。
- 读数、角标数字不定宽，或做成逐位滚动；任何状态文字把控件往下推。
- 逐帧改画布容器宽高；为面板收起开第二个 JS 动画循环。
- 用 CSS 或 SVG 画插图类素材（四角星正式图形、角色相关图形）：向 Sin 要图。

## 9. 发布前清单

- [ ] 组件里没有裸色值、裸尺寸、裸时长；新增的值先进 `src/ui/styles/tokens.css`。
- [ ] 一条 Vitest 守卫：扫描 `src/ui/` 下除 `styles/tokens.css` 外的 `.ts/.tsx/.css`，出现 `#rgb`、`#rrggbb`、`rgb(`、`rgba(` 字面量即失败。
- [ ] 深色下所有文字对其底色 ≥ 4.5 : 1。
- [ ] 1440 × 900 与 390 × 844 下无裁切、无重叠、无横向滚动条。
- [ ] 读数、角标数字段定宽；第 6 节任意两状态切换，控件坐标偏移 0px。
- [ ] 展开 / 收起面板时画布容器尺寸不变；动画只动 `transform` 与 `opacity`。
- [ ] 每个图标按钮有名字；键盘能走完所有控件，焦点环可见。
- [ ] 每个实现好的状态截图，与画板 `artboard/kuonshinlive2d-design-system` 的「整页 · 桌面」`d-*` 和「整页 · 窄屏」`n-*` 对应板逐张对比（画板上的角色是母版抠图预览，舞台以真实 WebGL 渲染为准）。
