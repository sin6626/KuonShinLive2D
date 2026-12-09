# KuonShinLive2D · 阶段 2 Taste 调研提案（技术栈 + 参考站）

- 作者：UI Agent（claude-opus-5-5）
- 日期：2026-12-09
- 状态：**待 Sin 挑选**（挑定后写入 `TechStack.md`，再进阶段 2 第 3 步 Ryugi 设计系统）
- 依据：`PRD.md`（Main 当前修订版，重点是 §4.4 调参台契约、§5「实时数值以 `<= 30Hz` 拉取快照直写 DOM，不进框架响应式状态」、AC-05、AC-19）、`ui-rules.md`、`KuonShin/setting.md`
- 版本号：2026-12-09 从 npm registry 逐个实查；参考站：2026-12-09 用 ego-browser 实际打开并截图核对

---

## 0. 结论

**推荐组合 A「月下工坊」：**

| 层 | 选型 |
| --- | --- |
| 构建与框架 | Vite 8.4 + React 19.3 + TypeScript 7.0 + Tailwind CSS 4.3 |
| 原语 | Base UI 1.9 直接用，不经 shadcn 中转 |
| 18 条参数滑块 | 原生 `<input type="range">`，由一个纯 TS 循环以 30Hz 直写 DOM |
| 动效 | CSS transition + Base UI 自带的 `data-starting-style` / `data-ending-style`；V1 不装动画库 |
| 字体 | Geist Mono 显示读数，Geist Sans 加苹方做界面，霞鹜文楷只在久遠真「说话」的地方用 |
| 图标 | Lucide |
| 明确不装 | shadcn CLI、Radix、Vaul、Sonner、Motion、GSAP、AI Elements、coss ui、Kibo UI、Leva、Tweakpane、NumberFlow、zustand |

选它的三个理由：

1. 它满足 PRD §5 的硬约束：连续值不进 React，只有低频离散状态进 React。
2. 主线程留给 WebGL2、Physics3 和 MediaPipe。UI 动效只动合成器属性，不再开第二个 JS 动画循环。
3. 和 Sin 的个人站 SinPersonalSpace 同一套底座（Base UI 1.9.0、React 19.3、Tailwind 4、Lucide、霞鹜文楷），pnpm store 里已经有这些包，硬链接复用，几乎不占新磁盘。

需要 Sin 拍板的 5 件事见文末 §3。

---

## 板块一：前端与视觉交互技术栈

### 1.1 PRD 里决定选型的 4 条硬约束

1. **热路径不进框架。** PRD §5 规定实时数值以 `<= 30Hz` 拉取快照直写 DOM。§4.4-4 又要求「未锁定的滑块实时显示引擎合成后的当前值」。所以不只是数字，18 个滑块的拇指位置也要每秒跟着引擎变 30 次。滑块选型由这条决定（见 1.3②）。
2. **主线程是共享的。** WebGL2 渲染、Physics3 求解，以及打开面捕时的 MediaPipe 推理都在主线程上。AC-05 要求 `>= 55fps`，所以 UI 动画只能走 `transform` / `opacity` 这类合成器属性。
3. **控件坐标偏移 0px。** AC-19 和 §4.4-5 要求读数用等宽数字、固定宽度容器，浮层不占文档流。
4. **状态多。** 界面有 7 种状态，三个输入模式开关互斥，`camera` 模式下表情按钮置灰，滑块有锁定标识。焦点管理、键盘操作和读屏都要靠成熟的原语，不能手搓。

### 1.2 三套候选组合

| 维度 | **A 月下工坊（推荐）** | B 零框架纯 TS | C 调参器速成 |
| --- | --- | --- | --- |
| 取向 | 工坊级精工：成熟无障碍原语，外壳样式完全自己控制 | 极简主义：把「零 SDK」也延伸到 UI | 最快出可用面板 |
| 框架 | React 19.3 | 无，原生 DOM + TS | React 19.3 |
| 原语 | Base UI 1.9 | 原生 `<dialog>`、Popover API、`<details>`、`<button aria-pressed>` | Leva 0.10 / Tweakpane 4 / DialKit 整块当面板 |
| 18 滑块 | 原生 range，30Hz 直写 | 原生 range，30Hz 直写 | 库自带滑块 |
| 浮层 / 抽屉 / 提示 | Base UI Toast / Drawer / Tooltip | 全部手写 | 不支持 |
| 新增运行时依赖 | `react`、`react-dom`、`@base-ui/react`、`lucide-react`，外加字体包 | 0（字体除外） | 1 个调参库，外加 React |
| 主要风险 | 低。唯一需要手写的是「实时镜像滑块」，约 60 行 | 7 种状态、互斥开关、焦点陷阱、抽屉手势全部手写，违反 ui-rules §3.6「严禁手搓半残原生浮层」，UI 代码量最大 | 外观是工具自己的，过不了 Name-Swap Test；锁定标识、7 种状态浮层、390px 抽屉都做不了；Tweakpane 最后发布于 2024-11 |
| 适合 | 本项目 | 纯引擎技术 Demo，不在乎调参台体验时 | 只适合给 Main 做 dev-only 调试面板（见 1.3③） |

### 1.3 分维度选型

#### ① 构建与框架

| 包 | 最新版（发布日期） | 说明 |
| --- | --- | --- |
| `vite` | 8.4.2（2026-12-08） | Vite 8 于 2026-03 稳定，默认用 Rolldown 打包 |
| `@vitejs/plugin-react` | 6.3.1（2026-12-02） | |
| `react` / `react-dom` | 19.3.1（2026-10-14） | |
| `typescript` | 7.0.2（2026-07-08） | Go 原生编译器，类型检查很快，Sin 的 Suzuri 已在用。如果某个工具依赖 TS 的 JS API 跑不起来，再退回 5.x |
| `tailwindcss` + `@tailwindcss/vite` | 4.3.5（2026-11-06） | |

不采用：

- Next.js：纯本地单页，不需要 SSR 和路由。
- React Compiler：热路径根本不经过 React，收益接近零。
- zustand：引擎本身就是 store，UI 再存一份会出现两个真相源。

**与 `src/engine/` 的对接方式（零耦合）：**

```
src/engine/（纯 TS，Main） ──只经 src/engine/index.ts──▶ src/ui/（UI Agent）
  低频离散状态 ── subscribe + getState ──▶ useSyncExternalStore ──▶ React 渲染
  高频连续值  ── readParams(快照) ──────▶ startLiveReadouts()，纯 TS，<= 30Hz 直写 DOM
  用户操作    ◀── 语义方法 setParam / setInputMode / setExpression …
```

热路径草图（V1 唯一一段绕开 React 的代码）：

```ts
// src/ui/live-readouts.ts
type Row = {
  input: HTMLInputElement   // 原生 range
  output: HTMLOutputElement // 读数
  min: number
  max: number
  fmt: (v: number) => string // 固定位数，例如角度：v => (v < 0 ? '-' : '+') + Math.abs(v).toFixed(1)
  dragging: boolean          // 由组件的 pointerdown / pointerup 维护
  last: string
}

export function startLiveReadouts(engine: Engine, rows: Row[], fps: HTMLOutputElement) {
  const buf = new Float32Array(rows.length)
  let raf = 0
  let prev = 0
  const tick = (t: number) => {
    raf = requestAnimationFrame(tick)
    if (t - prev < 33 || document.hidden) return // <= 30Hz，切到后台标签页时不写
    prev = t
    engine.readParams(buf) // 零分配快照，避免 30Hz 制造 GC 垃圾
    rows.forEach((r, i) => {
      const text = r.fmt(buf[i])
      if (text === r.last) return // 显示值没变就不碰 DOM
      r.last = text
      r.output.textContent = text
      if (r.dragging) return // 用户正在拖的那条不回写
      r.input.value = String(buf[i])
      r.input.style.setProperty('--fill', `${((buf[i] - r.min) / (r.max - r.min)) * 100}%`)
    })
    fps.textContent = String(Math.round(engine.stats.fps))
  }
  raf = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(raf)
}
```

React 只在挂载时把 DOM 引用交给这个循环：

```tsx
const ui = useSyncExternalStore(engine.subscribe, engine.getState) // 只放模式、表情、锁、状态、错误码这类低频数据
useEffect(() => startLiveReadouts(engine, rowsRef.current, fpsRef.current!), [engine])
```

**UI 侧对引擎接口的最小需求**（只提契约，签名由 Main 在 `TechStack.md` 冻结）：

1. `subscribe(listener)` + `getState()`：`getState()` 返回不可变对象，只在离散事件发生时换引用。
2. `readParams(out: Float32Array)`：往调用方给的缓冲区写快照，不分配新对象。
3. `stats`：PRD 已定义，不用新增。
4. `setViewportInset({ right })`：**可选**，只有 1.3④ 的面板折叠选方案 (a) 时才需要。

#### ② Primitives 与组件库

| 候选 | 最新版 | 判断 |
| --- | --- | --- |
| **Base UI** `@base-ui/react` | 1.9.0（2026-10-09） | ✅ **底座。** 覆盖本项目全部非滑块控件：ToggleGroup、Switch、Tooltip、Collapsible、Drawer（1.3 起稳定，1.9 改进了滑动手势和软键盘处理）、Toast（可带重试和关闭按钮），以及可选的 NumberField.ScrubArea（像 Figma 那样拖标签改数值，Shift 大步进，Alt 小步进）。shadcn/ui 在 2026-07 把 Base UI 设为默认原语。SinPersonalSpace 已装 1.9.0 |
| Radix UI `radix-ui` | 1.8.4（2026-12-07） | 仍在维护，但能力和 Base UI 重叠，抽屉还要依赖已停更的 Vaul。不选 |
| React Aria Components | 1.23.0（2026-12-02） | 无障碍做得最严谨，但 API 重、样式要从零铺。本项目只有 6 类控件，不划算 |
| shadcn/ui CLI | 4.24.1（2026-12-04） | 本质是把 Base UI 包一层 Tailwind 类，再拷进 `cva`、`clsx`、`tailwind-merge`。我们 6 类控件直接写薄封装，代码反而更少。默认皮肤（base-nova 等）是通用 SaaS 脸，过不了 Name-Swap。**不装 CLI**，需要时只看它的源码 |
| coss ui（原 Origin UI，已被 Cal.com 收购，改建在 Base UI 上） | registry 最近提交 2026-12-04 | 质量高，但组件都是表单、表格、日期选择这类业务件，Studio 用不上。它的 NumberField scrub 封装可以参考 |
| Kibo UI（2025-10 被 Shadcnblocks 收购） | — | 组件是 Gantt、Kanban、代码编辑器、取色器，和本项目无关 |

**滑块要单独决定：**

- **Base UI Slider**：拇指位置由 React 状态渲染，文档没有暴露可直写的 CSS 变量。要让 18 条滑块跟着引擎每秒动 30 次，就得每秒 setState 30 次，直接违反 PRD §5。
- **原生 `<input type="range">`（推荐）**：`el.value = v` 直写；键盘、焦点、`<label>` 关联、拖动时的指针捕获都由浏览器自带。外观用 `::-webkit-slider-thumb` / `::-moz-range-thumb` 定制，已填充段用 `--fill` 变量画。需要补的只有两处：原生不支持 Shift+方向键大步进，约 5 行 keydown 处理；双击轨道或读数归默认值是可选项。

**PRD 控件 → 实现映射：**

| PRD 控件 | 实现 |
| --- | --- |
| 半身 / 全身 | Base UI ToggleGroup（单选） |
| 重置镜头、重置参数 | `<button>` |
| 眼镜、鼠标跟随、自动演示、摄像头面捕 | Base UI Switch。后三个映射同一个 `inputMode`，互斥结果从 `getState()` 读，UI 不自己算 |
| 5 组表情 | ToggleGroup；`camera` 模式下 `disabled` |
| 18 条参数滑块 | 原生 range + `<output>` 读数 + 锁定标识（`<button aria-pressed>`，点击调 `unlockParam`） |
| 5 个滑块分组 | Base UI Collapsible |
| 面板收起 / 展开 | `<button>` + CSS transform（见 1.3④ 第 1 条） |
| 390px 窄屏 | Base UI Drawer |
| 面捕降级、未检测到人脸、模型加载失败 | Base UI Toast 浮层（降级和失败带「重试」）。「加载中」和「不支持 WebGL2」是舞台里的整屏状态，不用 Toast |
| 图标按钮的名称提示 | Base UI Tooltip |

#### ③ 场景化 UI SDK 与调参控件库

| 名称 | 版本 / 状态 | 是什么 | 对本项目的判断 |
| --- | --- | --- | --- |
| Vercel AI Elements | 1.9 | 基于 shadcn 的 AI 对话 UI（Message、PromptInput、Reasoning，语音组件里有 Persona 动画头像） | **纯堆砌。** PRD §1.2 明确不做 LLM 对话和语音；Persona 是给语音代理用的头像，和自研引擎冲突 |
| Vercel AI SDK `ai` | 7.1.3 | LLM 流式调用 | 同上，不需要 |
| Leva | 0.10.1（2025-10） | pmndrs 出的 React 调参面板 | 只适合开发调试，外观固定 |
| Tweakpane / lil-gui | 4.0.5（最后发布 2024-11）/ 0.21.0 | 框架无关、零依赖的调参面板 | 可以给 Main 做引擎调试，不做成品 |
| DialKit（Josh Puckett） | 2026，MIT | 设计调参工具。生产环境默认隐藏，调完把数值写回代码后整个删掉。带 Spring 控件（stiffness / damping / mass，曲线实时更新）和 2D Pad | 如果 Main 需要逐条调 Physics3 物理链的刚度和阻尼，推荐它做 **dev-only** 调参器，不进产品。它的交互细节收进板块二 |
| Theatre.js | 0.7.2（2024-05 后没有新版本） | WebGL 时间轴编辑器 | 自动演示的时间轴在引擎里编排，用不上；项目也已停滞 |
| `@number-flow/react` | 0.6.2 | 数字滚动动画 | **明确不用。** 30Hz 读数每次变化都滚一遍，既是视觉噪声也占主线程。高频读数应该瞬时切换 |

**结论：** 没有现成 SDK 能直接用在 Live2D Studio 上。最核心的两个场景控件（实时镜像滑块、锁定标识）现成库都不覆盖，自己写约 60 行。

#### ④ 动效与微交互

总原则：UI 动效只动合成器属性，不开 JS 动画循环。

| 候选 | 版本 / 状态 | 判断 |
| --- | --- | --- |
| **CSS transition + `linear()` 弹簧曲线 + Base UI 的 `data-starting-style` / `data-ending-style`** | 平台原生 | ✅ **基线。** Toast、Drawer、Tooltip、Collapsible 的进出场都用这套，不需要动画库 |
| Motion | 15.0.2（2026-12-08） | 它的混合引擎会把 transform 和 opacity 交给 WAAPI 在合成器上跑，但弹簧和布局动画仍在主线程。V1 没有 CSS 做不了的动画，**暂不装**。等 Ryugi 画板设计出共享元素或布局动画再加；Sin 的个人站用 motion 14.6，经验可以直接搬 |
| GSAP | 3.15.1（Webflow 收购后全部插件免费） | Sin 很熟（给 GSAP 提的 issue 被官方采纳过）。但它的 ticker 跑在主线程 rAF 上，而 Studio 里没有需要时间轴的 UI 动画（演示时间轴在引擎里）。**不装** |
| Vaul | 1.1.2（README 已声明停止维护，最后发布 2024-12） | ❌ 用 Base UI Drawer 替代 |
| Sonner | 2.0.8（仍在维护） | Base UI Toast 已经覆盖，少装一个依赖。**不装** |

给 Ryugi 阶段的 4 条动效纪律：

1. **面板收起时不动画画布容器的宽度。** 每帧改宽度会让引擎每帧重建 drawing buffer，帧率直接掉。两种做法留到 Ryugi Layout 阶段二选一：
   - (a) 画布常驻全视口，面板用 `translateX` 浮在右侧；请 Main 加 `setViewportInset({ right })`，让半身构图中心避开面板。
   - (b) 保持 grid 并列，折叠时布局瞬时切换，只给面板内容做淡出。
2. **高频反馈不加动画。** 读数、FPS、锁定标识出现都是瞬时的。只有选中态切换和浮层进出有过渡，时长 150–250ms。
3. **键盘触发的操作不加动画。**
4. **`prefers-reduced-motion` 下浮层只做淡入淡出。**

#### ⑤ 字体与图标

| 用途 | 推荐 | 理由 |
| --- | --- | --- |
| 实时读数、FPS、参数 ID | **Geist Mono**（`@fontsource-variable/geist-mono` 5.3.1） | 等宽字体里数字、正负号、小数点天生同宽，比依赖 `tnum` 特性更稳。配合 `min-width: Nch` 的容器和固定格式（角度 `+12.5`，`[0, 1]` 参数 `0.42`），正负号翻转时偏移 0px |
| 拉丁界面文字 | **Geist Sans**（`@fontsource-variable/geist` 5.3.1） | 带 `tnum`，和 Geist Mono 同一骨架。注意 Geist Sans 斜体的 `tnum` 有字宽不等的 open bug（vercel/geist-font#280，2026-12-06），所以数字一律不用斜体 |
| 中文界面文字 | **系统苹方** `PingFang SC` | 12–13px 小字最清晰，不用下载 |
| 角色声音（Signature） | **霞鹜文楷** `lxgw-wenkai-webfont@1.7.0` | setting.md 里写着久遠真喜欢它。只用在表情名、降级提示、加载和空态的那一句话上，字号 ≥ 14px。包已在 pnpm store 里（SinPersonalSpace 在用），CSS 按 `unicode-range` 切成 97 片，浏览器只下载用到的字 |

备选与禁用：

- 等宽字体的备选是 JetBrains Mono 或 Commit Mono，界面字体的备选是 Inter。
- setting.md 小本子里记过「旧式数字」，但它只能用在非读数的装饰文字上，读数一律用等高的表格数字。
- 霞鹜文楷屏幕阅读版 1.530（2026-10）更新，但 npm 包解压后约 56MB，本机磁盘紧张，不选。

**图标：Lucide**（`lucide-react` 1.89.0，2026-12-08）

- 统一用 16px，开 `absoluteStrokeWidth`，线宽 1.5。
- 所需图标齐全：`lock` / `lock-open`、`glasses`、`scan-face` / `camera-off`、`mouse-pointer-2`、`play`、`rotate-ccw`、`panel-right-close` / `panel-right-open`。
- Sin 的个人站也用 Lucide。
- Mingcute 圆润、偏可爱，和久遠真「不卖萌」的设定冲突；Phosphor 最后发布于 2025-05。两者都不选。
- 签名图形（月光四角星、月牙）**不用 CSS 或 SVG 硬画**。Ryugi 阶段需要时向 Sin 要图，Lucide 的 `sparkle` 只当占位。

### 1.4 组合 A 的依赖清单与磁盘

```
dependencies:    react@19.3.1  react-dom@19.3.1  @base-ui/react@1.9.0  lucide-react@1.89.0
                 @fontsource-variable/geist@5.3.1  @fontsource-variable/geist-mono@5.3.1  lxgw-wenkai-webfont@1.7.0
devDependencies: vite@8.4.2  @vitejs/plugin-react@6.3.1  typescript@7.0.2
                 tailwindcss@4.3.5  @tailwindcss/vite@4.3.5  @types/react@19.3.3  @types/react-dom
（@mediapipe/tasks-vision@1.3.0 归 Main 管）
```

- 本机剩余约 28GB。
- pnpm store 已有 `@base-ui/react@1.9.0`、`lxgw-wenkai-webfont@1.7.0`（约 30MB）、`react@19.3.0`、`vite@8.3.4`，安装时直接硬链接。
- 想再省一点盘，可以钉 `react@19.3.0`、`vite@8.3.4`，和 store 已有版本完全一致。

---

## 板块二：设计师与标杆产品参考站

以下 8 个站都在 2026-12-09 实际打开并截图核对，每条细节都是页面上看到的，不是凭印象写的。

### ① 创意工具工作台、参数面板与设计系统

1. **[Paper Shaders · mesh gradient](https://shaders.paper.design/mesh-gradient)** · `创意工具工作台 / 参数滑块`
   - 右侧浮动参数面板：顶部是 2×2 的预设按钮（Default / Ink / Purple / Beach）。下面每行是「等宽小字参数名（`distortion`）+ 细轨道 + 右侧固定宽度数字框」，小数位按参数类型固定（`speed 1.00`、`rotation 0`）。分组之间只有一根细分隔线，没有卡片套卡片。
   - 借鉴：5 组表情放在顶部预设格；参数行直接露出 `ParamAngleX` 原名（等宽小字）加中文名；读数框按参数类型固定位数。

2. **[Unicorn Studio](https://www.unicorn.studio)** · `WebGL 创意工具 / 检查器`
   - 首页编辑器截图里，画布左上角写「Hero Section」、右上角写「1440 × 900」，元信息用小号灰字贴在画布边上，不加框。右侧检查器的 Variables 行是「Beam Flow 0.45」「Glass Depth 0.72」，标签左对齐、数值右对齐。
   - 它的断点列表是 Desktop 1440px / Tablet 768px / Mobile 390px，和我们 AC 规定的两档一致。
   - 借鉴：舞台角落用一行灰字「半身 · 1.00× · 60 fps」，代替单独的 HUD 面板。

3. **[DialKit](https://www.dialkit.dev)** · `参数滑块微交互标杆`
   - 滑块的已填充段和标签合在一起：左侧亮色填充段里写标签，右侧暗段写等宽数值（`Strength 0.50`、`Weight 450`）。Off/On 二段开关用一块实心块标出当前项。
   - Pad 控件双击恢复默认值，按住 Shift 锁定一个轴。
   - 借鉴：双击滑块归默认值；视线 X/Y 在 V2 可以做成一个 2D Pad。

4. **[Linear](https://linear.app)** · `暗夜克制美学 / 控件锚定`
   - 背景是 `#08090A` 近黑，层级全靠三档文字亮度，不靠边框和卡片。
   - 工单页右上角「1 / 84 ↑ ↓」：计数在左，上下箭头钉在右边缘，计数位数变化时箭头不动。这正是 ui-rules §3.4 的正面样本。

5. **[Vercel Geist · Colors](https://vercel.com/geist/colors)** · `设计系统 / 色阶纪律`
   - 每个色阶 10 档，用途写死：1–3 是组件背景（默认 / hover / active），4–6 是边框（默认 / hover / active），7–8 是高对比背景，9–10 是文字和图标。
   - 规则写明「默认用 gray，只在需要透出背景时（阴影、浮层）用 gray-alpha」「边框只画一次，不叠 alpha 边框」。
   - 借鉴：Ryugi Tokens 阶段把夜紫底 `#110e1b` 做成同样的 10 档语义色阶；浮在 WebGL 画布上的调参台和浮层用 alpha 档。

### ② 独立设计工程师个人站

6. **[Rauno Freiberg](https://rauno.me)** 和他的文章 **[Invisible Details of Interaction Design](https://rauno.me/craft/interaction-design)** · `交互设计作品集`
   - 首页是深石板灰底 `#222526`，只有一个橄榄色大圆和一个细十字光标「+」，整页只用一个强调色。卡片横向排开，下一张「Devouring Details」从右边缘露出一截。
   - 文章里两条和我们直接相关：
     - 拖滑块时手指移出控件也不能中断拖动。原生 range 自带指针捕获。
     - 高频操作（命令菜单、右键菜单）去掉动画反而显得更快。所以我们的读数和锁定标识都瞬时变化。

7. **[Emil Kowalski](https://emilkowal.ski)** 和他的文章 **[Great Animations](https://emilkowal.ski/ui/great-animations)** · `动效纪律`
   - 底色是带一点暖调的近黑 `rgb(24, 24, 16)`，不是纯黑；列表只有「标题亮、描述灰」两级。对应到我们，底色用带夜紫倾向的 `#110e1b`。
   - 文章规则：动画通常短于 300ms；键盘触发的操作不做动画；主线程忙时用 CSS / WAAPI，而不是 rAF 驱动的动画。我们的主线程正被 WebGL 占着，最后这条最关键。

8. **[Paco Coursey](https://paco.me)** · `暗夜克制排版`
   - 无衬线正文里只有一处衬线斜体「*Crafting interfaces.*」，用来表达个人声音。下面三列「Building / Projects / Writing」用灰色小标签，外链带 ↗。
   - 借鉴：在苹方界面里，霞鹜文楷只出现在久遠真「说话」的地方（表情名、降级提示），用法和 Paco 的那一处斜体一样。

看过但没入选的站：

- Rive：首页不展示编辑器的调参界面。
- Theatre.js：2024-05 之后停更，站点还停在 v0.5 的宣传片。
- Interface Craft：和 DialKit 同一作者，是方法论课程站，内容重复。

---

## 3. 请 Sin 拍板

1. **技术栈：** A 月下工坊（推荐）/ B 零框架纯 TS / C 调参器速成。
2. **参数滑块：** 原生 range 直写（推荐，满足 PRD §5）/ Base UI Slider（需要先改 PRD，允许 30Hz 进 React 状态）。
3. **签名字体：** 霞鹜文楷只用在角色说话处（推荐）/ 不用。
4. **面板折叠方案：** (a) 浮层 + 引擎 inset（需 Main 加接口）/ (b) grid 瞬时切换。这一项也可以留到 Ryugi Layout 阶段再定。
5. **参考站：** 从 ①–⑧ 里勾选，可多选。选中的写进 `TechStack.md`，作为长期审美锚点。

---

## 来源

- 全部版本号：`https://registry.npmjs.org/<包名>`，2026-12-09 实查
- [Base UI v1.9.0 release notes](https://base-ui.com/react/overview/releases/v1-9-0) · [Base UI Slider API](https://base-ui.com/react/components/slider.md)
- [shadcn/ui · July 2026 Base UI as the Default](https://ui.shadcn.com/docs/changelog/2026-07-base-ui-default)
- [coss ui（原 Origin UI）](https://github.com/cosscom/ui) · [Kibo UI](https://github.com/haydenbleasel/kibo)
- [Vaul README（unmaintained 声明）](https://github.com/emilkowalski/vaul) · [shadcn-ui/ui#8455](https://github.com/shadcn-ui/ui/issues/8455)
- [Motion changelog](https://motion.dev/changelog) · [Motion 性能指南（WAAPI 硬件加速）](https://motion.dev/docs/performance)
- [Vite 8 + Rolldown 迁移说明](https://certificates.dev/blog/migrating-to-vite-8-rolldown)
- [Vercel AI Elements](https://github.com/vercel/ai-elements) · [AI Elements 1.9](https://vercel.com/changelog/ai-elements-1-9)
- [DialKit](https://github.com/joshpuckett/dialkit)
- [Geist Font](https://vercel.com/font) · [vercel/geist-font#280](https://github.com/vercel/geist-font/issues/280)
- [霞鹜文楷 web 字体分片方案](https://github.com/CMBill/lxgw-wenkai-web)
- [Rauno · Invisible Details of Interaction Design](https://rauno.me/craft/interaction-design) · [Emil · Great Animations](https://emilkowal.ski/ui/great-animations)
