<div align="center">

# KuonShinLive2D

**久遠真（Kuon Shin）2.5D Live2D WebGL2 交互模型与实时调参台**

零 Live2D Cubism SDK · 纯 TypeScript WebGL2 形变与物理引擎 · Nano Banana 3 原生透明拆层（42 件） · 离线 MediaPipe ARKit 52 面捕

[![Live Demo](https://img.shields.io/badge/Live_Demo-kuonshinlive2d.pages.dev-38ce80?style=flat-square)](https://kuonshinlive2d.pages.dev)
[![License: MIT](https://img.shields.io/badge/Code_License-MIT-e8dcc4?style=flat-square)](./LICENSE)
[![Layer Splitting: Nano Banana 3](https://img.shields.io/badge/Layer_Splitting-Nano_Banana_3-f5cc3e?style=flat-square)](#立绘拆层与-nano-banana-3)
[![WebGL2](https://img.shields.io/badge/Renderer-WebGL2-3b2f5c?style=flat-square)](#架构概览)
[![Zero SDK](https://img.shields.io/badge/Cubism_SDK-None-2d2b38?style=flat-square)](#核心特性)
[![Offline MediaPipe](https://img.shields.io/badge/Face_Tracking-Offline_ARKit_52-2d2b38?style=flat-square)](#交互与控制)
[![Node >= 20.19](https://img.shields.io/badge/Node-%3E%3D20.19-2d2b38?style=flat-square)](#本地开发)

[在线演示](#在线演示) · [演示视频](#实时演示) · [核心特性](#核心特性) · [立绘拆层与 Nano Banana 3](#立绘拆层与-nano-banana-3) · [踩坑指南](./docs/PITFALLS.md) · [架构概览](#架构概览) · [本地开发](#本地开发) · [许可与版权](#许可与版权)

<br />

<img src="./docs/media/hero-desktop.png" alt="KuonShinLive2D 桌面端主界面" width="100%" />

</div>

---

## 在线演示

- **Cloudflare Pages**：[https://kuonshinlive2d.pages.dev](https://kuonshinlive2d.pages.dev)（连接 `main` 分支自动构建部署）

> 无摄像头环境下可直接使用鼠标跟随、24 秒自动演示、5 组表情预设、热区点击与 18 条参数滑块；开启「摄像头面捕」后将在浏览器本地加载模型与 WASM，**不产生任何外网请求**。

---

## 实时演示

下方为 GitHub 内联自动播放预览（裁剪自实机录屏，760×475）：

<div align="center">
  <img src="./docs/media/demo-preview.gif" alt="KuonShinLive2D 实时交互演示动图" width="88%" />
</div>

<p align="center">
  完整高清演示视频（1280×800 · 30 fps · 10.8 s · 1.5 MB）：
  <a href="./docs/media/demo-showcase.mp4"><strong>docs/media/demo-showcase.mp4</strong></a>
</p>

演示依次展示了鼠标跟随与头身联动、刘海/侧发单层飘动、自然眨眼、「好奇」歪头呆毛弹跳、「微愣」星瞳放大与口型变化、细框眼镜切换，以及「半身 ↔ 全身」镜头缓动过渡。

### 五组表情预设

<img src="./docs/media/expressions-showcase.png" alt="五组预设表情展示" width="100%" />

### 细框眼镜、全身镜头与移动端适配

<img src="./docs/media/views-and-glasses.png" alt="细框眼镜特写、全身月光舞台与移动端 390x844 三档抽屉" width="100%" />

---

## 核心特性

- **零 Cubism SDK 自研 WebGL2 引擎**：使用纯 TypeScript 实现 4×4 与 1D 三次 Bézier 曲面形变、统一 `Body → Neck → Head` 正向运动学，以及 6 通道 Stencil 裁剪管线（左右眼白虹膜遮罩、AIUEO 口腔内腔裁剪、下颌颈影、刘海额影、透发眉眼二遍半透明渲染）。
- **42 件透明分件与紧凑显存占用**：全部部件存放在 `assets/parts-v2/`，由可复现脚本 `scripts/promote-v3-parts.py` 统一生成紧裁贴图与 `assets/rig/shin.rig.json`（含后发内层去重、上额角原画紫发衬底、双耳内延搭接舌片与刚性锚点计算）。实测原始贴图 `16.45 MB`，Mipmapped 显存 **`21.91 MB`**（预算 `≤ 24 MB`）。
- **立体的头侧与头发细节**：
  - 双耳具备负向俯仰视差（抬头耳朵下沉、低头耳朵上抬）、近耳贴脸微展与远耳水平透视压扁，避免转头脱节或平面贴图感。
  - 后发裁为纯内层阴影体量，外圈游丝与底部奶白发梢归属左右侧发单层呈现，发顶与刘海共享视差深度，月牙发夹刚性绑定于右侧发。
- **11 条多级耦合摆物理与 2D 眼部果冻高光**：固定 `1/120 s` 子步长求解（单帧 `dt` 上限 `1/30 s`，挂起恢复不发散），叠加受物理强度滑块 `physicsScale`（`0–2`）控制的待机微风与歪头重力垂落补偿。
- **完全离线的可选摄像头面捕**：`@mediapipe/tasks-vision` 的 WASM 运行时与 `face_landmarker.task` 模型均随构建产物静态部署；`vite.config.ts` 中的构建插件在打包阶段移除 MediaPipe 捆绑包内硬编码的遥测上报类，实现真正的零外网请求。
- **低开销实时调参台与双端布局**：
  - 全视口透明 WebGL2 画布常驻，面板展开/收起通过引擎 `setViewportInset({ right, bottom })` 平滑调整角色视觉中心，不重建画布上下文。
  - 18 条实时镜像滑块与舞台角标运行在 React 之外的 `≤ 30 Hz` 直写循环中，同精度不变时不触碰 DOM。
  - 桌面端支持右侧 `360 px` 可折叠面板；窄屏（`< 768 px`）自动切换为基于 `@base-ui/react` 的三档非模态底部抽屉（`112 px` / `50%` / `90%`）。
- **完整确定性验证**：内置 `96` 条 Vitest 单元测试、42 件资产与 VRAM 离线校验脚本，以及覆盖 48 组合眼白 Stencil 遮罩零溢出、物理滞后收敛与 WebGL Context Loss 恢复的运行时验收脚本。

---

## 交互与控制

| 能力 | 说明 |
| --- | --- |
| **输入模式（互斥）** | `鼠标跟随`（全视口跟踪，离窗 1 s 平滑回中）、`自动演示`（24 s 循环剧本，轮播表情与戴镜）、`摄像头面捕`（可选本地 ARKit 52 驱动，无摄像头时自动提示并安全回退）、手动滑块接管 |
| **镜头控制** | `半身` / `全身` 预设 400 ms 平滑切换、滚轮缩放（`0.5× – 2.5×`）、安全边界内拖拽平移、一键重置镜头 |
| **表情预设** | `平静求真`、`好奇`、`认真专注`、`微愣`、`困倦疲惫` |
| **配件开关** | 细框眼镜实时显隐（随头骨俯仰/转头同步透视） |
| **舞台点击热区** | 点击呆毛、脸部或胸前星牌触发对应物理冲量与微反应 |
| **手动参数锁定** | 拖动 18 条滑块中的任意一项可即时覆盖并锁定该参数，支持单项解锁或一键重置 |

### OBS 直播模式与快捷键

- **OBS 内置浏览器源（原生透明底）**：添加浏览器源并填入 `?obs=1&camera=1`（或从右侧「直播 / OBS」区一键复制），进入零 UI、零边框、WebGL2 原生透明画布（`RGBA (0, 0, 0, 0)`）的居中直播模式，页面就绪后自动开启摄像头面捕。
- **外部浏览器绿幕窗口采集**：在外部浏览器打开 `?obs=1&bg=green&camera=1`（纯 `#00FF00` 绿幕底），配合 OBS「窗口采集 + 色度键」即可使用。
- **可选 URL 参数**：`obs=1`（兼容 `live=1`）、`bg=transparent|green|dark`、`camera=1`、`input=mouse|demo|camera`、`view=bust|full`、`glasses=1|0`、`expr=calm_truth|curious|focused|startled|sleepy`。
- **全局快捷键**（未按修饰键且焦点不在文本输入框时生效）：`1-5` 切 5 组表情 · `G` 细框眼镜 · `B` 循环背景（夜空 / 透明 / 绿幕） · `V` 半身/全身镜头 · `L` 纯净直播模式开关 · `Esc` 退出直播模式。

---

## 立绘拆层与 Nano Banana 3

没有手工 Photoshop PSD 拆件师的前提下，把一张完整的静态二次元立绘拆成可直接驱动的 42 层 Live2D 部件，是这个项目最关键的一道坎。我们先后踩过两条弯路：

1. **纯脚本抠图 + 遮挡补全**：能锁死正面像素，但一做大角度转头/眨眼/抬眉，压在头发下的眉眼、被领口遮住的脖颈与分层边缘极易露馅。
2. **普通单图绿幕重绘**：去背后画风、眼神神韵和发丝高光都会相对原母版明显漂移，拼回来“不像本人”。

最终让整套 v2 资产成型的是 Google 的 **Nano Banana 3（`gemini-nano-banana-3`）原生透明背景多图层拆解能力**——我们调研了同样提供该能力的 **Google Flow**，并在 **Google AI Studio** 中完成了全部 42 件原生 `2K/1K` 透明 RGBA 图层的实际拆解（直接从原母版单跳输入、每轮控制在 `≤ 4` 个图层以防漏层）：

- **像素级锁死原画**：42 件原生透明层直接叠回原母版时，全身像素差中位数达到 **`0.00`**，平均绝对差仅 **`1.93 / 255`**，完整保住了原立绘的五官神态、渐变奶白发梢与针织纹理。
- **开箱即带干净 Alpha 通道**：省去了绿幕抠图与去溢色损耗，发丝半透明边缘、细框眼镜与 7 层眼部 / 5 层口型组件均可直接进入后续管线。
- **确定性脚本精修兜底**：在 Nano Banana 3 产出的原生图层之上，再用 `scripts/promote-v3-parts.py` 做动效级几何后处理（剥离后发与侧发重复的外圈卷发、补齐上额角原画紫发衬底、给双耳向脸侧延展下颌斜率搭接舌片、紧裁控制 Mipmapped 显存至 `21.91 MB`，并导出 `assets/rig/shin.rig.json`）。

> 关于项目推进中遇到的 6 个核心视觉与拆层大坑（纯脚本硬抠透发冲突、绿幕重绘漂移、太阳穴台阶与刘海僵硬、双耳俯仰反向与扯断、后发 `98.2%` 重画重影与发夹下秃缝、微愣重影眉）及改前后实拍对照，见 **[docs/PITFALLS.md](./docs/PITFALLS.md)**。

---

## 架构概览

```mermaid
flowchart LR
  Input["输入源<br/>鼠标跟随 / 自动演示 / 本地 MediaPipe / 手动滑块"] --> Mixer["参数混合器<br/>params-mixer.ts"]
  Mixer --> Physics["11 链耦合摆 + 2D 眼高光<br/>physics.ts (1/120s 固定子步)"]
  Rig["资产清单与 42 件 RGBA 分件<br/>shin.rig.json + parts-v2/*.png"] --> Validator["RigManifest 校验<br/>rig-validator.ts"]
  Validator --> Deformer["2.5D Bézier 形变与 FK 求值<br/>deformer.ts + bezier-warp.ts"]
  Mixer --> Deformer
  Physics --> Deformer
  Camera["镜头与视口边距<br/>camera.ts (setViewportInset)"] --> Renderer["WebGL2 渲染管线<br/>renderer.ts (6 通道 Stencil)"]
  Deformer --> Renderer
  Engine["引擎公开入口<br/>src/engine/index.ts"] --> UI["React 19 控制台<br/>src/ui/* (离散状态订阅)"]
  Engine -. "≤30Hz 零分配直写 DOM" .-> Readouts["live-readouts.ts"]
```

---

## 技术栈

- **立绘原生拆层**：Google **Nano Banana 3**（`gemini-nano-banana-3`，原生 `2K` 透明 RGBA 多图层拆解，于 Google AI Studio 完成；Google Flow 亦提供同款能力）+ Python / Pillow / NumPy 确定性精修管线
- **渲染与算法**：原生 WebGL2、TypeScript 7、自研 Bézier 曲面形变与弹簧阻尼物理求解器
- **离线面捕**：`@mediapipe/tasks-vision`（本地静态 WASM + `face_landmarker.task`）
- **界面层**：React 19、Tailwind CSS v4、`@base-ui/react`、`lucide-react`
- **构建与测试**：Vite 8、Vitest 5、pnpm

---

## 本地开发

环境要求：**Node.js >= 20.19** 与 **pnpm**。

```bash
# 安装依赖
pnpm install

# 启动开发服务器
pnpm dev

# 类型检查
pnpm typecheck

# 运行单元测试（96 条）
pnpm test

# 构建生产包（输出至 dist/，自动复制 42 件分件、rig 与本地 MediaPipe WASM）
pnpm build

# 离线校验 42 件分件清单与 VRAM 预算（需 Python 3 + Pillow）
python3 scripts/verify-parts-v2.py

# 本地预览生产包
pnpm preview --host 127.0.0.1 --port 4173
```

---

## 目录结构

```text
KuonShinLive2D/
├── assets/
│   ├── parts-v2/           # 42 件生产用透明 RGBA 分件（Mipmapped VRAM 21.91 MB）
│   └── rig/shin.rig.json   # 骨骼层级、网格密度、形变参数、11 条物理链与 5 组表情预设
├── docs/
│   ├── PITFALLS.md         # 6 个核心拆层与动效穿帮大坑及改前后对照
│   └── media/              # README 与踩坑指南的实机图、动图与视频（不打入 dist/）
├── public/
│   ├── _headers            # 静态托管 WASM MIME 与长缓存响应头
│   └── mediapipe/models/   # 本地离线 face_landmarker.task 模型
├── scripts/
│   ├── promote-v3-parts.py # 透明分件后处理与 shin.rig.json 生成脚本
│   ├── verify-parts-v2.py  # 42 件资产完整性与 24 MB VRAM 预算校验
│   └── verify-runtime.mjs  # 23 项运行时自动化验收脚本
├── src/
│   ├── engine/             # 零 UI 依赖的 WebGL2 2.5D 引擎与单元测试
│   ├── ui/                 # 深色月光舞台与双端调参台界面
│   └── main.tsx            # 应用入口
├── .node-version           # 锁定构建环境 Node 22
├── vite.config.ts          # 静态资源白名单映射与 MediaPipe 遥测剥离插件
└── LICENSE                 # MIT 代码协议 + 原创角色素材版权声明
```

---

## 部署

仓库已针对静态托管平台做好零后端配置（推荐 **Cloudflare Pages** 或 **Vercel**）：

- **Build command**：`pnpm build`
- **Build output directory**：`dist`
- **Node version**：`22`（根目录 `.node-version` 已声明）
- **单文件体积**：最大产物为 MediaPipe WASM（`14 MB`），满足 Cloudflare Pages `25 MiB` 单文件限制；`public/_headers` 已配置 `.wasm` 的 `application/wasm` 响应头。

---

## 许可与版权

- **源代码与脚本**：基于 [MIT License](./LICENSE) 开源。
- **原创角色与美术素材**：`assets/` 下关于 **久遠真（Kuon Shin）** 的角色设定、立绘原图与分层贴图素材（含 `assets/parts-v2/` 与 `assets/rig/`），以及 `public/` 下的头像图标文件保留所有权利（`All Rights Reserved © 2026 sin6626`），仅供本地学习与运行本演示使用；如需二次分发或用于商业项目，请替换为自有角色图层。
