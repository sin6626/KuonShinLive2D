import type { EngineUiState } from '../engine/index.ts';
import { CAMERA_PRESET_LABEL, INPUT_MODE_LABEL } from './camera-error-copy.ts';
import { useEngineState } from './engine.ts';
import { setBadgeTarget } from './live-readouts.ts';

// 倍率与帧率由 live-readouts 直写；ref 回调保持模块级稳定引用，React 不会反复解绑
const bindZoom = (el: HTMLSpanElement | null) => setBadgeTarget('zoom', el);
const bindFps = (el: HTMLSpanElement | null) => setBadgeTarget('fps', el);

function modeSegment(state: EngineUiState): { label: string; live: boolean } {
	switch (state.cameraTracking.phase) {
		case 'initializing':
			return { label: '面捕启动中', live: false };
		case 'active':
			return { label: '面捕中', live: true };
		default:
			return { label: INPUT_MODE_LABEL[state.inputMode], live: false };
	}
}

/** 舞台左上角：镜头 · 倍率 · 帧率 fps · 输入模式（DESIGN.md §5.7） */
export function StageBadge() {
	const state = useEngineState();
	if (state.load.status === 'unsupported_webgl2') return null;

	const ready = state.load.status === 'ready';
	const mode = modeSegment(state);
	return (
		<div className="stage-badge">
			{CAMERA_PRESET_LABEL[state.cameraPreset]} · <span ref={bindZoom} className="badge-zoom" />
			{ready && (
				<>
					{' · '}
					<span ref={bindFps} className="badge-fps" /> fps ·{' '}
					{mode.live ? (
						<span className="badge-mode-live">
							<i className="dot" />
							{mode.label}
						</span>
					) : (
						mode.label
					)}
				</>
			)}
		</div>
	);
}
