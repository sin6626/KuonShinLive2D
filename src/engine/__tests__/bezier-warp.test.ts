import { describe, expect, it } from 'vitest';
import {
	bernstein3,
	createFaceContourSurface4x4,
	createHairBackWaveSurface4x4,
	createTorsoBreathSurface4x4,
	evalBezierPath1D,
	evalBezierSurface4x4,
	evalBrowCurve1D,
	evalClosedSmileArc1D,
	evalMouthCurve1D,
	evalUpperLashArc1D,
} from '../bezier-warp.ts';

describe('bezier-warp (original Bernstein / bicubic Bezier primitives)', () => {
	it('maintains partition of unity across u in [0, 1] for cubic Bernstein basis', () => {
		const samples = [0, 0.1, 0.25, 0.5, 0.73, 1.0];
		for (const u of samples) {
			const [b0, b1, b2, b3] = bernstein3(u);
			expect(b0 + b1 + b2 + b3).toBeCloseTo(1, 6);
			expect(b0).toBeGreaterThanOrEqual(0);
			expect(b1).toBeGreaterThanOrEqual(0);
			expect(b2).toBeGreaterThanOrEqual(0);
			expect(b3).toBeGreaterThanOrEqual(0);
		}
		expect(bernstein3(0)).toEqual([1, 0, 0, 0]);
		expect(bernstein3(1)).toEqual([0, 0, 0, 1]);
	});

	it('evaluates identity 4x4 surface as zero displacement and reproduces corner controls exactly', () => {
		const zeroX = new Float32Array(16);
		const zeroY = new Float32Array(16);
		expect(evalBezierSurface4x4(0.37, 0.62, zeroX, zeroY)).toEqual([0, 0]);

		const cornerX = new Float32Array(16);
		const cornerY = new Float32Array(16);
		cornerX[0] = 12;
		cornerY[0] = -4;
		cornerX[15] = -9;
		cornerY[15] = 15;
		expect(evalBezierSurface4x4(0, 0, cornerX, cornerY)).toEqual([12, -4]);
		expect(evalBezierSurface4x4(1, 1, cornerX, cornerY)).toEqual([-9, 15]);
	});

	it('evaluates 1D cubic Bezier path endpoints and midpoint smoothly', () => {
		expect(evalBezierPath1D(0, 0, 10, 10, 0)).toBeCloseTo(0, 6);
		expect(evalBezierPath1D(1, 0, 10, 10, 0)).toBeCloseTo(0, 6);
		expect(evalBezierPath1D(0.5, 0, 10, 10, 0)).toBeCloseTo(7.5, 5);
	});

	it('warps face contour symmetrically on yaw and anchors crown on hair_back S-wave', () => {
		const restFace = createFaceContourSurface4x4(0, 0, 220, 240);
		expect(evalBezierSurface4x4(0.5, 0.5, restFace.ctrlX, restFace.ctrlY)).toEqual([0, 0]);

		const rightYaw = createFaceContourSurface4x4(1, 0, 220, 240);
		const leftYaw = createFaceContourSurface4x4(-1, 0, 220, 240);
		const rightJaw = evalBezierSurface4x4(0.85, 0.8, rightYaw.ctrlX, rightYaw.ctrlY);
		const leftJaw = evalBezierSurface4x4(0.15, 0.8, leftYaw.ctrlX, leftYaw.ctrlY);
		expect(rightJaw[0]).toBeCloseTo(-leftJaw[0], 5);

		const wave = createHairBackWaveSurface4x4([6, 12, 18], 24, 20);
		const crown = evalBezierSurface4x4(0.5, 0, wave.ctrlX, wave.ctrlY);
		const tip = evalBezierSurface4x4(0.5, 1, wave.ctrlX, wave.ctrlY);
		expect(Math.abs(crown[0])).toBeLessThan(0.01);
		expect(Math.abs(tip[0])).toBeGreaterThan(15);
	});

	it('produces smooth torso breath, lash arch, brow tilt, and smile/pout mouth curves', () => {
		const breath = createTorsoBreathSurface4x4(0, 0, 1, 280, 320);
		const chest = evalBezierSurface4x4(0.5, 0.25, breath.ctrlX, breath.ctrlY);
		const hem = evalBezierSurface4x4(0.5, 1, breath.ctrlX, breath.ctrlY);
		expect(chest[1]).toBeLessThan(0);
		expect(Math.abs(hem[1])).toBeLessThan(Math.abs(chest[1]));

		const smileLash = evalUpperLashArc1D(0.5, true, 1, 1, 0);
		const neutralLash = evalUpperLashArc1D(0.5, true, 1, 0, 0);
		expect(smileLash).toBeLessThan(neutralLash);
		expect(Math.abs(smileLash)).toBeLessThanOrEqual(1.5);

		const closedSmileMid = evalClosedSmileArc1D(0.5, true, 1);
		const closedSmileLeft = evalClosedSmileArc1D(0, true, 1);
		const closedSmileRight = evalClosedSmileArc1D(1, true, 1);
		expect(closedSmileMid).toBeLessThan(-6);
		expect(closedSmileLeft).toBeGreaterThan(2);
		expect(closedSmileRight).toBeGreaterThan(2);

		const browInner = evalBrowCurve1D(1, true, 0.5, 0.8);
		const browOuter = evalBrowCurve1D(0, true, 0.5, 0.8);
		expect(browOuter).not.toEqual(browInner);

		const smileCorner = evalMouthCurve1D(0, 1, 0);
		const poutCorner = evalMouthCurve1D(0, -1, 0);
		expect(smileCorner).toBeLessThan(poutCorner);
	});
});
