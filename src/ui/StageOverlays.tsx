import { Toast } from '@base-ui/react/toast';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CameraTrackingErrorCode, EngineLoadState, EngineUiState } from '../engine/index.ts';
import { cameraErrorCopy, INPUT_MODE_LABEL } from './camera-error-copy.ts';
import { engine, useEngineState } from './engine.ts';

const DEGRADED_TOAST_ID = 'camera-degraded';

type StatusKind = 'camera-starting' | 'no-face';

const STATUS_TEXT: Readonly<Record<StatusKind, string>> = {
	'camera-starting': '正在打开摄像头…',
	'no-face': '未检测到人脸',
};

/** 舞台底部的状态条；「连续 1 秒无人脸」由引擎判断，这里只读 faceDetected */
function statusKind(state: EngineUiState): StatusKind | null {
	const tracking = state.cameraTracking;
	if (tracking.phase === 'initializing') return 'camera-starting';
	if (tracking.phase === 'active' && !tracking.faceDetected) return 'no-face';
	return null;
}

/** 舞台上的状态说明卡与浮层提示，全部在可见区里摆、不占文档流（DESIGN.md §5.6、§6） */
export function StageOverlays({ obsMode = false }: { obsMode?: boolean }) {
	return (
		<Toast.Provider limit={1}>
			<Overlays obsMode={obsMode} />
		</Toast.Provider>
	);
}

function Overlays({ obsMode }: { obsMode: boolean }) {
	const state = useEngineState();
	return (
		<div className="stage-visible">
			<LoadCard load={state.load} obsMode={obsMode} />
			{!obsMode && <StatusPill kind={statusKind(state)} />}
			<DegradedToast state={state} />
		</div>
	);
}

function LoadCard({ load, obsMode }: { load: EngineLoadState; obsMode: boolean }) {
	switch (load.status) {
		case 'ready':
			return null;
		case 'loading':
			if (obsMode) return null;
			return (
				<div className="stage-loading" role="status">
					<span className="loading-line" />
					正在加载模型
				</div>
			);
		case 'error':
			return (
				<div className="stage-card" role="alert">
					<h2>模型没加载出来</h2>
					<p>引擎报了下面这个错，修好文件后点重试。</p>
					<code>{load.message}</code>
					{load.retryable && (
						<div className="card-actions">
							<button type="button" className="btn btn-primary" onClick={() => void engine.retryLoad()}>
								重试
							</button>
						</div>
					)}
				</div>
			);
		case 'unsupported_webgl2':
			return (
				<div className="stage-card" role="alert">
					<h2>这个浏览器打不开 WebGL2</h2>
					<p>久遠真要用 WebGL2 渲染。换新版 Chrome、Edge 或 Safari 再打开。</p>
				</div>
			);
	}
}

/** 常驻挂载，隐藏时保留上一条文字做淡出 */
function StatusPill({ kind }: { kind: StatusKind | null }) {
	const [lastKind, setLastKind] = useState(kind);
	if (kind !== null && kind !== lastKind) setLastKind(kind);
	const shown = kind ?? lastKind;
	const hidden = kind === null;

	return (
		<div className="stage-float" data-hidden={hidden ? '' : undefined} aria-hidden={hidden} role="status">
			{shown && (
				<div className="pill">
					{shown === 'no-face' && <i className="dot dot-warning" />}
					{STATUS_TEXT[shown]}
				</div>
			)}
		</div>
	);
}

interface DegradedNotice {
	readonly code: CameraTrackingErrorCode;
	/** 进入降级那一刻已回退的输入模式中文名，之后切模式也不跟着变 */
	readonly previousMode: string;
}

function DegradedToast({ state }: { state: EngineUiState }) {
	const toasts = Toast.useToastManager<{ canRetry: boolean }>();
	const toastsRef = useRef(toasts);
	toastsRef.current = toasts;

	const tracking = state.cameraTracking;
	const [notice, setNotice] = useState<DegradedNotice | null>(null);
	if (tracking.phase === 'degraded' && notice === null) {
		setNotice({ code: tracking.errorCode, previousMode: INPUT_MODE_LABEL[state.inputMode] });
	} else if (tracking.phase !== 'degraded' && notice !== null) {
		setNotice(null);
	}

	useEffect(() => {
		const manager = toastsRef.current;
		if (!notice) {
			manager.close(DEGRADED_TOAST_ID);
			return;
		}
		const copy = cameraErrorCopy(notice.code, notice.previousMode);
		manager.add({
			id: DEGRADED_TOAST_ID,
			timeout: 0,
			priority: 'high',
			title: copy.title,
			description: copy.body,
			data: { canRetry: copy.canRetry },
			// 关闭按钮、关闭图标与下滑关闭都走这里；重试时引擎已离开降级态，这一调用是空操作
			onClose: () => engine.dismissCameraTrackingError(),
		});
	}, [notice]);

	return (
		<Toast.Viewport className="stage-float stage-toast-viewport">
			{toasts.toasts.map((toast) => (
				<Toast.Root key={toast.id} toast={toast} swipeDirection="down" className="stage-toast">
					<div className="toast-title">
						<Toast.Title />
						<Toast.Close className="icon-btn" aria-label="关闭提示">
							<X size={14} aria-hidden />
						</Toast.Close>
					</div>
					<Toast.Description className="toast-body" />
					<div className="toast-actions">
						<Toast.Close className="btn btn-secondary">关闭</Toast.Close>
						{toast.data?.canRetry && (
							<button
								type="button"
								className="btn btn-primary"
								onClick={() => void engine.toggleCameraTracking(true)}
							>
								重试
							</button>
						)}
					</div>
				</Toast.Root>
			))}
		</Toast.Viewport>
	);
}
