import { describe, expect, it, vi } from 'vitest';
import {
	createLive2DEngine,
	LIVE_PARAM_ORDER,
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
});
