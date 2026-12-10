# KuonShinLive2D — Agent 协作规范

本项目为久遠真（Kuon Shin）专属零 SDK WebGL2 2.5D Live2D 模型与实时预览调参台独立 Demo，严格遵循全局工作流 Skill `sin-workflow`（及 `sweep` / `benchmark`）。

## 硬约束
- **包管理**：一律使用 `pnpm`，严禁使用 `npm` / `npx`。
- **提交规范**：中文 Conventional Commits，个人项目**严禁**添加 `Co-Authored-By`。
- **删除限制**：严禁 `rm -rf` 或批量递归删除，只能单文件 `rm -- "<path>"`。
- **角色分工**：
  - `Main Agent` 负责 WebGL2 2.5D 网格形变引擎、眼白遮罩、Physics3 弹簧物理、MediaPipe ARKit 52 面捕开关、资产与端到端确定性验证脚本；
  - `UI Agent`（`--keep-open`）负责技术栈视觉层调研、设计师参考站、Ryugi 设计系统与预览调参台界面交互（严守 `~/.agents/skills/sin-workflow/references/ui-rules.md`）；
  - `Codex (imagegen)` 负责久遠真 A-pose 全身母版与分批透明部件拆件，所有图片均须经人工/主控严审对齐与画质。
- **浏览与内存纪律**：浏览器验证一律使用 `ego-browser`（默认 `Sin (Chrome)` / `Profile 6`，用完 `task.finish({ keep: [] })`），本地开发/预览服务用完即停，严禁操作用户日常 Google Chrome。

## 开发、测试、构建与验证命令

### 开发与构建
- 启动本地开发服务器：`pnpm dev`
- 类型检查（TypeScript 7）：`pnpm typecheck`
- 全量单元测试（Vitest `node` 环境，引擎 + UI）：`pnpm test`
- 生产构建（输出至 `dist/`，含 `assets/parts-v2/` 42 件原生 2K 透明裸件、`assets/rig/shin.rig.json`、`mediapipe/wasm/` 与 `mediapipe/models/face_landmarker.task`，自动屏蔽 MediaPipe 遥测，零旧 `assets/parts/` 产物）：`pnpm build`
- 预览生产产物：`pnpm preview --host 127.0.0.1 --port 4173 --strictPort`

### 资产与端到端确定性验收
- v2 离线裸件与显存门禁验收（42 件 `assets/parts-v2/` 原生 2K 透明裸件、11 条物理链、WebGL2 Mipmapped 显存 `<= 24 MB`、`dist/` 零旧 `assets/parts/` 与临时目录泄漏；原 v1 `scripts/verify-parts.py` 仅作历史遗留参考）：`python3 scripts/verify-parts-v2.py`
- 生产产物端到端自动化验收（现覆盖 23 项检查：AC-01..AC-20 + 专项门禁，含两段 30s 帧率、`<= 24 MB` 显存、48 组合眼白遮罩、11 条物理链滞后收敛、三路径面捕降级、AC-18b 动画虚拟流零外网、1440×900 与 390×844 `0px` 坐标稳态与 AC-20 异常恢复）：`node scripts/verify-runtime.mjs`
  - 报告与关键帧截图落盘至 `.workflow/sweep/runtime-verify/`（`report.json` 与 `verify-contact-sheet.png`）。
- 交互式验证技能与功能地图：[.claude/skills/verify/SKILL.md](.claude/skills/verify/SKILL.md) 及 `.claude/skills/verify/features/`。
