import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { engine, useEngineState } from './engine.ts';
import { applyInitialInset, applyViewportInset, InspectorPanel } from './InspectorPanel.tsx';
import {
	nextStageBackground,
	parseLiveModeParams,
	resolveShortcutAction,
	type StageBackground,
} from './live-mode.ts';
import { startLiveReadouts } from './live-readouts.ts';
import { StageBadge } from './StageBadge.tsx';
import { StageOverlays } from './StageOverlays.tsx';
import { StageViewport } from './StageViewport.tsx';

export function App() {
	const [initialConfig] = useState(() => parseLiveModeParams(window.location.search));
	const [obsMode, setObsMode] = useState(initialConfig.obsMode);
	const [stageBg, setStageBg] = useState<StageBackground>(initialConfig.bg);
	const state = useEngineState();
	const autoCameraStartedRef = useRef(false);

	// 布局副作用阶段启动：子组件已注册滑块行，首帧绘制前就写好读数
	useLayoutEffect(() => startLiveReadouts(engine), []);

	// 同步舞台背景与纯净直播模式属性，首帧绘制前即到位
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.dataset.stageBg = stageBg;
		root.toggleAttribute('data-obs-mode', obsMode);
	}, [stageBg, obsMode]);

	// 进入纯净模式后立刻归零边距让角色精确居中；退出时由 InspectorPanel 恢复对应面板/抽屉边距
	useLayoutEffect(() => {
		if (!obsMode) return;
		document.documentElement.removeAttribute('data-drawer-over-stage');
		applyViewportInset({ right: 0, bottom: 0 });
	}, [obsMode]);

	// ?camera=1 / ?input=camera 在模型就绪后自动触发面捕，失败走既有安全降级
	useEffect(() => {
		if (!initialConfig.autoCamera || autoCameraStartedRef.current) return;
		if (state.load.status !== 'ready') return;
		autoCameraStartedRef.current = true;
		void engine.toggleCameraTracking(true);
	}, [initialConfig.autoCamera, state.load.status]);

	// 全局快捷键：1-5 表情、G 眼镜、B 背景、V 镜头、L 直播模式、Esc 退出直播模式
	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			const target = event.target instanceof HTMLElement ? event.target : null;
			const action = resolveShortcutAction(event, target, obsMode);
			if (!action) return;

			switch (action.type) {
				case 'expression': {
					if (engine.getState().inputMode === 'camera') return;
					event.preventDefault();
					engine.setExpression(action.expression);
					break;
				}
				case 'toggle-glasses': {
					event.preventDefault();
					engine.setGlasses(!engine.getState().glassesVisible);
					break;
				}
				case 'cycle-bg': {
					event.preventDefault();
					setStageBg((prev) => nextStageBackground(prev));
					break;
				}
				case 'toggle-view': {
					event.preventDefault();
					const nextView = engine.getState().cameraPreset === 'bust' ? 'full' : 'bust';
					engine.setCameraPreset(nextView);
					break;
				}
				case 'toggle-obs': {
					event.preventDefault();
					setObsMode((prev) => !prev);
					break;
				}
				case 'exit-obs': {
					event.preventDefault();
					setObsMode(false);
					break;
				}
			}
		};

		window.addEventListener('keydown', handleKeyDown);
		return () => window.removeEventListener('keydown', handleKeyDown);
	}, [obsMode]);

	const handleBeforeAttach = () => {
		applyInitialInset(initialConfig.obsMode);
		if (initialConfig.view) engine.setCameraPreset(initialConfig.view);
		if (initialConfig.glasses !== null) engine.setGlasses(initialConfig.glasses);
		if (initialConfig.expr) engine.setExpression(initialConfig.expr);
		if (initialConfig.inputMode) engine.setInputMode(initialConfig.inputMode);
	};

	return (
		<>
			<StageViewport onBeforeAttach={handleBeforeAttach} />
			{!obsMode && <StageBadge />}
			<StageOverlays obsMode={obsMode} />
			{!obsMode && (
				<InspectorPanel
					stageBg={stageBg}
					onStageBgChange={setStageBg}
					onEnterObs={() => setObsMode(true)}
				/>
			)}
		</>
	);
}
