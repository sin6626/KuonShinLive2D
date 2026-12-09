import { useLayoutEffect } from 'react';
import { engine } from './engine.ts';
import { applyInitialInset, InspectorPanel } from './InspectorPanel.tsx';
import { startLiveReadouts } from './live-readouts.ts';
import { StageBadge } from './StageBadge.tsx';
import { StageOverlays } from './StageOverlays.tsx';
import { StageViewport } from './StageViewport.tsx';

export function App() {
	// 布局副作用阶段启动：子组件已注册滑块行，首帧绘制前就写好读数
	useLayoutEffect(() => startLiveReadouts(engine), []);

	return (
		<>
			<StageViewport onBeforeAttach={applyInitialInset} />
			<StageBadge />
			<StageOverlays />
			<InspectorPanel />
		</>
	);
}
