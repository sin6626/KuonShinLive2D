import { Drawer } from '@base-ui/react/drawer';
import { Tooltip } from '@base-ui/react/tooltip';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { EngineUiState } from '../engine/index.ts';
import { engine, useEngineState } from './engine.ts';
import type { StageBackground } from './live-mode.ts';
import { LiveControls } from './LiveControls.tsx';
import { ParamSliders } from './ParamSliders.tsx';
import { QuickControls, Tip } from './QuickControls.tsx';

const narrowQuery = matchMedia('(max-width: 767px)');
const subscribeNarrow = (listener: () => void) => {
	narrowQuery.addEventListener('change', listener);
	return () => narrowQuery.removeEventListener('change', listener);
};
const isNarrow = () => narrowQuery.matches;

/** 唯一布局接缝：同时更新可见区 CSS 变量与引擎构图（DESIGN.md §4） */
export function applyViewportInset(inset: { right: number; bottom: number }): void {
	const root = document.documentElement.style;
	root.setProperty('--stage-inset-right', `${inset.right}px`);
	root.setProperty('--stage-inset-bottom', `${inset.bottom}px`);
	engine.setViewportInset(inset);
}

function readPx(name: string): number {
	return parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
}

/** attach 之前按调参台初始版式设好构图：直播模式零边距居中，桌面展开，窄屏抽屉在最低档 */
export function applyInitialInset(obsMode = false): void {
	if (obsMode) {
		applyViewportInset({ right: 0, bottom: 0 });
		return;
	}
	applyViewportInset(
		isNarrow() ? { right: 0, bottom: readPx('--drawer-peek') } : { right: readPx('--size-panel'), bottom: 0 },
	);
}

export interface InspectorPanelProps {
	readonly stageBg: StageBackground;
	readonly onStageBgChange: (bg: StageBackground) => void;
	readonly onEnterObs: () => void;
}

/** 调参台：桌面右侧浮层，窄屏底部三档抽屉，内容是同一份 */
export function InspectorPanel({ stageBg, onStageBgChange, onEnterObs }: InspectorPanelProps) {
	const state = useEngineState();
	const narrow = useSyncExternalStore(subscribeNarrow, isNarrow);
	const bodyProps = { state, stageBg, onStageBgChange, onEnterObs };
	return (
		<Tooltip.Provider>{narrow ? <NarrowDrawer {...bodyProps} /> : <DesktopPanel {...bodyProps} />}</Tooltip.Provider>
	);
}

interface PanelBodyProps extends InspectorPanelProps {
	readonly state: EngineUiState;
}

/** 模型没就绪时整体 40% 不透明、不可操作，读数保持最后的值 */
function PanelBody({ state, stageBg, onStageBgChange, onEnterObs }: PanelBodyProps) {
	const ready = state.load.status === 'ready';
	return (
		<div className="panel-body" inert={!ready} data-disabled={ready ? undefined : ''}>
			<QuickControls state={state} />
			<LiveControls
				state={state}
				stageBg={stageBg}
				onStageBgChange={onStageBgChange}
				onEnterObs={onEnterObs}
			/>
			<ParamSliders state={state} />
		</div>
	);
}

function DesktopPanel(props: PanelBodyProps) {
	const [collapsed, setCollapsed] = useState(false);
	const label = collapsed ? '展开调参台' : '收起调参台';

	useLayoutEffect(() => {
		applyViewportInset({ right: collapsed ? 0 : readPx('--size-panel'), bottom: 0 });
	}, [collapsed]);

	return (
		<>
			<aside className="panel" aria-label="调参台" data-collapsed={collapsed ? '' : undefined} inert={collapsed}>
				<header className="panel-head">
					<b>久遠真</b>
					<span>Live2D</span>
				</header>
				<PanelBody {...props} />
			</aside>
			{/* 收起按钮不在面板里：展开与收起同一坐标 */}
			<Tip label={label}>
				<button
					type="button"
					className="icon-btn fold-btn"
					aria-label={label}
					aria-expanded={!collapsed}
					onClick={() => setCollapsed((c) => !c)}
				>
					{collapsed ? <PanelRightOpen size={16} aria-hidden /> : <PanelRightClose size={16} aria-hidden />}
				</button>
			</Tip>
		</>
	);
}

function NarrowDrawer(props: PanelBodyProps) {
	const [snapPoints] = useState(() => [readPx('--drawer-peek'), 0.5, 0.9]);
	const [snap, setSnap] = useState(snapPoints[0]!);

	// 只在吸附落定后调用一次（拖动中不调用）；抽屉过半屏后构图不再缩小
	useLayoutEffect(() => {
		const root = document.documentElement;
		const apply = () => {
			// Base UI 吸附点 ≤ 1 是视口高的比例，> 1 是像素
			const height = snap <= 1 ? snap * innerHeight : snap;
			const bottom = Math.min(height, innerHeight * 0.5);
			applyViewportInset({ right: 0, bottom });
			// 抽屉盖过舞台可见区（90% 档）时，舞台提示改贴视口底部、浮在抽屉之上
			root.toggleAttribute('data-drawer-over-stage', height > bottom);
		};
		apply();
		addEventListener('resize', apply);
		return () => {
			removeEventListener('resize', apply);
			root.removeAttribute('data-drawer-over-stage');
		};
	}, [snap]);

	return (
		<Drawer.Root
			open
			modal={false}
			disablePointerDismissal
			snapPoints={snapPoints}
			snapPoint={snap}
			onSnapPointChange={(next, details) => {
				if (typeof next === 'number') return setSnap(next);
				// 抽屉常开：拖过最低档时 Base UI 先把吸附点置空再关闭，这里拦下并落回最低档
				details.cancel();
				setSnap(snapPoints[0]!);
			}}
		>
			<Drawer.Portal>
				<Drawer.Viewport className="drawer-viewport">
					<Drawer.Popup className="drawer" aria-label="调参台" initialFocus={false}>
						<button
							type="button"
							className="drawer-handle"
							aria-label="切换抽屉高度"
							onClick={() => setSnap(snapPoints[(snapPoints.indexOf(snap) + 1) % snapPoints.length]!)}
						>
							<i />
						</button>
						<Drawer.Content className="drawer-scroll">
							<PanelBody {...props} />
						</Drawer.Content>
					</Drawer.Popup>
				</Drawer.Viewport>
			</Drawer.Portal>
		</Drawer.Root>
	);
}
