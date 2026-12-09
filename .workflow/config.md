# Workflow Config

- **Project**: KuonShinLive2D
- **Default Track**: Track 1（0→1 完整轨）
- **Branch Strategy**: main（空仓新项目直接在 main 推进，省磁盘不开多余 worktree）
- **Production Red Line**: 独立本地 Demo 项目，不部署至 Yozora；未经 Sin 同意不公开推送或发布

## Models（已与 Sin 确认）
- **Main Agent**: `antigravity/gemini-4-neon-xhigh`
- **UI Agent** (`--keep-open`): `claude/claude-opus-5-5` (`--effort xhigh`)
- **Asset Decomposition (Imagegen)**: `codex`（内置 `imagegen`）
- **Reviewer Agent**: `antigravity/gemini-4-carbon-high`
- **Sweep Agent** (fresh each run): `antigravity/gemini-4-neon-xhigh`
- **Advisor Agent** (fresh each run): `claude/claude-fable-5-2` (`--effort high`)
- **Benchmark Agent** (optional, fresh each run): `antigravity/gemini-4-neon-xhigh`

## 角色底图真相源
- 定稿设定与参考图：`/Users/sin/Documents/Project/SinProject/KuonShin/setting.md` 与 `art/refs/`（4 张）+ `art/illustrations/20261209-rooftop-moonlight.jpg`
- Live2D 专用正面对称 A-pose 全身母版：`assets/master/shin-live2d-master.png`（待 Sin 验收定稿后作为全套拆件唯一母版）

## UI 禁碰核心功能清单（Protected Core Flows）
- [ ] WebGL2 2.5D 渲染管线、网格形变数学与遮罩裁剪核心逻辑
- [ ] Physics3 弹簧阻尼物理求解器与参数绑定映射
- [ ] MediaPipe Face Landmarker（ARKit 52）摄像头面捕开关与降级机制（无摄像头 Mac Mini 优雅降级不报错）
- [ ] 角色部件 Manifest 加载与图层 Z-order 契约
