import { describe, expect, it } from 'vitest';
import {
	CAMERA_INSET_TRANSITION_MS,
	CAMERA_MAX_ZOOM,
	CAMERA_MIN_ZOOM,
	CAMERA_PRESET_TRANSITION_MS,
	CameraController,
} from '../camera.ts';
import type { CameraPreset, RigCameraPreset } from '../types.ts';

const TEST_PRESETS: Readonly<Record<CameraPreset, RigCameraPreset>> = {
	bust: { centerX: 544, centerY: 420, visibleHeight: 760 },
	full: { centerX: 544, centerY: 816, visibleHeight: 1680 },
};

describe('CameraController', () => {
	it('applies setViewportInset immediately before first frame and eases over 400ms after first frame', () => {
		const cam = new CameraController(TEST_PRESETS);
		cam.setViewportInset({ right: 360, bottom: 0 }, 0);
		expect(cam.getInset().right).toBe(360);

		const preFrameTransform = cam.computeTransform(1440, 900);
		expect(preFrameTransform.screenCenterX).toBeCloseTo(540, 4);
		expect(preFrameTransform.zoom).toBe(1);

		cam.markFirstFrameRendered();
		cam.setViewportInset({ right: 0, bottom: 0 }, 1000);
		cam.step(1000);
		expect(cam.getInset().right).toBe(360);

		cam.step(1000 + CAMERA_INSET_TRANSITION_MS / 2);
		expect(cam.getInset().right).toBeGreaterThan(0);
		expect(cam.getInset().right).toBeLessThan(360);

		cam.step(1000 + CAMERA_INSET_TRANSITION_MS);
		expect(cam.getInset().right).toBe(0);
		expect(cam.computeTransform(1440, 900).screenCenterX).toBeCloseTo(720, 4);
	});

	it('clears user zoom and pan when switching between bust and full presets', () => {
		const cam = new CameraController(TEST_PRESETS);
		cam.markFirstFrameRendered();
		cam.setZoom(1.8, 0);
		cam.panByScreenDelta(80, -40, 1440, 900, 0);
		expect(cam.getZoom()).toBe(1.8);
		expect(cam.getPan().x).not.toBe(0);

		cam.setPreset('full', 500);
		expect(cam.getPreset()).toBe('full');
		cam.step(500 + CAMERA_PRESET_TRANSITION_MS / 2);
		expect(cam.getZoom()).toBeGreaterThan(1);
		expect(cam.getZoom()).toBeLessThan(1.8);

		cam.step(500 + CAMERA_PRESET_TRANSITION_MS);
		expect(cam.getZoom()).toBe(1);
		expect(cam.getPan().x).toBeCloseTo(0, 5);
		expect(cam.getPan().y).toBeCloseTo(0, 5);
		expect(cam.computeTransform(1440, 900).centerY).toBeCloseTo(816, 4);
	});

	it('clamps zoom to [0.5, 2.5], bounds pan, and round-trips screen/logical coordinates', () => {
		const cam = new CameraController(TEST_PRESETS);
		cam.setZoom(99, 0);
		expect(cam.getZoom()).toBe(CAMERA_MAX_ZOOM);
		cam.setZoom(0.01, 0);
		expect(cam.getZoom()).toBe(CAMERA_MIN_ZOOM);

		cam.zoomByFactor(2, 0);
		expect(cam.getZoom()).toBe(1);

		cam.panByScreenDelta(100000, -100000, 1440, 900, 0);
		expect(Math.abs(cam.getPan().x)).toBeLessThan(1000);
		expect(Math.abs(cam.getPan().y)).toBeLessThan(1000);

		const [lx, ly] = cam.screenToLogical(612, 333, 1440, 900);
		const [sx, sy] = cam.logicalToScreen(lx, ly, 1440, 900);
		expect(sx).toBeCloseTo(612, 4);
		expect(sy).toBeCloseTo(333, 4);

		cam.resetCamera(200);
		cam.step(700);
		expect(cam.getZoom()).toBe(1);
		expect(cam.getPan().x).toBeCloseTo(0, 5);
		expect(cam.getPan().y).toBeCloseTo(0, 5);
	});

	it('reserves top badge clearance on narrow/bottom-drawer viewports without altering desktop framing', () => {
		const cam = new CameraController(TEST_PRESETS);
		cam.setViewportInset({ right: 360, bottom: 0 }, 0);
		expect(cam.computeTransform(1440, 900).screenCenterY).toBeCloseTo(450, 4);

		for (const bottomInset of [112, 422]) {
			const narrowCam = new CameraController(TEST_PRESETS);
			narrowCam.setViewportInset({ right: 0, bottom: bottomInset }, 0);
			const [, ahogeTopY] = narrowCam.logicalToScreen(544, 71.124, 390, 844);
			expect(ahogeTopY).toBeGreaterThanOrEqual(46);
		}
	});

	it('clamps extreme desktop right pan so the character stays inside the visible stage area', () => {
		const cam = new CameraController(TEST_PRESETS);
		cam.setViewportInset({ right: 360, bottom: 0 }, 0);
		cam.panByScreenDelta(5000, 0, 1440, 900, 0);
		const [centerSx] = cam.logicalToScreen(544, 420, 1440, 900);
		expect(1080 - centerSx).toBeGreaterThanOrEqual(180);
	});
});
