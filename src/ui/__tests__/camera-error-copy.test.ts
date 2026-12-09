import { describe, expect, it } from 'vitest';
import type { CameraTrackingErrorCode } from '../../engine/index.ts';
import { cameraErrorCopy, INPUT_MODE_LABEL } from '../camera-error-copy.ts';

// 期望值逐字照抄 DESIGN.md §5.6 文案表，{之前的模式} 只可能是这三种
const MODES = [INPUT_MODE_LABEL.pointer, INPUT_MODE_LABEL.showcase, INPUT_MODE_LABEL.manual];

const EXPECTED: Record<CameraTrackingErrorCode, (m: string) => string> = {
	NO_CAMERA: (m) => `没找到摄像头，已切回${m}。`,
	PERMISSION_DENIED: (m) => `摄像头权限被拒绝了，已切回${m}。在地址栏允许摄像头后可以重试。`,
	DEVICE_BUSY: (m) => `摄像头被别的应用占着，已切回${m}。关掉那个应用再重试。`,
	INSECURE_CONTEXT: () => '这个页面不是 https 或 localhost，浏览器不让开摄像头。',
	MODEL_LOAD_FAILED: (m) => `面捕模型 15 秒内没加载完，已切回${m}。`,
};

const CODES = Object.keys(EXPECTED) as CameraTrackingErrorCode[];

describe('cameraErrorCopy', () => {
	it('三种模式名就是鼠标跟随、自动演示、手动', () => {
		expect(MODES).toEqual(['鼠标跟随', '自动演示', '手动']);
	});

	for (const code of CODES) {
		for (const mode of MODES) {
			it(`${code} × ${mode}`, () => {
				const copy = cameraErrorCopy(code, mode);
				expect(copy.title).toBe('面捕没有打开');
				expect(copy.body).toBe(EXPECTED[code](mode));
				expect(copy.canRetry).toBe(code !== 'INSECURE_CONTEXT');
			});
		}
	}

	it('5 个错误码 × 3 种模式共 15 组，只有 INSECURE_CONTEXT 没有重试', () => {
		const combos = CODES.flatMap((code) => MODES.map((mode) => ({ code, copy: cameraErrorCopy(code, mode) })));
		expect(combos).toHaveLength(15);
		expect(new Set(combos.filter((c) => !c.copy.canRetry).map((c) => c.code))).toEqual(
			new Set(['INSECURE_CONTEXT']),
		);
	});
});
