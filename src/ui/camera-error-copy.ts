import type { CameraPreset, CameraTrackingErrorCode, InputMode } from '../engine/index.ts';

/** 舞台角标与降级文案共用的输入模式中文名（DESIGN.md §5.7） */
export const INPUT_MODE_LABEL: Readonly<Record<InputMode, string>> = {
	pointer: '鼠标跟随',
	showcase: '自动演示',
	manual: '手动',
	camera: '面捕中',
};

export const CAMERA_PRESET_LABEL: Readonly<Record<CameraPreset, string>> = {
	bust: '半身',
	full: '全身',
};

export const CAMERA_ERROR_TITLE = '面捕没有打开';

export interface CameraErrorCopy {
	readonly title: string;
	readonly body: string;
	/** INSECURE_CONTEXT 重试也没用，只给「关闭」 */
	readonly canRetry: boolean;
}

const COPY: Readonly<
	Record<CameraTrackingErrorCode, { body: (previousMode: string) => string; canRetry: boolean }>
> = {
	NO_CAMERA: { body: (m) => `没找到摄像头，已切回${m}。`, canRetry: true },
	PERMISSION_DENIED: {
		body: (m) => `摄像头权限被拒绝了，已切回${m}。在地址栏允许摄像头后可以重试。`,
		canRetry: true,
	},
	DEVICE_BUSY: {
		body: (m) => `摄像头被别的应用占着，已切回${m}。关掉那个应用再重试。`,
		canRetry: true,
	},
	INSECURE_CONTEXT: {
		body: () => '这个页面不是 https 或 localhost，浏览器不让开摄像头。',
		canRetry: false,
	},
	MODEL_LOAD_FAILED: { body: (m) => `面捕模型 15 秒内没加载完，已切回${m}。`, canRetry: true },
};

/** previousMode 是进入降级那一刻已回退的输入模式中文名（DESIGN.md §5.6 文案表） */
export function cameraErrorCopy(
	code: CameraTrackingErrorCode,
	previousMode: string,
): CameraErrorCopy {
	const entry = COPY[code];
	return { title: CAMERA_ERROR_TITLE, body: entry.body(previousMode), canRetry: entry.canRetry };
}
