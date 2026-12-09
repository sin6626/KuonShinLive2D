# KuonShinLive2D 技术栈与接口契约

本文档锁定 KuonShinLive2D V1 的全量技术选型、标杆参考站、静态资源映射、离线资产工具链以及 `src/engine/index.ts` 公开 TypeScript 契约。本文档与冻结版 `PRD.md` 共同作为阶段 3 任务拆解与并行协作边界的唯一技术真相源。

## 1. 前端与视觉层技术栈（组合 A：月下工坊）

本节方案由 UI Agent 调研提案并经 Sin 拍板定案，记录于 `.workflow/master-approval.md`。

### 1.1 运行时与构建依赖清单

| 层 | 选型与锁定版本 | 工程依据 |
| --- | --- | --- |
| 包管理 | `pnpm`（严禁 `npm` 与 `npx`） | 复用本机 pnpm store 硬链接，控制磁盘空间占用 |
| 构建工具 | `vite@^8.4.2`、`@vitejs/plugin-react@^6.3.1` | Vite 8 默认 Rolldown 打包，冷启动与增量构建快；如为最大化复用本机 store 硬链接，可在初始化时钉死 `vite@8.3.4` |
| UI 框架 | `react@^19.3.1`、`react-dom@^19.3.1` | 仅承载低频离散状态渲染，与 pnpm store 已有版本硬链接复用（可按 store 钉死 `19.3.0`） |
| 类型系统 | `typescript@^7.0.2` | Go 原生编译器检查快；若构建或测试插件依赖 TS 5 JS API 导致阻断，立即退回 `typescript@^5.8` |
| 样式体系 | `tailwindcss@^4.3.5`、`@tailwindcss/vite@^4.3.5` | 直接映射 Ryugi 设计系统语义 Token 与 4px 基准网格 |
| 无障碍原语 | `@base-ui/react@1.9.0` | 直接薄封装 ToggleGroup、Switch、Collapsible、Drawer、Toast、Tooltip，不经 shadcn CLI 中转；与本机 pnpm store 1.9.0 硬链接复用 |
| 18 条参数滑块 | 原生 `<input type="range">` + `<output>` + 锁定按钮 | 满足 PRD §5 热路径约束：纯 TS 循环以 `<= 30Hz` 调用零分配 `readParams(Float32Array)` 直写 DOM 属性与 `--fill`，不触发 React 状态更新，保留浏览器原生指针捕获 |
| UI 动效 | 原生 CSS `transition` + `linear()` 曲线 + Base UI `data-starting-style` / `data-ending-style` | 仅动画 `transform` 与 `opacity` 合成器属性，不开第二个 JS 动画循环，主线程留给 WebGL2、Physics3 与 MediaPipe |
| 字体 | `@fontsource-variable/geist-mono@5.3.1`、`@fontsource-variable/geist@5.3.1`、系统 `PingFang SC`、`lxgw-wenkai-webfont@1.7.0` | Geist Mono 用于读数、FPS 与参数 ID（禁止斜体以规避 `vercel/geist-font#280`）；Geist Sans 加苹方做界面文字；霞鹜文楷仅点缀久遠真表情名、降级提示与状态文案（`>= 14px`，97 片按需加载，复用 pnpm store） |
| 图标 | `lucide-react@1.89.0` | 统一 `16px`、`absoluteStrokeWidth`、线宽 `1.5`；签名图形月牙与四角星严禁以 CSS 或 SVG 硬画 |

### 1.2 画布布局、面板折叠与视口偏置定案

经 Sin 批准的 Ryugi 书面设计定稿已锁定面板与画布协作方案：

- **全视口透明舞台：** 画布常驻全视口，WebGL2 上下文必须启用 `alpha: true` 并每帧清透明（`clearColor(0, 0, 0, 0)`）；舞台底色与月光背景 `--stage-moonlight` 统一由 UI 层在画布下层绘制。
- **桌面浮层面板与窄屏三档抽屉共用 `setViewportInset`：** 桌面端右侧调参台以 `translateX` 浮层展开与收起，移动端采用底部三档抽屉；UI 层统一调用引擎必需公开方法 `setViewportInset({ right, bottom })` 告知被遮挡的安全边距，使模型构图中心避开面板与抽屉。
- **首帧零跳变与运行态缓动：** `setViewportInset` 在首帧渲染前调用时立即生效不缓动，运行中变更才执行平滑过渡。严禁逐帧动画画布容器宽度导致 WebGL drawing buffer 反复重建。

### 1.3 明确禁用项

- 严禁安装 `npm` 或运行 `npx`。
- 严禁安装官方或第三方 Live2D 运行时（`live2dcubismcore`、`pixi-live2d-display` 等 `.moc3` 运行时）。
- V1 明确不安装：Next.js、React Compiler、shadcn CLI、Radix UI、Vaul（已停更）、Sonner、Motion、GSAP、Vercel AI SDK、AI Elements、coss ui、Kibo UI、Leva、Tweakpane、NumberFlow、zustand、霞鹜文楷屏幕阅读版大体积字体包。

## 2. 选定的标杆参考站（Taste Anchors）

以下 3 个站点由 Sin 选定，作为阶段 2 Ryugi 设计系统与阶段 3 UI 实现的长期审美锚点：

1. **[Vercel Geist · Colors](https://vercel.com/geist/colors)**：学习 10 档严格语义色阶分工（1 至 3 为组件背景、4 至 6 为边框、7 至 8 为高对比背景、9 至 10 为文字与图标）与 alpha 浮层纪律（边框只画一次，不叠加 alpha 边框），用于把夜紫底 `#110e1b` 展开为完整 10 档色阶与画布浮层透明层级。
2. **[Unicorn Studio](https://www.unicorn.studio)**：学习 WebGL 舞台角落无边框极简灰字元信息（单行呈现镜头、倍率与帧率）以及右侧检查器左对齐标签配右对齐等宽数值的干净布局，断点对齐桌面 `1440px` 与移动 `390px`。
3. **[Rauno Freiberg](https://rauno.me)** 与 **[Invisible Details of Interaction Design](https://rauno.me/craft/interaction-design)**：学习深色底配极克制单强调色的层次控制、拖动滑块指针移出控件不中断的捕获手感，以及高频读数与锁定状态去掉多余过渡动画的瞬时反馈原则。

## 3. 引擎、本地面捕与工程工具链

| 模块 | 选型 | 关键约束与说明 |
| --- | --- | --- |
| 2.5D 渲染与物理引擎 | 纯 TypeScript + 原生 WebGL2（GLSL ES 3.00） | 位于 `src/engine/`，零 UI 框架与第三方图形库依赖；WebGL2 上下文必须启用 `alpha: true` 且每帧清透明（舞台底色与 `--stage-moonlight` 由 UI 层绘制）；7 种纯函数过程式网格形变基元可脱离 WebGL 单测；眼白采用 WebGL2 Stencil 或离屏 Alpha 遮罩并内置 `#FF00FF` 调试模式；Physics3 求解器钳位 `dt <= 1/30s`；支持 `?seed=` 确定性伪随机 |
| 可选摄像头面捕 | `@mediapipe/tasks-vision@1.3.0` | 懒加载，仅用户开启**摄像头面捕**且成功获取 `MediaStream` 后动态加载；WASM 与 `face_landmarker.task` 全本地静态提供，运行时零外网请求；连续 1 秒未检测到人脸的防抖由引擎侧统一计算并输出至 `faceDetected`；三依赖可注入支持确定性单测 |
| 自动化测试 | `vitest@^5.1.2` | 覆盖纯函数网格形变、Physics3 收敛与抗发散、参数混合运算矩阵、RigManifest 校验、ARKit 52 夹具映射、三依赖注入失败桩与生命周期测试 |
| 离线资产管线 | Python 3 + Pillow (`>= 13.0`) + NumPy (`>= 2.0`) | 零 SciPy 依赖；包含 `scripts/register-masters.py`（双母版多尺度配准与融合参考图生成）与 `scripts/verify-parts.py`（AC-01 确定性验证与 `--self-test` 对照套件） |

## 4. 静态资源目录映射契约

开发态与构建态保持同一份路径真相源，避免复制大体积资产浪费磁盘空间，同时保证运行时零外网请求。

| 仓库真相源路径 | 浏览器访问 URL | 开发态提供方式 | 生产构建（`dist/`）策略 |
| --- | --- | --- | --- |
| `assets/parts/*.png` | `/assets/parts/<id>.png` | Vite 自定义轻量静态中间件直读 `assets/parts/` | 构建钩子仅复制 `assets/parts/*.png` 至 `dist/assets/parts/` |
| `assets/rig/shin.rig.json` | `/assets/rig/shin.rig.json` | Vite 静态中间件直读 `assets/rig/shin.rig.json` | 构建钩子仅复制 `shin.rig.json` 至 `dist/assets/rig/` |
| `public/mediapipe/models/face_landmarker.task` | `/mediapipe/models/face_landmarker.task` | Vite 原生 `public/` 直出 | Vite 自动复制到 `dist/mediapipe/models/` |
| `node_modules/@mediapipe/tasks-vision/wasm/*` | `/mediapipe/wasm/*` | Vite 静态中间件直读包内 `wasm/` 目录 | 构建钩子复制到 `dist/mediapipe/wasm/`，不入库不冗余拷贝至 `public/` |
| `assets/master/*`、`assets/rig/master-registration.json` | 不对浏览器暴露 | 仅限离线 Python 脚本使用 | 严禁打入 `dist/` |

`assets/rig/shin.rig.json` 内每个部件的 `texture` 字段统一使用相对路径 `assets/parts/<id>.png`。离线脚本按仓库根目录解析该路径，浏览器引擎按 `/${texture}` 加载，两套环境使用完全同一的路径字符串。

## 5. 冻结的 `src/engine/index.ts` 公开契约

`src/ui/` 仅允许从 `src/engine/index.ts` 导入符号，严禁深层导入 `src/engine/` 内部子模块。引擎挂载 `attach(canvas)` 后自行注册画布与窗口的 `pointer` 与 `wheel` 监听，UI 不做手势事件转发。

### 5.1 完整公开 TypeScript 类型与接口签名

```ts
/** 全量 21 项标准化模型参数 ID（PRD §3.1） */
export type ModelParamId =
	| 'ParamAngleX'
	| 'ParamAngleY'
	| 'ParamAngleZ'
	| 'ParamEyeLOpen'
	| 'ParamEyeROpen'
	| 'ParamEyeLSmile'
	| 'ParamEyeRSmile'
	| 'ParamEyeBallX'
	| 'ParamEyeBallY'
	| 'ParamEyeStarScale'
	| 'ParamBrowLY'
	| 'ParamBrowRY'
	| 'ParamBrowLAngle'
	| 'ParamBrowRAngle'
	| 'ParamMouthOpenY'
	| 'ParamMouthForm'
	| 'ParamBodyAngleX'
	| 'ParamBodyAngleY'
	| 'ParamBodyAngleZ'
	| 'ParamBreath'
	| 'ParamGlassesVisible';

/** 调参台可锁定滑块对应的 17 项模型参数 ID（不含由开关或内部驱动的 4 项） */
export type ControllableParamId = Exclude<
	ModelParamId,
	'ParamGlassesVisible' | 'ParamEyeStarScale' | 'ParamBrowLAngle' | 'ParamBrowRAngle'
>;

/**
 * readParams(out: Float32Array) 的固定槽位顺序（长度固定为 17）。
 * 引擎与 UI 共享该只读元组，确保零分配缓冲区索引编译期一致。
 */
export const LIVE_PARAM_ORDER = [
	'ParamAngleX',
	'ParamAngleY',
	'ParamAngleZ',
	'ParamEyeLOpen',
	'ParamEyeROpen',
	'ParamEyeLSmile',
	'ParamEyeRSmile',
	'ParamEyeBallX',
	'ParamEyeBallY',
	'ParamMouthOpenY',
	'ParamMouthForm',
	'ParamBrowLY',
	'ParamBrowRY',
	'ParamBodyAngleX',
	'ParamBodyAngleY',
	'ParamBodyAngleZ',
	'ParamBreath',
] as const satisfies readonly ControllableParamId[];

export type ParamGroupId = 'head' | 'eyes' | 'browsMouth' | 'body';

export interface ParamMetadata {
	readonly id: ControllableParamId;
	readonly group: ParamGroupId;
	readonly min: number;
	readonly max: number;
	readonly defaultValue: number;
	readonly step: number;
	readonly unit: 'deg' | 'ratio' | 'unit';
}

export const PARAM_METADATA: Readonly<Record<ControllableParamId, ParamMetadata>> = {} as never;

export type InputMode = 'pointer' | 'showcase' | 'camera' | 'manual';

export type ExpressionId =
	| 'calm_truth'
	| 'curious'
	| 'focused'
	| 'startled'
	| 'sleepy';

export type CameraPreset = 'bust' | 'full';

export type CameraTrackingErrorCode =
	| 'NO_CAMERA'
	| 'PERMISSION_DENIED'
	| 'DEVICE_BUSY'
	| 'INSECURE_CONTEXT'
	| 'MODEL_LOAD_FAILED';

export type EngineLoadState =
	| { readonly status: 'loading' }
	| { readonly status: 'ready' }
	| { readonly status: 'unsupported_webgl2' }
	| { readonly status: 'error'; readonly message: string; readonly retryable: boolean };

export type CameraTrackingState =
	| { readonly phase: 'off' }
	| { readonly phase: 'initializing' }
	| {
			readonly phase: 'active';
			/**
			 * 是否处于已检出人脸状态。
			 * 「连续 1 秒未检测到人脸」的防抖由引擎侧统一计算并切换该字段为 false（同时缓动回中并临时恢复自动眨眼），
			 * UI 层直接消费该字段渲染浮层，严禁在 UI 层自行重复计时。
			 */
			readonly faceDetected: boolean;
	  }
	| { readonly phase: 'degraded'; readonly errorCode: CameraTrackingErrorCode };

/**
 * 低频不可变离散状态快照，专供 React useSyncExternalStore 订阅。
 * 仅在离散事件变化时返回新对象引用，绝不携带 60fps 连续参数。
 */
export interface EngineUiState {
	readonly load: EngineLoadState;
	readonly inputMode: InputMode;
	readonly expression: ExpressionId;
	readonly glassesVisible: boolean;
	readonly cameraPreset: CameraPreset;
	readonly physicsScale: number;
	readonly lockedParams: ReadonlySet<ControllableParamId>;
	readonly cameraTracking: CameraTrackingState;
	readonly debugIrisMask: boolean;
}

/**
 * 实时只读诊断与镜头倍率快照。
 * 由 UI 在 <= 30Hz 读数循环内拉取直写 DOM，同时作为 AC-05 与 AC-20 取证源。
 */
export interface EngineStats {
	readonly fps: number;
	readonly textureBytes: number;
	readonly glObjectCount: number;
	readonly cameraZoom: number;
}

/** 舞台被浮层面板或抽屉遮挡的安全边距（CSS 像素），桌面端传 right、窄屏抽屉传 bottom */
export interface ViewportInset {
	readonly top?: number;
	readonly right?: number;
	readonly bottom?: number;
	readonly left?: number;
}

export interface FaceFrameResult {
	readonly blendshapes: Readonly<Record<string, number>>;
	/** 4x4 列主序面部变换矩阵（长度 16） */
	readonly headTransformMatrix?: Float32Array;
}

export interface FaceLandmarkerSource {
	detectForVideo(video: HTMLVideoElement, timestampMs: number): FaceFrameResult | null;
	close(): void;
}

export interface FaceSourceInitOptions {
	readonly wasmRoot: string;
	readonly modelUrl: string;
	readonly signal: AbortSignal;
}

/** PRD §4.5-4 & AC-17/AC-18 三项可注入面捕依赖 */
export interface CameraTrackingDeps {
	readonly getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
	readonly enumerateDevices?: () => Promise<readonly Pick<MediaDeviceInfo, 'kind' | 'deviceId'>[]>;
	readonly createFaceSource?: (options: FaceSourceInitOptions) => Promise<FaceLandmarkerSource>;
}

export interface CreateEngineOptions {
	/** 默认 '/assets/rig/shin.rig.json' */
	readonly rigUrl?: string;
	/** 默认从 URL 查询参数 ?seed= 读取 */
	readonly seed?: string;
	/** 默认 '/mediapipe/wasm' */
	readonly mediapipeWasmRoot?: string;
	/** 默认 '/mediapipe/models/face_landmarker.task' */
	readonly mediapipeModelUrl?: string;
	/** 面捕模型加载超时毫秒数，默认 15000 */
	readonly mediapipeTimeoutMs?: number;
	readonly cameraDeps?: CameraTrackingDeps;
}

export interface Live2DEngine {
	/**
	 * 挂载画布并由引擎内部注册 pointer 与 wheel 监听，开始加载与渲染。
	 * 必须以 `{ alpha: true }` 创建 WebGL2 上下文并每帧清透明（`clearColor(0, 0, 0, 0)`），
	 * 舞台底色与 `--stage-moonlight` 月光背景由 UI 层在画布下层绘制。
	 */
	attach(canvas: HTMLCanvasElement): void;
	/** 在模型或贴图加载失败后重试加载 */
	retryLoad(): Promise<void>;
	/** 销毁实例，释放全部 WebGL 对象、视频轨道、事件监听与动画帧 */
	destroy(): void;

	/** 供 React useSyncExternalStore 使用的低频离散状态订阅 */
	subscribe(listener: () => void): () => void;
	getState(): EngineUiState;

	/**
	 * 将当前帧合成后的 17 项可控参数按 LIVE_PARAM_ORDER 写入调用方提供的缓冲区。
	 * 要求 out.length >= LIVE_PARAM_ORDER.length，零堆内存分配。
	 */
	readParams(out: Float32Array): void;
	readonly stats: EngineStats;

	/** 写入并锁定单参数；若处于 showcase 则按 PRD §4.1 恢复快照后退出并锁定该参数 */
	setParam(id: ControllableParamId, value: number): void;
	/** 单独解除某参数的手动锁定 */
	unlockParam(id: ControllableParamId): void;
	/** 清空全部滑块锁并将 physicsScale 复位为 1.0，不改动表情、眼镜、镜头与 inputMode */
	resetParams(): void;

	/** 切换非摄像头输入模式（pointer、showcase 或 manual） */
	setInputMode(mode: Exclude<InputMode, 'camera'>): void;
	/** 启停浏览器本地 MediaPipe 面捕，内部按固定顺序校验并处理错误降级 */
	toggleCameraTracking(enabled: boolean): Promise<void>;
	/** 关闭面捕降级浮层提示，将 cameraTracking 状态归位为 off */
	dismissCameraTrackingError(): void;

	/** 切换 5 组表情预设（camera 模式下忽略；showcase 模式下先恢复快照退出再应用） */
	setExpression(expression: ExpressionId): void;
	/** 切换独立眼镜开关（showcase 模式下先恢复快照退出再应用） */
	setGlasses(visible: boolean): void;
	/** 切换半身或全身预设，平滑过渡并清零用户叠加缩放与平移 */
	setCameraPreset(preset: CameraPreset): void;
	/** 平滑将当前预设的用户缩放乘数归 1.0、平移归 (0, 0) */
	resetCamera(): void;
	/** 调整全局物理强度 [0, 2]，不中断 showcase */
	setPhysicsScale(scale: number): void;

	/**
	 * 必需：设置舞台安全视口边距（桌面浮层面板传 right、窄屏三档抽屉传 bottom）。
	 * 首帧渲染前调用时立即生效不缓动（避免首帧构图跳变），运行中变更才执行平滑过渡。
	 */
	setViewportInset(inset: ViewportInset): void;
	/** AC-07 调试开关：开启后虹膜着色为 #FF00FF 供 readPixels 校验遮罩外 0 溢出 */
	setDebugIrisMask(enabled: boolean): void;
}

export declare function createLive2DEngine(options?: CreateEngineOptions): Live2DEngine;
```

### 5.2 UI 与引擎协作纪律

1. **低频与高频严格分流。** React 组件仅通过 `useSyncExternalStore(engine.subscribe, engine.getState)` 消费 `EngineUiState`；17 条模型参数滑块、实时数值文本、舞台角落镜头倍率与帧率由 `src/ui/live-readouts.ts` 以不高于 `30Hz` 的频率调用 `engine.readParams(buf)` 与读取 `engine.stats` 直写 DOM。第 18 条 `physicsScale` 滑块为低频值，直接读自 `state.physicsScale` 并调用 `engine.setPhysicsScale`。
2. **互斥开关不重复建状态机。** **鼠标跟随**、**自动演示**与**摄像头面捕**三个 Switch 的选中态直接由 `state.inputMode` 派生，切换时分别调用 `setInputMode` 或 `toggleCameraTracking`，不在 UI 层维护第二套模式状态。
3. **只读统计与测试钩子。** `engine.stats` 与 `setDebugIrisMask` 在构建产物中保持可调用（挂在控制器实例及可选开发期调试句柄上），确保 Sweep 录屏测试与自动化脚本可直接读取 `fps`、`textureBytes`、`glObjectCount` 并执行 AC-07 品红像素检验。
4. **透明画布、安全边距与无人脸防抖职责归属。** 引擎必须以 `{ alpha: true }` 初始化 WebGL2 上下文并每帧清透明，舞台底色与 `--stage-moonlight` 仅由 UI 层绘制；UI 挂载画布后应在首帧渲染前同步调用必需方法 `setViewportInset({ right, bottom })` 使其无缓动生效，后续折叠面板或切换窄屏抽屉档位时再由引擎平滑过渡；面捕「连续 1 秒未检测到人脸」的计时与防抖完全归引擎侧统一维护并输出至 `cameraTracking.faceDetected`，UI 层严禁重复计时。

## 6. 离线资产管线与验收命令

以下脚本已落库至 `scripts/`，供资产拆件阶段与 AC-01 复验重复运行：

1. **双母版配准与合成参考图生成：**
   ```sh
   python3 scripts/register-masters.py
   ```
   输出配准参数 `assets/rig/master-registration.json`、合成参考图 `.workflow/master-composite-ref.png` 与 4 联视觉检查拼图 `.workflow/master-registration-check.png`。
2. **拆件确定性验证（AC-01 门禁）：**
   ```sh
   python3 scripts/verify-parts.py
   ```
   校验 PRD §2.4 完整清单结构（`meta`、`cameras`、20 至 26 部件与 5 条不可合并底线、7 种 `deformers` 枚举、`mouth` 闭合曲线、`physicsChains`、`hitAreas`、`expressions` 过渡时长）、每件裁紧 alpha 包围盒加 `>= 4px` 透明留边、总解码显存 `<= 128MB`、`#110e1b` 深底 3px 邻域亮度差去白边、默认合成（含 `clipMaskBy` 眼白遮罩裁剪与经 `squashToCurve` 压至闭嘴线的 `mouth`）对比参考图非背景像素 RGB 最大通道差 `<= 8` 占比 `>= 99.5%`、对称 Hausdorff 距离 `<= 2.0` 逻辑像素以及闭嘴线与母版偏差 `<= 2.0` 逻辑像素。
3. **验证脚本自检对照套件：**
   ```sh
   python3 scripts/verify-parts.py --self-test
   ```
   运行 1 组含白衬衫与月光奶白发梢的 PASS 基准及 9 组定向注入 FAIL 控制用例，证明检验器零漏报且无浅色误报。
