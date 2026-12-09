# TASKS

> 串行执行：从上到下逐条推进，同一时刻只允许一个角色（`[Main]` 或 `[UI]`）修改工作区。
> 状态标记：`[ ]` 待办 | `[x]` Reviewer 通过并已提交 | `[!]` Reviewer 5 轮未过且附未解问题记录。
> 真相源：`PRD.md`、`TechStack.md`、`DESIGN.md`、`assets/rig/shin.rig.json`。

## 阶段 3 全局硬纪律

1. **包管理与磁盘控制。** 全程只用 `pnpm`，严禁使用 `npm` 或 `npx`。不把 `assets/parts/` 与 `node_modules/@mediapipe/tasks-vision/wasm/` 复制进 `public/`，开发态由 Vite 中间件直读，构建态仅输出必需文件到 `dist/`。
2. **资产基线冻结。** 阶段 2 已在提交 `c67cf6d` 落地双母版配准、25 部件切分、`assets/rig/shin.rig.json`、`scripts/verify-parts.py`（自检 22/22 与全量 9/9 PASS，Hausdorff `2.000`、RGB 占比 `99.517%`）及 `DESIGN.md`。阶段 3 严禁修改 `assets/rig/shin.rig.json`、`assets/parts/` 与 `scripts/verify-parts.py`。
3. **模块与文件边界。** `src/engine/` 归 `[Main]`，不依赖 React 或样式；`src/ui/` 归 `[UI]`，只允许从 `src/engine/index.ts` 导入。单文件不超过 `1000` 行。
4. **验证与提交纪律。** 浏览器验证统一使用 `ego-browser`（显式选取 `profiles()` 中名为 `Sin (Chrome)` 的 profile，当前为 `Profile 6`），严禁操作用户日常 Chrome，用完立即执行 `task.finish({ keep: [] })` 并停止本地服务。每条任务通过 Reviewer 审查后按中文 Conventional Commits 小步提交，不加 `Co-Authored-By`。

---

## 串行任务清单

- [ ] **T01** `[Main]` 工程脚手架、静态资源映射、离线面捕模型与 RigManifest 校验
  - **目标**：初始化 `pnpm` 工程并锁定 `TechStack.md` 依赖（零 Live2D SDK），配置开发与生产静态资源映射，落盘本地 `face_landmarker.task`，建立 `src/engine/` 冻结类型契约与运行时 `RigManifest` 校验器。
  - **涉及文件**：
    - `package.json`、`pnpm-lock.yaml`、`tsconfig.json`、`vite.config.ts`、`vitest.config.ts`、`index.html`
    - `public/mediapipe/models/face_landmarker.task`（本地离线模型二进制，随本任务入库）
    - `src/engine/types.ts`、`src/engine/constants.ts`、`src/engine/rig-validator.ts`
    - `src/engine/__tests__/rig-validator.test.ts`
    - `src/main.tsx`（最小占位入口，供 T01 至 T04b 验证构建与引擎，T05 移交 `[UI]`）
  - **实现要点**：
    1. 按 `TechStack.md §1.1` 与 `§3` 用 `pnpm` 安装锁定版本依赖，并允许安装仅类型的开发依赖 `@types/react`、`@types/react-dom`、`@types/node`（不视为超出 `TechStack.md`）。在 `package.json` 声明 `dev`、`build`、`preview`、`typecheck`（`tsc --noEmit`）与 `test`（`vitest run`）五条脚本。若 `typescript@^7.0.2` 触发 Vite 或 Vitest 插件阻断，按 `TechStack.md` 规定退回 `typescript@^5.8` 并在提交说明写明原因。严禁安装 `TechStack.md §1.3` 禁用项与任何 Live2D Cubism SDK。
    2. `vitest.config.ts` 锁定 `environment: 'node'`，不引入 `jsdom` 或 `happy-dom`。
    3. 在 `index.html` 固定 `<html lang="zh-CN" data-appearance="dark">`。
    4. 在 `vite.config.ts` 实现轻量静态资源插件：开发态中间件使用白名单正则（如 `^/assets/parts/[a-z_]+\.png$`）防目录穿越，直读 `/assets/parts/*`、`/assets/rig/shin.rig.json` 与 `/mediapipe/wasm/*`（映至 `node_modules/@mediapipe/tasks-vision/wasm/` 且 `.wasm` 返回 `Content-Type: application/wasm`）；构建钩子仅复制上述三处必需文件到 `dist/`，配合 Vite 原生 `public/` 输出 `dist/mediapipe/models/face_landmarker.task`。构建产物 `dist/` 严禁包含 `assets/master/`、`assets/inpaint/`、`assets/rig/master-registration.json` 或 `.workflow/`（注记：Vite 开发态默认可按项目根目录直出文件，仅 `dist/` 强制隔离）。
    5. 若 `public/mediapipe/models/face_landmarker.task` 尚不存在，从官方地址 `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task` 下载落盘，精确核验文件大小为 `3,758,596` 字节且 MD5 为 `b0e7274907a1644404fef66b28dd6d85`。
    6. 在 `src/engine/types.ts` 与 `src/engine/constants.ts` 完整落地 `TechStack.md §5.1` 冻结类型、21 项 `ModelParamId`、17 项 `ControllableParamId`、`LIVE_PARAM_ORDER`、`PARAM_METADATA` 及 `RigManifest` 内部类型。`RigManifest` 键名以 `assets/rig/shin.rig.json` 实际键为准（含 `cameras.{centerX, centerY, visibleHeight}`、`isDiffPart`、`maxOpenHeightToWidthRatio`、`meta.registrationRef`、表情完整键及 `onEnterImpulse: { chainId, impulseDegPerSec }[]`），未知可选键放行。
    7. 在 `src/engine/rig-validator.ts` 实现运行时校验：核查 `meta`、`cameras`、部件数 `[20, 26]`、唯一 `id`、7 种合法 `deformers` 枚举、`parentId` 引用存在且无环（允许虚拟根节点 `root` 与 `head_root`）、`clipMaskBy` 指向已存在且 `zIndex` 更低的部件、带 `squashToCurve` 且无 `curveRef` 的部件必须有 `eyeCloseCurve`（即 `eye_*_sclera` 与 `eye_*_lid`）、带 `curveRef` 的部件其指向的部件级字段必须存在（即 `mouth.closeCurve`），以及 `physicsChains`、`hitAreas`、`expressions` 引用完整。
  - **对应验收条目**：`AC-01`（静态路径一致与前置复验）、`AC-04`、`AC-16`（离线模型落盘与构建自包含）、`AC-20`（RigManifest 损坏校验基础）。
  - **硬验收标准**：
    1. `python3 scripts/verify-parts.py` 退出码为 `0`（9/9 PASS）。
    2. `public/mediapipe/models/face_landmarker.task` 体积为 `3,758,596` 字节且 MD5 等于 `b0e7274907a1644404fef66b28dd6d85`。
    3. `pnpm typecheck` 与 `pnpm test src/engine/__tests__/rig-validator.test.ts` 全绿：真实 `assets/rig/shin.rig.json` 通过校验，缺失字段、非法 deformer、重复 `id`、`parentId` 环、`clipMaskBy` 悬空引用及缺失 `eyeCloseCurve` 或 `closeCurve` 均返回结构化错误。
    4. `pnpm build` 通过：`dist/assets/parts/` 含全部 25 张 PNG，`dist/assets/rig/shin.rig.json`、`dist/mediapipe/models/face_landmarker.task`、`dist/mediapipe/wasm/` 均存在，`dist/` 中不含 `master`、`inpaint` 或 `master-registration.json`。
    5. 检索 `package.json`、`pnpm-lock.yaml` 与 `dist/` 确认零 Live2D Cubism SDK 依赖。

- [ ] **T02** `[Main]` 纯函数 2.5D 网格形变求值器与 Physics3 弹簧阻尼求解器
  - **目标**：在不改动 `assets/rig/shin.rig.json` 的前提下，实现脱离 WebGL 上下文即可完整单测的两大数学核心：虚拟节点与 7 种过程式网格形变基元，以及 7 链惯性驱动二阶弹簧阻尼求解器。
  - **涉及文件**：
    - `src/engine/constants.ts`（补充虚拟节点常量表，不改冻结公开类型）
    - `src/engine/deformer.ts`
    - `src/engine/physics.ts`
    - `src/engine/__tests__/deformer.test.ts`
    - `src/engine/__tests__/physics.test.ts`
  - **实现要点**：
    1. 在 `src/engine/constants.ts` 定义虚拟节点表（严禁改动 `assets/rig/shin.rig.json`）：`root` 无变换，身体柱面轴心取 `torso.pivot`；`head_root` 父级为 `torso`，枢轴与头部柱面轴心取 `face_base.pivot`（`545.878, 338.253`），承担 `ParamAngleZ` 按 `1°` 每单位的平面旋转。子部件沿 `parentId` 只继承父链的 `translate` 与 `rotate` 刚体变换和物理偏移，不继承 `scale` 与网格视差。各部件 `yawPitchParallax` 以所属轴心独立求值，`depth` 为绝对深度。
    2. `src/engine/deformer.ts` 为 25 个部件按 `meshGrid` 生成逻辑坐标网格与 UV，实现 7 种无副作用纯函数基元并锁定四条语义规则：
       - 视差以 deformer 内的 `depth` 为准，部件级 `depth` 不参与形变；
       - `rigidFollowParent: true` 部件（`hairclip_moon`）忽略自身 `yawPitchParallax`，按 `anchorUv: [0.887, 0.5426]` 刚体追踪 `hair_bangs` 变形网格对应点位置与切线角，自身不扭曲；
       - `yawPitchParallax` 读取 `depth`、`cylinderSquash` 与 `source`：`source` 缺省绑定 `ParamAngleX`、`ParamAngleY` 与 `meta.maxYawDeg`、`meta.maxPitchDeg`，`source: "body"` 绑定 `ParamBodyAngleX`、`ParamBodyAngleY` 与 `meta.bodyMaxYawDeg`、`meta.bodyMaxPitchDeg`；
       - 坐标正方向为朝画面右、朝上（`ParamAngleX = 30` 时远侧为画面右半脸）。
    3. 其余基元规则：`translate`、`rotate`（绕部件 `pivot`）、`scale`（支持可选 `base`，适配 `eye_*_iris` 的 `ParamEyeStarScale`）、`bendCurve`（沿 U 方向二次弯曲）、`physicsBend`（支持 `uvAxis`、`invertUv` 如 `ahoge` 倒置锚点、`maxShiftPx`）、`squashToCurve`（以网格中线为轴向曲线压扁，曲线端点之外按端点值延伸，`invert: true` 表示参数为 `0` 时完全压扁；`mouth` 支持 `minThickness` 且默认闭嘴偏差 `<= 2.0` 逻辑像素，眼部无 `minThickness`）。
    4. `src/engine/physics.ts` 实现 Physics3 二阶弹簧阻尼求解器：单帧 `dt` 钳位上限 `1 / 30` 秒并采用固定子步长（`1 / 120` 秒）积分；加载 `shin.rig.json` 全部 7 条 `physicsChains`（`ahoge`、`hair_bangs`、`hair_side_left`、`hair_side_right`、`hair_back`、`badge_star`、`skirt`）；采用惯性式驱动（由输入参数速度驱动加速度），确保头身停在非零角度时摆角仍收敛归零；支持 `physicsScale`（`[0, 2]`，设为 `0` 时平稳归零）与 `injectImpulse(chainId, impulseDegPerSec)`。
  - **对应验收条目**：`AC-03`（极值姿态几何与头颈旋转基线）、`AC-06`（数值单测）、`AC-08`（物理单测）、`AC-09`（物理边界与挂起 5 秒抗发散权威单测）。
  - **硬验收标准**：
    1. `pnpm typecheck` 与 `pnpm test src/engine/__tests__/deformer.test.ts src/engine/__tests__/physics.test.ts` 全绿。
    2. `deformer.test.ts` 实证：加载真实 `assets/rig/shin.rig.json`，`ParamAngleX = 30` 时 `hair_bangs`、`face_base`、`hair_back` 锚点水平位移依次递减且 `hair_back` 符号与 `hair_bangs` 相反，画面右半脸与右眼眶横向跨度较中心态收窄；`ParamAngleZ = 30` 时 `face_base`、`hair_bangs`、`eye_left_iris` 顶点绕头部枢轴（`545.878, 338.253`）旋转 `30°`（容差 `±0.5°`），`neck` 旋转约 `5.4°`；默认态 `mouth` 压扁曲线与 `closeCurve` 偏差 `<= 2.0` 逻辑像素；`hairclip_moon` 在前刘海大幅摆动时边长比不变；遍历 `AC-03` 全部极值组合输出零 `NaN` 且 `neck` 与 `face_base` 保持重叠衔接。
    3. `physics.test.ts` 实证：在 `physicsScale = 1.0` 往复拨动 `ParamAngleX` 与 `ParamBodyAngleX` 后停在零位及非零位，7 条链全部出现峰值滞后与 1 至 3 次幅度 `>= 0.5°` 的衰减回弹，且停止输入 `2.0` 秒内全部摆角 `< 0.5°`；在 `physicsScale = 0`、`1.0`、`2.0` 与单步注入 `dt = 5.0` 秒（模拟切后台 5 秒）时零 `NaN`、零发散、摆角不超 `maxAngleDeg`，`physicsScale = 0` 平滑归零。

- [ ] **T03** `[Main]` WebGL2 渲染管线、眼白 Stencil 遮罩、镜头系统与热区命中
  - **目标**：实现原生 WebGL2 渲染器（含 rig 与贴图加载器）、眼白 Stencil 遮罩与同步离屏 FBO `#FF00FF` 调试采样、透明画布与上下文恢复、镜头预设及 `setViewportInset` 构图、变形后点击热区命中检测，并通过浏览器冒烟截图验证渲染实效。
  - **涉及文件**：
    - `src/engine/renderer.ts`
    - `src/engine/camera.ts`
    - `src/engine/hit-test.ts`
    - `src/engine/__tests__/camera.test.ts`
    - `src/engine/__tests__/hit-test.test.ts`
    - `src/main.tsx`（默认参数静态渲染冒烟桩，用于本任务真机渲染与上下文恢复实证）
  - **实现要点**：
    1. `src/engine/renderer.ts` 承担 `fetch` 加载 `rigUrl` 与 25 张 PNG 贴图解码（资产或网络失败返回结构化错误且 `retryable: true`）。以 `{ alpha: true, premultipliedAlpha: true, stencil: true, antialias: true }` 创建 WebGL2 上下文（不可用时报 `unsupported_webgl2`），每帧 `gl.clearColor(0, 0, 0, 0)` 清透明。贴图若用 `createImageBitmap` 解码须传 `{ premultiplyAlpha: 'premultiply' }`，上传后生成 mipmap 并将含 mip 的 RGBA8 字节数计入 `stats.textureBytes`（约 `17.2 MB`，远低于 `128 MB`），使用 `gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)` 混合。
    2. 引擎挂载画布时由 `ResizeObserver` 按 `Math.min(window.devicePixelRatio, 2)` 同步画布像素尺寸，设置 `canvas.style.touchAction = 'none'`，`wheel` 监听使用 `{ passive: false }`。
    3. 严格按 `shin.rig.json` `zIndex`（1 至 25，含透发层序：`11` 至 `14` 眼白与虹膜、`15` `mouth`、`16` 至 `18` 发片、`19` 至 `22` 透发眼睑与眉、`23` 至 `25` 发夹、呆毛与眼镜）绘制。渲染 `eye_*_sclera` 时将非透明片元写入 Stencil Buffer，渲染 `clipMaskBy` 对应的 `eye_*_iris` 时开启 Stencil Test 裁剪（闭眼 `ParamEye*Open <= 0.01` 时跳过虹膜绘制确保零渗漏）。支持 `glasses` 的 `opacityParam: "ParamGlassesVisible"` 平滑显隐。
    4. 写死 AC-07 同步采样方法 `sampleIrisMask()`：开启 `setDebugIrisMask(true)` 时，虹膜片元按 `alpha >= 0.5` 输出不透明 `#FF00FF`（其余片元 `discard`）；采样在同一调用栈内同步执行两步并即时 `gl.readPixels`：第一步把当前帧变形后的左右眼白单独绘入离屏 FBO 读出覆盖图，第二步同步渲染完整品红帧读出全画面像素，按 `R > 200 && G < 60 && B > 200` 判定品红像素并返回 `{ magentaInside, magentaOutside }`。
    5. 精确维护 `stats`：`fps`（滚动窗口平均帧率）、`textureBytes`（含 mip 纹理总字节）、`glObjectCount`（活跃 Texture、Buffer、VAO、Shader、Program、Framebuffer 计数）与 `cameraZoom`（用户缩放乘数，加载默认 `1.00`）。监听 `webglcontextlost` 与 `webglcontextrestored` 实现丢失暂停与恢复重建；`destroy()` 释放全部 GPU 资源使 `glObjectCount === 0`（注：调用 `destroy()` 后同一 `<canvas>` 不复用）。
    6. `src/engine/camera.ts` 实现 `bust` 与 `full` 预设（`350` 至 `450ms` 缓动，切预设清零用户缩放与平移）、用户缩放乘数 `[0.5, 2.5]`、安全边界拖拽平移与 `resetCamera()`；实现必需方法 `setViewportInset({ right, bottom })`：首帧渲染前调用立即生效不缓动，运行中变更用 `400ms` 缓动，半身构图使呆毛到腰占可见高度约 `90%` 并水平居中于可见区。
    7. `src/engine/hit-test.ts` 对变形后部件顶点包围盒与网格三角形执行点命中检测，按 `hitAreas` 优先级（`ahoge=3`、`face=2`、`badge_torso=1`）返回热区 ID；按下到抬起位移 `<= 5px` 且耗时 `<= 300ms` 判点击，超位移判拖拽且抬起不误触发点击。
  - **对应验收条目**：`AC-02`（25 部件正确层序渲染基线）、`AC-05`（渲染与 `stats` 计量）、`AC-07`（Stencil 遮罩与同步离屏 FBO `#FF00FF` 采样）、`AC-10`（眼镜透视与显隐通道）、`AC-11`、`AC-12`、`AC-20`（上下文恢复、无 WebGL2 识别、`glObjectCount === 0`）。
  - **硬验收标准**：
    1. `pnpm typecheck` 与 `pnpm test src/engine/__tests__/camera.test.ts src/engine/__tests__/hit-test.test.ts` 全绿。
    2. `camera.test.ts` 实证：首帧前调用 `setViewportInset({ right: 360, bottom: 0 })` 立即生效零过渡；运行态修改 `inset` 在 `400ms` 内平滑收敛；`bust` 与 `full` 切换清零用户缩放与平移；缩放严格钳位在 `[0.5, 2.5]`，`cameraZoom` 默认 `1.00`。
    3. `hit-test.test.ts` 实证：重叠点命中高优先级热区（`ahoge` 高于 `face` 高于 `badge_torso`）；位移 `<= 5px` 且耗时 `<= 300ms` 判点击，位移 `> 5px` 判拖拽且抬起返回无点击。
    4. `pnpm dev` 下经 `ego-browser` 实跑 `src/main.tsx` 渲染冒烟桩并截图留证：25 部件层序正确、画布透明透出底色、`setDebugIrisMask(true)` 下虹膜变品红且 `sampleIrisMask()` 返回 `magentaInside > 0` 且 `magentaOutside === 0`、触发 `WEBGL_lose_context` 丢失恢复后画面重建、调用 `destroy()` 后 `glObjectCount === 0`；验完关闭任务空间与 dev server。

- [ ] **T04a** `[Main]` 参数混合状态机、有机待机、自动演示与本地 MediaPipe 适配器纯逻辑
  - **目标**：实现引擎全部行为状态机与 MediaPipe ARKit 52 适配器纯逻辑，完成确定性 Vitest 单元测试与 ARKit 52 夹具测试。
  - **涉及文件**：
    - `src/engine/seeded-rng.ts`
    - `src/engine/params-mixer.ts`
    - `src/engine/showcase.ts`
    - `src/engine/camera-tracking.ts`
    - `src/engine/__fixtures__/arkit52-sample.json`
    - `src/engine/__tests__/params-mixer.test.ts`
    - `src/engine/__tests__/camera-tracking.test.ts`
  - **实现要点**：
    1. `src/engine/seeded-rng.ts` 实现确定性 PRNG，支持传入 `seed` 或读取 URL `?seed=`，供随机眨眼与 `showcase` 时间轴复用。
    2. `src/engine/params-mixer.ts` 严格落地 PRD §4.1：四类合成公式（角度与位移相加 clamp、眼开合连乘 clamp、幅度覆盖取最大 clamp、已锁参数跳过合成）；四种互斥 `inputMode`（`pointer`、`showcase`、`camera`、`manual`）启停矩阵；三条硬规则（`calm_truth` 为全零增量与 `1.0` 系数；任一侧眼开合被锁时双侧自动眨眼同时暂停；物理冲量不受滑块锁影响）；5 组表情 `250` 至 `350ms` 过渡、`blinkIntervalScale` 与 `onEnterImpulse`；`3.5` 至 `4.5` 秒正弦连续呼吸驱动 `ParamBreath`；`2.5` 至 `6.0` 秒随机眨眼（`160` 至 `220ms` 闭睁，偶发连眨）；全视口指针跟随且指针离开窗口 `1` 秒后平滑回中；三热区点击反应；`resetParams()` 仅清全锁与复位 `physicsScale = 1.0`。
    3. `src/engine/showcase.ts` 编排至少 `20` 秒循环表演剧本（头身运动、物理摆动、5 组表情轮播、眼镜戴摘），进入时保存 `{ previousMode, expression, glasses }` 快照并清空全部滑块锁，严格按 PRD §4.1 区分 5 类退出并恢复快照的操作与 6 类不中断演示的操作。
    4. `src/engine/camera-tracking.ts` 严格落地 PRD §4.5 与以下接缝语义：
       - 按 5 步顺序初始化并维护递增会话号防竞态：第一步检查 `navigator.mediaDevices`（缺失报 `INSECURE_CONTEXT`）；第二步 `enumerateDevices()` 查 `videoinput`（无则直接报 `NO_CAMERA`，不下载 WASM 与模型）；第三步 `getUserMedia` 区分 `PERMISSION_DENIED`、`DEVICE_BUSY`、`NO_CAMERA`；第四步仅拿到流后动态导入 `@mediapipe/tasks-vision` 从本地 `/mediapipe/wasm` 与 `/mediapipe/models/face_landmarker.task` 初始化；第五步超 `15` 秒报 `MODEL_LOAD_FAILED`。任一步失败或中途关闭立即作废会话号、对所有视频轨道调用 `track.stop()` 并自动回退 `previousMode`；
       - 点开面捕即置 `inputMode = 'camera'` 并记录 `previousMode`；`initializing` 期间按无人脸处理（自动眨眼开、参数缓动回中），防止加载期间角色僵住；任意 `setInputMode` 或再次调用 `toggleCameraTracking(true)` 先把 `degraded` 清回 `off`；`toggleCameraTracking` 与 `retryLoad` 返回的 Promise 永不 reject，错误只走状态；
       - 无人脸 `1` 秒防抖按墙钟计时（距上次检出人脸满 `1000ms` 即置 `faceDetected = false` 并缓动回中与恢复自动眨眼，不依赖新视频帧到达）；
       - 锁定自拍镜像真值表（照镜子式，将 L/R 对调收敛至单常量方便 AC-18c 后一行翻转）：用户闭自己左眼驱动 `ParamEyeROpen`、闭自己右眼驱动 `ParamEyeLOpen`，用户头向自己左转驱动角色朝画面左转；头部 4×4 矩阵映射至 `ParamAngleX`、`ParamAngleY`、`ParamAngleZ` 并小权重联动 `ParamBodyAngleX`、`ParamBodyAngleZ`，ARKit 52 blendshape 平滑滤波映射至眼开合、笑眼、视线、口型、眉位与眉角（不驱动 `ParamEyeStarScale`）；
       - 支持注入冻结契约三依赖（`getUserMedia`、`enumerateDevices`、`createFaceSource`），并在模块内部留 `<video>` 元素创建可注入接缝（不进公开契约）以在 Vitest `node` 环境无 DOM 依赖测试。
  - **对应验收条目**：`AC-13`、`AC-14`、`AC-15`、`AC-16`（懒加载门禁）、`AC-17`（三依赖注入桩 5 错误码、超时与竞态）、`AC-18a`、`AC-18b`（适配器级生命周期与墙钟 1 秒防抖）。
  - **硬验收标准**：
    1. `pnpm typecheck` 与 `pnpm test src/engine/__tests__/params-mixer.test.ts src/engine/__tests__/camera-tracking.test.ts` 全绿（全部运行于 `environment: 'node'`）。
    2. `params-mixer.test.ts` 实证：四类公式与四模式矩阵全覆；单侧眼锁暂停双侧眨眼；相同 `seed` 眨眼序列一致；`showcase` 快照保存、5 类退出与 6 类不中断全符合 PRD §4.1；`resetParams()` 不改表情、眼镜、镜头与 `inputMode`。
    3. `camera-tracking.test.ts` 实证：全部 5 错误码、`15` 秒超时、中途关闭竞态（晚到流立即 `track.stop()`）、`NO_CAMERA` 时 `createFaceSource` 调用 `0` 次、`initializing` 期间自动眨眼保持开启、Promise 永不 reject；回放 `arkit52-sample.json` 断言 `ParamAngleX`、`ParamEyeLOpen`、`ParamMouthOpenY` 符合镜像真值表与映射容差（AC-18a）；模拟静态与动态流下按墙钟满 `1000ms` 置 `faceDetected = false`、恢复眨眼、关闭后 `readyState === 'ended'` 且推理停止（AC-18b）。

- [ ] **T04b** `[Main]` 引擎公开入口整合、受控调试句柄与真机浏览器冒烟
  - **目标**：在 `src/engine/index.ts` 组装全部子模块并完整实现 `TechStack.md §5.1` 冻结契约，挂载受控调试句柄，并在 `ego-browser` 中完成引擎全链路与真实本地 MediaPipe 初始化冒烟验证。
  - **涉及文件**：
    - `src/engine/index.ts`
    - `src/main.tsx`（完整引擎交互冒烟桩，T05 移交 `[UI]`）
  - **实现要点**：
    1. `src/engine/index.ts` 严格导出 `TechStack.md §5.1` 冻结类型、常量与 `createLive2DEngine`：`attach(canvas)` 后自管窗口与画布 `pointer` 与 `wheel` 监听；`subscribe` 与 `getState` 仅在离散状态变更时返回新引用；`readParams(out: Float32Array)` 零堆内存分配写入 17 项参数；资产加载失败返回 `load: { status: 'error', message, retryable: true }` 且 `retryLoad()` 永不 reject；支持 `?seed=` 与 `?debugIrisMask=1`。
    2. 在 `window` 挂载受控调试句柄，形状锁定为：`window.__KUON_SHIN_ENGINE__ = { engine, createLive2DEngine, debug: { sampleIrisMask(), readPhysicsAngles(), hitAreaClientPoint(id) } }`，供 T07 自动化检验与 Sweep 使用。
  - **对应验收条目**：`AC-07`（调试句柄接入）、`AC-13`、`AC-14`、`AC-15`、`AC-16`、`AC-17`（真机无摄像头初验）、`AC-18b`（本地真实 MediaPipe 初始化验证）、`AC-20`（资产错误与 `retryLoad`）。
  - **硬验收标准**：
    1. `pnpm typecheck`、`pnpm test` 与 `pnpm build` 全绿。
    2. `pnpm dev` 下用 `ego-browser` 跑通完整引擎冒烟：① 默认半身渲染、鼠标跟随、三热区点击（通过 `hitAreaClientPoint` 定位）与自动演示运行正常；② 调用 `setDebugIrisMask(true)` + `sampleIrisMask()` 验证 `magentaInside > 0` 且 `magentaOutside === 0`；③ 实测真机 `NO_CAMERA`（若本机存在 `videoinput` 则记 SKIP 并用注入桩验）；④ 使用动画虚拟画布流跑通一次真实本地 `/mediapipe/wasm` + `/mediapipe/models/face_landmarker.task` 初始化，断言无外网请求并记录 MediaPipe 打印的 INFO/W 控制台输出模式供 T07 白名单使用；验完关闭任务空间与 dev server。

- [ ] **T05** `[UI]` 设计系统 Tokens、引擎单例与读数骨架、月光舞台、角标与全状态浮层
  - **前置画板**：`artboard/kuonshinlive2d-design-system`（`DESIGN.md`、`docs/ryugi/specs/2026-12-09-kuonshinlive2d-design.md`）
  - **目标**：严格按 `DESIGN.md` 落地设计系统 Token、模块级引擎单例与读数循环骨架、唯一视口边距接缝、常驻全视口透明月光舞台、舞台角标、全部浮层提示与异常说明卡，避免 T06 回头修改本任务文件。
  - **涉及文件**：
    - `src/ui/styles/tokens.css`（与 `DESIGN.md §2` 代码块一字不差）
    - `src/ui/styles/app.css`
    - `src/ui/engine.ts`（模块级单例 `engine` 与 `useEngineState()`）
    - `src/ui/live-readouts.ts`（`<= 30Hz` 节流循环骨架、角标倍率与帧率 DOM 写入、供 T06 注册滑块的接口）
    - `src/ui/StageViewport.tsx`
    - `src/ui/StageBadge.tsx`
    - `src/ui/StageOverlays.tsx`
    - `src/ui/camera-error-copy.ts`
    - `src/ui/App.tsx`
    - `src/main.tsx`（接管根入口，不包 `<StrictMode>`，引入字体与 `tokens.css`、`app.css` 并渲染 `App`）
    - `src/ui/__tests__/no-raw-colors.test.ts`
    - `src/ui/__tests__/camera-error-copy.test.ts`
  - **实现要点**：
    1. `src/ui/styles/tokens.css` 逐字照搬 `DESIGN.md §2`；`app.css` 用 Tailwind 4 `@theme inline` 映射变量并实现 `prefers-reduced-motion`（加载线静止、提示仅淡入、面板收起瞬时）。引入 `@fontsource-variable/geist`、`@fontsource-variable/geist-mono`，对 `lxgw-wenkai-webfont@1.7.0` 仅引入 Regular 字重样式文件，避免 `dist/` 膨胀几十 MB。
    2. `src/ui/engine.ts` 持有模块级单例 `engine` 与基于 `useSyncExternalStore` 的 `useEngineState()`；`src/main.tsx` 不包裹 `<StrictMode>`，页面生命周期内不调用 `destroy()`（避免画布上下文被释放）。
    3. `src/ui/App.tsx` 定义唯一布局接缝函数 `applyViewportInset({ right, bottom })`：同步更新根元素 CSS 变量 `--stage-inset-right`、`--stage-inset-bottom` 并调用 `engine.setViewportInset({ right, bottom })`，浮层与说明卡全部基于这两个变量在可见区居中。本任务在桌面提供 `360px` 右侧骨架占位、窄屏（`< 768px`）提供 `112px` 底部骨架占位，T06 直接替换为完整调参台与抽屉而不改 `StageViewport`、`StageBadge`、`StageOverlays`。
    4. `src/ui/StageViewport.tsx` 渲染常驻全视口舞台（`--color-stage` 叠加右上 `--stage-moonlight` 径向月光），挂载透明 `<canvas>` 调用 `engine.attach(canvas)` 并在首帧渲染前同步调用 `applyViewportInset`（桌面 `right: 360`、窄屏 `bottom: 112`），展开与收起绝不改变画布容器宽高。
    5. `src/ui/StageBadge.tsx` 置于左上 `left 20px, top 16px`、`pointer-events: none`，单行无边框呈现 `镜头 · 倍率 · 帧率 fps · 输入模式`：输入模式在最右（`鼠标跟随`、`自动演示`、`手动`、`面捕启动中`、`● 面捕中` 使用 `--color-positive`）；倍率 `5ch` 右对齐（随 `30Hz` 循环直写）、帧率 `3ch` 右对齐（对齐 `DESIGN.md §5.7` 勘误，每 `500ms` 直写 DOM）；加载中只显「半身 · 1.00×」，不支持 WebGL2 时整行隐藏。
    6. `src/ui/StageOverlays.tsx` 覆盖全部舞台态与浮层：加载中（可见区居中 `160px` 细线循环滑动与「正在加载模型」）、加载失败（`360px` 说明卡原样等宽展示 `load.message` 及 `retryable` 时「重试」调用 `retryLoad`）、不支持 WebGL2 说明卡（无按钮）、面捕初始化中状态条（「正在打开摄像头…」）、未检测到人脸状态条（消费 `cameraTracking.faceDetected === false`，`--color-warning` 圆点与「未检测到人脸」，UI 不计时）、Base UI Toast `320px` 面捕降级提示（设 `timeout: 0` 不自动消失，滑动关闭同步调用 `dismissCameraTrackingError()`；在进入 `degraded` 那一刻锁定一次已回退的 `state.inputMode` 中文名作为 `{之前的模式}` 并保持，不随后续切模式漂移；完整映射 5 错误码，`INSECURE_CONTEXT` 仅「关闭」无「重试」）。浮层距底 `24px`（窄屏贴抽屉上方 `16px`），同一时刻最多一条，不占文档流。
    7. `src/ui/__tests__/no-raw-colors.test.ts` 扫描 `src/ui/` 下除 `styles/tokens.css` 与 `__tests__/` 外的全部 `.ts`、`.tsx`、`.css`，出现 `#rgb`、`#rrggbb`、`rgb(`、`rgba(` 字面量即失败；`src/ui/__tests__/camera-error-copy.test.ts` 断言 5 个错误码乘 3 种模式名（共 15 组合）文案准确且仅 `INSECURE_CONTEXT` 无重试动作。
  - **禁碰核心功能护栏清单（UI 硬边界）**：
    - 严禁修改 `src/engine/`、`assets/`、`scripts/`、`public/mediapipe/`、`vite.config.ts`、`PRD.md`、`TechStack.md`；
    - 仅允许从 `src/engine/index.ts` 导入符号，严禁深层导入 `src/engine/` 子文件；
    - 严禁在 `src/ui/` 编写 WebGL 调用、着色器、网格形变、Physics3 求解、MediaPipe 调用、手势事件转发或 1 秒无人脸计时器；
    - 严禁将 `readParams` 连续数值或帧率放入 React `useState`；
    - 严禁以 CSS 或 SVG 硬画角色或签名图形（月牙与四角星正式图须向 Sin 索要切图）。
  - **对应验收条目**：`AC-02`（月光舞台氛围）、`AC-17`（5 错误码中文浮层文案与单测）、`AC-19`（角标 `3ch` 防溢出与浮层不推挤文档流）、`AC-20`（加载中、加载失败与重试、无 WebGL2 说明卡）。
  - **硬验收标准**：
    1. `pnpm typecheck`、`pnpm test`（含 `no-raw-colors.test.ts` 与 `camera-error-copy.test.ts`）与 `pnpm build` 全绿，且核查 `dist/` 字体体积无全字重膨胀。
    2. 通过 `ego-browser` 真实渲染自查（桌面 `1440×900` 与窄屏 `390×844`）：使用 `Page.addScriptToEvaluateOnNewDocument` 注入桩（不在产品代码加开关）逐一截屏验证正常态、加载中、加载失败、不支持 WebGL2、面捕降级浮层与角标对齐（含窄屏 `112px` 占位上方 `16px` 浮层），确认对比度 `>= 4.5:1`、无裸色、无脏阴影、无横向溢出，并与画板 `artboard/kuonshinlive2d-design-system` 核对；完成后关闭任务空间与本地服务。

- [ ] **T06** `[UI]` 右侧 18 滑块调参台、快捷控制、5 组表情、30Hz 零分配直写与窄屏三档抽屉
  - **前置画板**：`artboard/kuonshinlive2d-design-system`（桌面 9 态 `d-*` 与窄屏 390×844 `n-*`）
  - **目标**：实现完整右侧 Live2D 参数调参台、18 条全展开原生滑块 30Hz 零分配 DOM 直写、桌面浮层折叠与窄屏三档底部抽屉，直接接入 T05 的 `engine.ts`、`live-readouts.ts` 与 `applyViewportInset`。
  - **涉及文件**：
    - `src/ui/live-readouts.ts`（补充滑块 DOM 写入实现，保留 T05 角标逻辑）
    - `src/ui/InspectorPanel.tsx`
    - `src/ui/QuickControls.tsx`
    - `src/ui/ParamSliders.tsx`
    - `src/ui/App.tsx`（将 T05 骨架占位替换为完整 `InspectorPanel`）
    - `src/ui/__tests__/live-readouts.test.ts`
  - **实现要点**：
    1. `src/ui/live-readouts.ts` 在 `<= 30Hz` 节流循环中调用零分配 `engine.readParams(Float32Array(17))` 与读取 `engine.stats`，同步所有非拖动中滑块（锁定参数的合成值本身等于锁定值，因此双击与键盘改值自动对齐，无需另写同步路径）的 `input.value`、`--fill` 与定宽 `--size-readout` 读数文本（显示值未变跳过 DOM 写入），倍率随 `30Hz` 循环写入（`5ch` 右对齐），帧率保持每 `500ms` 写入（`3ch` 右对齐）。整个热路径不 import `react`。
    2. `src/ui/InspectorPanel.tsx`：
       - 桌面（`>= 768px`）：右侧 `360px` 满高浮层面板（头高 `48px`：「久遠真」与弱文字「Live2D」，内容内部滚动），收起用 `transform: translateX(100%)` 与 `--motion-layout`；收起与展开按钮钉在 `right 8px, top 10px`、`28×28`、展开与收起同坐标、带 `aria-label` 与 Base UI Tooltip；折叠与展开调用 `applyViewportInset({ right: 0 | 360, bottom: 0 })`；
       - 窄屏（`< 768px`）：先用一刻钟验证 `@base-ui/react@1.9.0` Drawer 能否同时满足非模态、常开、点击舞台不关闭与三档吸附（`112px`、`50%`、`90%`），若不能则退回 CSS `transform` 三态底板实现；顶角 `--radius-float`、把手 `36×4`，无面板头与收起按钮，触控尺寸 `44 / 40 / 40`；仅在抽屉吸附停稳后调用一次 `applyViewportInset({ right: 0, bottom: Math.min(drawerHeight, viewportHeight * 0.5) })`，拖动过程中不逐帧调用。
    3. `src/ui/QuickControls.tsx`：
       - 镜头档位：Base UI ToggleGroup 单选「半身」与「全身」，紧贴右侧放 `28×28` 重置镜头图标按钮（带 `aria-label` 与 Base UI Tooltip）；
       - 4 枚 Base UI Switch 严格按序排列：眼镜、鼠标跟随、自动演示、摄像头面捕；后三枚选中态完全由 `state.inputMode` 派生，面捕启动中半透明不可点且同行标「启动中…」不增行；
       - 5 格一行等宽表情 Base UI ToggleGroup（平静求真、好奇、认真专注、微愣、困倦疲惫，`--type-chip` 霞鹜文楷 `14px`），面捕中整组禁用去高亮并在「表情」标题行右侧显示「面捕时表情跟着你的脸走」不增行。
    4. `src/ui/ParamSliders.tsx`：
       - 5 组 Base UI Collapsible（头部 3、眼部 6、眉部与口型 4、身体与呼吸 4、物理 1），首次打开全部展开，展开与收起不做动画；收起组内含锁定参数时在组头计数前显示月光色锁与锁数；「参数」分区标题右侧放「重置参数」文字按钮（调用 `engine.resetParams()`）；
       - 18 条原生 `<input type="range">` 固定四列（名称 `72px` 中文且 Cubism 原名放悬停提示、自适应轨道含默认值星标以 Lucide `sparkle` 8px 占位、`--size-readout` 定宽右对齐等宽读数、`--size-lock` 锁槽）；
       - 读数精确格式：角度 6 项带正负号 1 位小数（`+12.5`），`[-1, 1]` 参数带正负号 2 位小数（`+0.32`），`[0, 1]` 参数与 `physicsScale` 无符号 2 位小数（`1.00`）；
       - 拖动或键盘改值调 `setParam`（键盘左/右箭头小步进，Shift 加左/右箭头角度 `5`、其余 `0.1`），双击滑块调用 `setParam(id, defaultValue)` 回到星标并锁定；仅锁定态亮月光锁并点击调 `unlockParam`，未锁时锁槽留空；`physicsScale` 读写 `state.physicsScale` 与 `setPhysicsScale`，保留空锁槽对齐；模型未就绪时整列禁用。
  - **禁碰核心功能护栏清单（UI 硬边界）**：
    - 严禁修改 `src/engine/`、`assets/`、`scripts/`、`public/mediapipe/`、`vite.config.ts`、`PRD.md`、`TechStack.md`；
    - 仅允许从 `src/engine/index.ts` 导入符号；
    - 严禁在 UI 维护第二套 `inputMode` 状态机、`showcase` 快照恢复逻辑、参数混合逻辑或 1 秒无人脸防抖计时器；
    - 严禁逐帧修改画布容器宽度或开启第二个 JS 动画循环；
    - 严禁在滑块、开关或表情区域套卡片或加多余边框，严禁给读数做滚动动画。
  - **对应验收条目**：`AC-10`、`AC-11`、`AC-12`、`AC-14`、`AC-15`、`AC-19`（桌面 9 态与窄屏 390×844 坐标稳态与双端适配）。
  - **硬验收标准**：
    1. `pnpm typecheck`、`pnpm test`（`live-readouts.test.ts` 运行于 `node` 环境，静态断言 `src/ui/live-readouts.ts` 不 import `react`，并用最小假元素 `{ value, textContent, style: { setProperty } }` 断言格式正确、值未变时零写入与拖动中不回写；`no-raw-colors.test.ts` 与 `camera-error-copy.test.ts` 同步全绿）与 `pnpm build` 全绿。
    2. 通过 `ego-browser` 在 `1440×900`（全部 9 态含面板折叠与展开）与 `390×844`（三档抽屉）做真实渲染自查，核对 `DESIGN.md §9` 清单每一项，并与画板 `artboard/kuonshinlive2d-design-system` `d-*` 与 `n-*` 逐态对比截图留证，确认任意状态切换与滑块拖动跨正负号时控件坐标偏移 `0px`、无文字裁切与横向溢出，键盘走通全部控件且焦点环可见；完成后关闭任务空间与本地服务。

- [ ] **T07** `[Main]` 端到端确定性验收编排器、AC-07 48 组合实测与 `.claude/skills/verify/` 落地
  - **目标**：编写基于系统 Node 编排加 `ego-browser nodejs` 阶段脚本的生产预览验收套件，完成可自动化项的机器取证与视觉项的关键帧截图留证，并按 `pstack:create-verification-skill` 落地项目级 `verify` Skill 供阶段 4 Sweep 与后续维护复用。
  - **涉及文件**：
    - `scripts/verify-runtime.mjs`（系统 Node 编排器）
    - `scripts/verify-runtime/*.ego.js`（非 session 模式 `ego-browser nodejs` 阶段脚本）
    - `.claude/skills/verify/SKILL.md`
    - `.claude/skills/verify/features/README.md`
    - `.claude/skills/verify/features/stage-and-camera.md`
    - `.claude/skills/verify/features/inspector-and-params.md`
    - `.claude/skills/verify/features/expressions-and-showcase.md`
    - `.claude/skills/verify/features/camera-tracking-and-errors.md`
    - `Agent.md`（同步登记最终开发、测试、构建与验证命令）
  - **实现要点**：
    1. **编排器与 `ego-browser` 驱动架构（严格对齐实机运行时约束）**：
       - `scripts/verify-runtime.mjs` 用系统 Node `spawn` 启动 `pnpm preview --port 4173 --strictPort` 并等待服务就绪；将绝对输出路径与端口注入各阶段 `scripts/verify-runtime/*.ego.js` 脚本文本；逐阶段通过 stdin 送入非 session 模式的 `ego-browser nodejs` 执行；每个阶段脚本末尾向 stdout 输出 `@@RESULT <json>` 供编排器解析；`finally` 块无条件另起一个仅执行 `task.finish({ keep: [] })` 的清理脚本，随后杀掉 `pnpm preview` 进程。
       - 阶段脚本只使用 `ego-browser` guide 列出的全局 API，任务空间显式通过 `profiles()` 查找 `Sin (Chrome)`（当前 `Profile 6`）。所有证据与截图输出至 `.workflow/sweep/runtime-verify/`（已被 `.gitignore` 忽略）。
       - 任意单次 `page.evaluate` 不超过 `10` 秒：30 秒帧率采样改为「页内启动采样并将状态存至 `window`，Node 侧执行 `page.waitForTimeout(30000)`，再 `evaluate` 取数」。
       - 视口切换使用 CDP `Emulation.setDeviceMetricsOverride` 后 `reload`；异常态、错误码与虚拟视频流统一用带幂等守卫的 `Page.addScriptToEvaluateOnNewDocument` 注入桩；控制台与浏览器告警通过 CDP `Runtime.enable` 与 `Log.enable` 采集；零外网请求通过 `performance.getEntriesByType('resource')` 断言全部同源。
    2. **覆盖全部验收口径（区分机器断言与截图目检）**：
       - **资产与零外网（AC-01、AC-04、AC-16）**：复跑 `python3 scripts/verify-parts.py`；扫描 `package.json`、`pnpm-lock.yaml` 与 `dist/` 零 Cubism SDK；断言资源条目全同源、首屏未调 `getUserMedia` 且未请求 `/mediapipe/`；
       - **性能与零报错（AC-05）**：采样前先断言 `document.visibilityState === 'visible'` 且 2 秒预热 rAF `>= 55`（否则报环境不满足，不判产品失败）；在 `1440×900` 连续运行默认视图 30 秒与自动演示 30 秒，断言滚动平均 `stats.fps >= 55`、`stats.textureBytes <= 128MB`，且这两段 30 秒内零 `console.error`、零未捕获异常、零 `unhandledrejection`；
       - **眼白遮罩 48 组合（AC-07）**：开启 `setDebugIrisMask(true)`，遍历 8 边界视线（`(-1, 0)`、`(1, 0)`、`(0, -1)`、`(0, 1)`、`(-1, -1)`、`(-1, 1)`、`(1, -1)`、`(1, 1)`）乘 3 眼开合度（`1.0`、`0.4`、`0.0`）乘 2 转头角（`-30`、`30`）共 48 组组合，逐组调用 `debug.sampleIrisMask()`，断言全部 48 组 `magentaOutside === 0` 且睁眼与半睁眼 `magentaInside > 0`、闭眼 `magentaInside === 0`；
       - **视觉截图留证与交互断言（AC-02、AC-03、AC-06、AC-08 至 AC-15）**：对 `AC-02` 默认外观、`AC-03` 全部极值角度（含 `ParamAngleZ ±30` 与 XY 四对角、`ParamBodyAngleX ±10`）、`AC-10` 戴镜极值、`AC-11` 半身与全身连切 5 次采集关键帧截图留证供 Reviewer 与 Sweep 目检；通过 `debug.readPhysicsAngles()` 与 `debug.hitAreaClientPoint(id)` 断言 AC-08 物理滞后收敛、AC-09 `physicsScale` `0`、`1.0`、`2.0` 三档运行态零 `NaN`（切后台 5 秒以 T02 单测为准）、AC-12 缩放拖拽不误触点击、AC-13 `?seed=sweep-check` 静置 15 秒与三热区点击、AC-14 5 组表情与 20 秒演示快照恢复、AC-15 滑块锁定、单解、单眼锁停眨眼与重置参数；
       - **面捕降级、虚拟流、坐标稳态与异常韧性（AC-17、AC-18b、AC-19、AC-20）**：真机 `NO_CAMERA` 先探测 `enumerateDevices()`，存在 `videoinput` 时记 SKIP 并转注入桩；再以注入桩端到端验证 `PERMISSION_DENIED`（`getUserMedia` 抛 `NotAllowedError`）与 `INSECURE_CONTEXT`（删除 `navigator.mediaDevices`），断言浮层中文文案、开关复位、模式回退及 `INSECURE_CONTEXT` 无「重试」按钮；AC-18b 同时桩 `enumerateDevices`（返回一个 `videoinput`）与 `getUserMedia`（每帧持续重绘的虚拟画布 `captureStream(30)`），验证开启、连续 `1` 秒无人脸提示、关闭后 `readyState === 'ended'`，面捕段断言零未捕获异常与零 `unhandledrejection` 并按 T04b 实测白名单过滤 MediaPipe INFO/W 输出；在 `1440×900` 与 `390×844` 采样全部滑块、锁按钮、开关、表情格与收起按钮 `getBoundingClientRect()` 断言坐标偏移 `=== 0px` 且无横向滚动条；调用 `WEBGL_lose_context` 丢失与恢复验证画面重建，循环创建新 `<canvas>` 执行 10 次引擎创建与 `destroy()` 断言 `stats.glObjectCount === 0` 且 `Log.entryAdded` 无泄漏告警，验证无 WebGL2 与损坏 Rig 呈现可读中文错误态与重试按钮。
    3. 按 `pstack:create-verification-skill` 编写 `.claude/skills/verify/SKILL.md`（含 `name: verify` frontmatter、Launch、Doctor、Drive、Evidence、Cleanup、Helpers）及 4 份功能地图（每份含 `Sub-features`、`How to get to it (user POV)`、`Driving it with ego-browser`、`Gotchas`）。
    4. 端到端完整试跑一次 `.claude/skills/verify/SKILL.md` 的 Launch、Doctor、Drive、Evidence、Cleanup 全流程，确认证据文件在清理后完整留存且无残留后台进程。
  - **对应验收条目**：串联终验 `AC-01` 至 `AC-20`（`AC-18c` 外接摄像头端到端验收标注为由 Sin 手动验收，不阻塞 V1 交付）。
  - **硬验收标准**：
    1. `pnpm typecheck`、`pnpm test`、`pnpm build`、`python3 scripts/verify-parts.py --self-test`（22/22）、`python3 scripts/verify-parts.py`（9/9）全绿。
    2. `node scripts/verify-runtime.mjs` 退出码为 `0`，结构化报告证实 48/48 眼白遮罩品红溢出为 `0`、默认与自动演示各 30 秒 `fps >= 55`、`textureBytes <= 128MB`、`glObjectCount === 0`、零外网请求、`0px` 控件坐标偏移、AC-17 三路径端到端通过与关键帧截图落盘。
    3. `.claude/skills/verify/SKILL.md` 端到端试跑通过，清理后无残留 `vite preview` 进程且证据留存。

---

## AC-01 至 AC-20 全覆盖追踪矩阵

| 验收项 | 一句话要求 | 主实现任务 | 终验任务与实证方式 |
| --- | --- | --- | --- |
| `AC-01` | 双母版定稿、20 至 26 部件合规、RGB/Hausdorff/留边/去白边 | 阶段 2 + T01 | T01 与 T07：`python3 scripts/verify-parts.py` 退出码 `0` |
| `AC-02` | 角色外观细节、默认无眼镜、零设计禁区 | T03 + T05 | T03 冒烟截图与 T07 生产截图，由 Reviewer 与 Sweep 目检 |
| `AC-03` | 极端头身姿态（含 Z ±30 与 XY 四对角）无空洞撕裂错位 | T02 + T03 | T02 `ParamAngleZ=30` 角度单测与 T07 逐姿态截图目检 |
| `AC-04` | 零 Live2D Cubism SDK，纯 WebGL2 渲染 | T01 + T03 | T01 与 T07：依赖、锁文件与 `dist/` 扫描 |
| `AC-05` | `1440×900` 默认与演示各 30 秒：`fps >= 55`、`textureBytes <= 128MB`、零报错 | T03 | T07：预热核验后两段 30 秒连续采样与零 `console.error` 断言 |
| `AC-06` | `ParamAngleX=30` 视差递减、后发反向、远侧（画面右半脸）收窄 | T02 + T03 | T02 Vitest 数值断言与 T07 运行态复验 |
| `AC-07` | `#FF00FF` 调试模式 48 组合 `gl.readPixels` 遮罩外 `0` 溢出 | T03 + T04b | T03/T04b 同步离屏 FBO 单组实证与 T07 48 组合全量实测 |
| `AC-08` | `manual` 模式 7 目标部件相位滞后、1 至 3 次 `>= 0.5°` 回弹、2 秒内 `< 0.5°` | T02 | T02 Vitest 惯性物理断言与 T07 运行态复验 |
| `AC-09` | `physicsScale` `0`、`1.0`、`2.0` 与后台 5 秒恢复零 `NaN`、零发散 | T02 | T02 Vitest 权威单测与 T07 三档运行态零 `NaN` 复验 |
| `AC-10` | 眼镜平滑戴摘、前突视差、短镜腿不压侧发、不遮星瞳 | T03 + T06 | T07：戴镜极值转头截图，由 Reviewer 与 Sweep 目检 |
| `AC-11` | 默认半身、半身与全身连切 5 次平滑无白闪且清零用户缩放平移 | T03 + T06 | T03 单测与 T07 连续 5 次切换截图目检 |
| `AC-12` | `0.5x` 至 `2.5x` 滚轮缩放、安全边界拖拽不误触点击、重置镜头 | T03 + T06 | T03 单测与 T07 浏览器实测 |
| `AC-13` | 零权限弹窗、15 秒静置呼吸与眨眼（`?seed=`）、全视口跟随、1 秒回中、三热区点击 | T04a + T04b | T04a 单测与 T07 实测 |
| `AC-14` | 5 组表情与 20 秒自动演示、快照恢复与不中断清单 | T04a + T06 | T04a 单测与 T07 20 秒实测 |
| `AC-15` | 滑块锁定、单独解锁、单侧眼锁暂停双侧眨眼、重置参数范围 | T04a + T06 | T04a 单测、T06 自查与 T07 实测 |
| `AC-16` | 首屏零权限、不预下载 MediaPipe、零外网请求、断网一致 | T01 + T04a | T04a 单测、T04b 真实初始化与 T07 资源同源断言 |
| `AC-17` | 真机 `NO_CAMERA` 与注入桩 5 错误码、超时、竞态四项断言与中文文案 | T04a + T05 | T04a 注入桩单测、T05 15 组合文案单测与 T07 三路径端到端 |
| `AC-18a` | ARKit 52 夹具回放自拍镜像真值表与映射容差 | T04a | T04a Vitest 夹具测试 |
| `AC-18b` | 虚拟视频流开启、墙钟 1 秒无人脸、关闭 `readyState === 'ended'` | T04a + T04b + T05 | T04a 单测、T04b 本地真实初始化与 T07 双桩动画流实测 |
| `AC-18c` | 外接摄像头端到端验收 | T04a + T04b + T05 + T06 | Sin 外接摄像头人工验收（不阻塞 V1 交付） |
| `AC-19` | `1440×900` 与 `390×844` 全状态控件坐标偏移 `0px`（帧率 `3ch`）、无裁切溢出 | T05 + T06 | T06 真实渲染自查与 T07 坐标脚本断言 |
| `AC-20` | `WEBGL_lose_context` 恢复、10 次新画布销毁 `glObjectCount === 0`、无 WebGL2 与资产错误态 | T03 + T04b + T05 | T03 冒烟与 T07 全量端到端自动化验证 |
