import { useEffect } from 'react';
import { engine } from './engine.ts';
import { startLiveReadouts } from './live-readouts.ts';
import { StageBadge } from './StageBadge.tsx';
import { StageOverlays } from './StageOverlays.tsx';
import { StageViewport } from './StageViewport.tsx';

const NARROW_QUERY = '(max-width: 767px)';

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

// T05 占位版式：桌面右侧面板宽 --size-panel，窄屏底部抽屉收起档 --drawer-peek；T06 换成真实面板后改由面板调用
function applyPlaceholderInset(): void {
	applyViewportInset(
		matchMedia(NARROW_QUERY).matches
			? { right: 0, bottom: readPx('--drawer-peek') }
			: { right: readPx('--size-panel'), bottom: 0 },
	);
}

export function App() {
	useEffect(() => startLiveReadouts(engine), []);

	useEffect(() => {
		const query = matchMedia(NARROW_QUERY);
		query.addEventListener('change', applyPlaceholderInset);
		return () => query.removeEventListener('change', applyPlaceholderInset);
	}, []);

	return (
		<>
			<StageViewport onBeforeAttach={applyPlaceholderInset} />
			<StageBadge />
			<StageOverlays />
			<aside className="inspector-slot" aria-hidden="true" />
		</>
	);
}
