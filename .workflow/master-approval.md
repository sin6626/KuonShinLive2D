# 母版与需求冻结验收记录（AC-01 证据）

- **日期**：2026-12-09
- **审批人**：Sin（于 Orca Home Chat 明确确认）
- **全身布局母版**：`assets/master/shin-live2d-master.png`（`1088×1632`）— **定稿通过**
- **高精头胸特写母版**：`assets/master/shin-live2d-master-head.png`（`1254×1254`，发顶至下巴 `698px`）— **定稿通过**
- **需求真相源**：`PRD.md`（经 Advisor 硬节点 `(0)` 审定并落地全部 4 P0 + 11 P1 + 3 P2）— **正式冻结**
- **设定对齐与签字放行**：
  1. 发夹统一表述为「暖月光金色」（与 `art/refs/` 一致），位于角色自身左侧（画面右侧）；
  2. V1 Live2D A-pose 母版暂去掉手持小本子（参照 `setting.md` 三视图双手垂下姿态，已获 Sin 签字放行）；
  3. 5 组表情中第 2 组按 `setting.md` 关键词调整为 `curious`（好奇：歪头、单眉微挑、呆毛立起），`focused` 去掉四角星放大。
- **阶段 2 技术栈与参考站定案**：
  - 技术栈：组合 A「月下工坊」（Vite 8.4 + React 19.3 + TS 7.0 + Tailwind 4.3 + Base UI 1.9 + 18 条原生 range 30Hz 零分配直写 DOM + 原生 CSS transition + Geist Mono/Sans + 苹方 + 霞鹜文楷点缀 + Lucide）；面板折叠方案留待 Ryugi Layout 画板看图决策。
  - 选定 3 个长期标杆参考站：
    - [Vercel Geist · Colors](https://vercel.com/geist/colors)
    - [Unicorn Studio](https://www.unicorn.studio)
    - [Rauno Freiberg](https://rauno.me)（& [Invisible Details of Interaction Design](https://rauno.me/craft/interaction-design)）
