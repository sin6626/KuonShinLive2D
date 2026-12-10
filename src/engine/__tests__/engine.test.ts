import { describe, expect, it, vi } from 'vitest';
import {
	createLive2DEngine,
	LIVE_PARAM_ORDER,
	normalizePointerToStage,
	PARAM_METADATA,
	type EngineUiState,
} from '../index.ts';

function createNullWebglCanvas(): HTMLCanvasElement {
	return {
		style: { touchAction: '' },
		getContext: () => null,
		addEventListener: () => {},
		removeEventListener: () => {},
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
		width: 1280,
		height: 720,
		clientWidth: 1280,
		clientHeight: 720,
	} as unknown as HTMLCanvasElement;
}

describe('Live2DEngine public entry (src/engine/index.ts)', () => {
	it('exports frozen LIVE_PARAM_ORDER (17) and PARAM_METADATA', () => {
		expect(LIVE_PARAM_ORDER).toHaveLength(17);
		for (const id of LIVE_PARAM_ORDER) {
			expect(PARAM_METADATA[id].id).toBe(id);
		}
	});

	it('maintains stable getState() references and notifies only on discrete state changes', () => {
		const engine = createLive2DEngine({ seed: 'unit-test' });
		const listener = vi.fn();
		const unsubscribe = engine.subscribe(listener);

		const s0 = engine.getState();
		expect(engine.getState()).toBe(s0);
		expect(s0.load.status).toBe('loading');
		expect(s0.inputMode).toBe('pointer');
		expect(s0.expression).toBe('calm_truth');
		expect(s0.glassesVisible).toBe(false);
		expect(s0.cameraPreset).toBe('bust');
		expect(s0.physicsScale).toBe(1.0);
		expect(s0.lockedParams.size).toBe(0);
		expect(s0.cameraTracking).toEqual({ phase: 'off' });
		expect(s0.debugIrisMask).toBe(false);

		engine.setPhysicsScale(1.0);
		engine.setGlasses(false);
		engine.setDebugIrisMask(false);
		engine.setExpression('calm_truth');
		expect(listener).toHaveBeenCalledTimes(0);
		expect(engine.getState()).toBe(s0);

		engine.setExpression('curious');
		expect(listener).toHaveBeenCalledTimes(1);
		const s1 = engine.getState();
		expect(s1).not.toBe(s0);
		expect(s1.expression).toBe('curious');
		expect(s1.lockedParams).toBe(s0.lockedParams);

		engine.setParam('ParamAngleX', 12);
		expect(listener).toHaveBeenCalledTimes(2);
		const s2 = engine.getState();
		expect(s2.lockedParams.has('ParamAngleX')).toBe(true);

		engine.setParam('ParamAngleX', 24);
		expect(listener).toHaveBeenCalledTimes(2);
		expect(engine.getState()).toBe(s2);

		const buf = new Float32Array(LIVE_PARAM_ORDER.length);
		engine.readParams(buf);
		expect(buf[LIVE_PARAM_ORDER.indexOf('ParamAngleX')]).toBe(24);
		expect(buf[LIVE_PARAM_ORDER.indexOf('ParamEyeLOpen')]).toBe(1);

		const shortBuf = new Float32Array(3);
		engine.readParams(shortBuf);
		expect(shortBuf[0]).toBe(24);

		engine.unlockParam('ParamAngleX');
		expect(listener).toHaveBeenCalledTimes(3);
		expect(engine.getState().lockedParams.size).toBe(0);

		engine.setPhysicsScale(1.6);
		engine.setParam('ParamEyeLOpen', 0.4);
		engine.resetParams();
		expect(engine.getState().physicsScale).toBe(1.0);
		expect(engine.getState().lockedParams.size).toBe(0);
		expect(engine.getState().expression).toBe('curious');

		unsubscribe();
		const countBefore = listener.mock.calls.length;
		engine.setGlasses(true);
		expect(listener).toHaveBeenCalledTimes(countBefore);

		engine.destroy();
		engine.setGlasses(false);
		expect(engine.stats.glObjectCount).toBe(0);
	});

	it('transitions to unsupported_webgl2 when WebGL2 context is unavailable and retryLoad never rejects', async () => {
		const engine = createLive2DEngine();
		engine.attach(createNullWebglCanvas());

		expect(engine.getState().load).toEqual({ status: 'unsupported_webgl2' });
		await expect(engine.retryLoad()).resolves.toBeUndefined();
		expect(engine.getState().load).toEqual({ status: 'unsupported_webgl2' });
		engine.destroy();
	});

	it('reverts inputMode atomically on camera degradation and never rejects toggleCameraTracking', async () => {
		const observed: EngineUiState[] = [];
		const engine = createLive2DEngine({
			cameraDeps: {
				enumerateDevices: async () => [],
				getUserMedia: async () => {
					throw new Error('should not call getUserMedia when no camera');
				},
			},
		});
		engine.setInputMode('manual');
		engine.subscribe(() => {
			observed.push(engine.getState());
		});

		await expect(engine.toggleCameraTracking(true)).resolves.toBeUndefined();

		const degradedEvents = observed.filter((s) => s.cameraTracking.phase === 'degraded');
		expect(degradedEvents.length).toBe(1);
		expect(degradedEvents[0]?.inputMode).toBe('manual');
		expect(degradedEvents[0]?.cameraTracking).toEqual({
			phase: 'degraded',
			errorCode: 'NO_CAMERA',
		});

		engine.dismissCameraTrackingError();
		expect(engine.getState().cameraTracking).toEqual({ phase: 'off' });

		engine.setInputMode('pointer');
		await expect(engine.toggleCameraTracking(false)).resolves.toBeUndefined();
		expect(engine.getState().inputMode).toBe('pointer');
		engine.destroy();
	});

	it('reports INSECURE_CONTEXT without rejecting when navigator.mediaDevices is absent', async () => {
		const engine = createLive2DEngine();
		await expect(engine.toggleCameraTracking(true)).resolves.toBeUndefined();
		expect(engine.getState().cameraTracking).toEqual({
			phase: 'degraded',
			errorCode: 'INSECURE_CONTEXT',
		});
		expect(engine.getState().inputMode).toBe('pointer');
		engine.destroy();
	});

	it('cancels canvas drag on buttons=0 mouse move, lostpointercapture, and window blur without sticky drag', () => {
		const canvasListeners = new Map<string, Set<(e: unknown) => void>>();
		const windowListeners = new Map<string, Set<(e: unknown) => void>>();
		const addMap = (map: Map<string, Set<(e: unknown) => void>>, type: string, fn: (e: unknown) => void) => {
			let set = map.get(type);
			if (!set) {
				set = new Set();
				map.set(type, set);
			}
			set.add(fn);
		};
		const emitMap = (map: Map<string, Set<(e: unknown) => void>>, type: string, event: unknown) => {
			for (const fn of map.get(type) ?? []) fn(event);
		};

		const origWindow = globalThis.window;
		const origFetch = globalThis.fetch;
		const stubWindow = {
			innerWidth: 1440,
			innerHeight: 900,
			devicePixelRatio: 1,
			location: { search: '' },
			addEventListener: (t: string, fn: (e: unknown) => void) => addMap(windowListeners, t, fn),
			removeEventListener: (t: string, fn: (e: unknown) => void) => windowListeners.get(t)?.delete(fn),
		};
		const stubGl = {
			VERTEX_SHADER: 1,
			FRAGMENT_SHADER: 2,
			COMPILE_STATUS: 3,
			LINK_STATUS: 4,
			createShader: () => ({}),
			shaderSource: () => {},
			compileShader: () => {},
			getShaderParameter: () => true,
			createProgram: () => ({}),
			attachShader: () => {},
			detachShader: () => {},
			bindAttribLocation: () => {},
			linkProgram: () => {},
			getProgramParameter: () => true,
			getUniformLocation: () => ({}),
			deleteShader: () => {},
			deleteProgram: () => {},
			getExtension: () => null,
		};
		const stubCanvas = {
			style: { touchAction: '' },
			getContext: () => stubGl,
			addEventListener: (t: string, fn: (e: unknown) => void) => addMap(canvasListeners, t, fn),
			removeEventListener: (t: string, fn: (e: unknown) => void) => canvasListeners.get(t)?.delete(fn),
			setPointerCapture: () => {},
			hasPointerCapture: () => false,
			releasePointerCapture: () => {},
			getBoundingClientRect: () => ({ left: 0, top: 0, width: 1440, height: 900 }),
			width: 1440,
			height: 900,
			clientWidth: 1440,
			clientHeight: 900,
		} as unknown as HTMLCanvasElement;

		Object.defineProperty(globalThis, 'window', { configurable: true, value: stubWindow });
		globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;

		const engine = createLive2DEngine();
		try {
			engine.attach(stubCanvas);
			expect(canvasListeners.get('lostpointercapture')?.size).toBe(1);
			expect(windowListeners.get('blur')?.size).toBe(1);

			const gesture = (engine as unknown as { gesture: { activePointerId: number | null; dragging: boolean } })
				.gesture;

			emitMap(canvasListeners, 'pointerdown', {
				pointerId: 1,
				pointerType: 'mouse',
				button: 0,
				buttons: 1,
				clientX: 400,
				clientY: 400,
				timeStamp: 10,
			});
			emitMap(canvasListeners, 'pointermove', {
				pointerId: 1,
				pointerType: 'mouse',
				buttons: 1,
				clientX: 460,
				clientY: 420,
			});
			expect(gesture.dragging).toBe(true);

			emitMap(canvasListeners, 'pointermove', {
				pointerId: 1,
				pointerType: 'mouse',
				buttons: 0,
				clientX: 500,
				clientY: 430,
			});
			expect(gesture.dragging).toBe(false);
			expect(gesture.activePointerId).toBeNull();

			emitMap(canvasListeners, 'pointerdown', {
				pointerId: 2,
				pointerType: 'mouse',
				button: 0,
				buttons: 1,
				clientX: 400,
				clientY: 400,
				timeStamp: 20,
			});
			emitMap(canvasListeners, 'pointermove', {
				pointerId: 2,
				pointerType: 'mouse',
				buttons: 1,
				clientX: 460,
				clientY: 420,
			});
			expect(gesture.dragging).toBe(true);
			emitMap(canvasListeners, 'lostpointercapture', { pointerId: 2 });
			expect(gesture.dragging).toBe(false);
			expect(gesture.activePointerId).toBeNull();

			emitMap(canvasListeners, 'pointerdown', {
				pointerId: 3,
				pointerType: 'mouse',
				button: 0,
				buttons: 1,
				clientX: 400,
				clientY: 400,
				timeStamp: 30,
			});
			emitMap(canvasListeners, 'pointermove', {
				pointerId: 3,
				pointerType: 'mouse',
				buttons: 1,
				clientX: 460,
				clientY: 420,
			});
			expect(gesture.dragging).toBe(true);
			emitMap(windowListeners, 'blur', {});
			expect(gesture.dragging).toBe(false);
			expect(gesture.activePointerId).toBeNull();

			engine.destroy();
			expect(canvasListeners.get('lostpointercapture')?.size).toBe(0);
			expect(windowListeners.get('blur')?.size).toBe(0);
		} finally {
			engine.destroy();
			Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
			globalThis.fetch = origFetch;
		}
	});

	it('BUG-03: normalizes pointer coordinates around the visible stage center after subtracting viewportInset', () => {
		// 桌面 1440x900 展开 360px 面板: 可见舞台 x in [0, 1080], 中心 x = 540
		const [cx, cy] = normalizePointerToStage(540, 450, 1440, 900, { right: 360, bottom: 0 });
		expect(cx).toBeCloseTo(0, 6);
		expect(cy).toBeCloseTo(0, 6);

		// 左右对称位 (100 vs 980) 严格对称，贴面板右缘 1080 达 +1
		const [leftX] = normalizePointerToStage(100, 420, 1440, 900, { right: 360, bottom: 0 });
		const [rightSymX] = normalizePointerToStage(980, 420, 1440, 900, { right: 360, bottom: 0 });
		const [edgeRightX] = normalizePointerToStage(1080, 420, 1440, 900, { right: 360, bottom: 0 });
		expect(leftX).toBeCloseTo(-rightSymX, 6);
		expect(edgeRightX).toBeCloseTo(1, 6);

		// 收起面板 (inset.right = 0): 整窗中心 720 归零
		const [fullCx] = normalizePointerToStage(720, 450, 1440, 900, { right: 0, bottom: 0 });
		expect(fullCx).toBeCloseTo(0, 6);

		// 窄屏 390x844 展开底部抽屉 422px: 可见舞台 y in [0, 422], 中心 y = 211
		const [mobX, mobY] = normalizePointerToStage(195, 211, 390, 844, { right: 0, bottom: 422 });
		expect(mobX).toBeCloseTo(0, 6);
		expect(mobY).toBeCloseTo(0, 6);
	});
});
