# 久遠真 Live2D 调参台 · 设计定稿

`src/ui/` 按夜路仪表方向、石墨色阶、浮层面板 + `setViewportInset` 的版式和 7 个组件规则实现桌面 1440 × 900 与窄屏 390 × 844 的调参台及 PRD §4.4-6 的全部状态，让久遠真站在夜色舞台上、调参台安静地在旁边。

- Design: `.artideck/artifacts/document/kuonshinlive2d-design/doc.xml`
- Read: `node ~/.agents/plugins/ryugi-ui/skills/artifacts/app/ryugi.cjs get --artifact document/kuonshinlive2d-design --detail --project-dir <repo-root>`（ryugi:artifacts 启动器）
- Boards: `artboard/kuonshinlive2d-design-system`（`.artideck/artifacts/artboard/kuonshinlive2d-design-system/`，6 页：方向、Tokens、版式、组件规则、整页 · 桌面、整页 · 窄屏）
- Rules for implementation: `DESIGN.md`（仓库根目录）
- Approved: 2026-12-09（Sin，含 5 项 Builder Check 裁决）

> 画板目录被 `.artideck/.gitignore` 忽略、不入库；画板上定下的每一项都已写进定稿文档正文和 `DESIGN.md`。
