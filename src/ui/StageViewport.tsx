import { useLayoutEffect, useRef } from 'react';
import { engine } from './engine.ts';

interface StageViewportProps {
	/** 在 attach 之前同步设好视口边距，首帧构图直接到位、不横向滑动 */
	onBeforeAttach: () => void;
}

/** 常驻全视口舞台：月光底在容器上，画布透明；只挂载一次，页面生命周期内不 destroy */
export function StageViewport({ onBeforeAttach }: StageViewportProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);

	useLayoutEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		onBeforeAttach();
		engine.attach(canvas);
		// 只在首次挂载时 attach 一次，onBeforeAttach 换引用也不重来
	}, []);

	return (
		<div className="stage">
			<canvas ref={canvasRef} aria-label="久遠真" />
		</div>
	);
}
