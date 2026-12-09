# KuonShinLive2D — Agent 协作规范

本项目为久遠真（Kuon Shin）专属零 SDK WebGL2 2.5D Live2D 模型与实时预览调参台独立 Demo，严格遵循全局工作流 Skill `sin-workflow`（及 `sweep` / `benchmark`）。

## 硬约束
- **包管理**：一律使用 `pnpm`，严禁使用 `npm` / `npx`。
- **提交规范**：中文 Conventional Commits，个人项目**严禁**添加 `Co-Authored-By`。
- **删除限制**：严禁 `rm -rf` 或批量递归删除，只能单文件 `rm -- "<path>"`。
- **角色分工**：
  - `Main Agent` 负责 WebGL2 2.5D 网格形变引擎、眼白遮罩、Physics3 弹簧物理、MediaPipe ARKit 52 面捕开关与核心逻辑；
  - `UI Agent`（`--keep-open`）负责技术栈视觉层调研、设计师参考站、Ryugi 设计系统与预览调参台界面交互（严守 `~/.agents/skills/sin-workflow/references/ui-rules.md`）；
  - `Codex (imagegen)` 负责久遠真 A-pose 全身母版与分批透明部件拆件，所有图片均须经人工/主控严审对齐与画质。
- **浏览与内存纪律**：浏览器验证一律使用 `ego-browser`（用完 `task.finish({ keep: [] })`），本地开发服务用完即停，不常驻占用 16GB 内存。
