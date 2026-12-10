import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LIVE_PARAM_ORDER } from '../constants.ts';
import { ParamsMixer } from '../params-mixer.ts';
import { validateRigManifest } from '../rig-validator.ts';
import { createSeededRng } from '../seeded-rng.ts';
import type { ExpressionId, RigManifest } from '../types.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const RIG_PATH = path.join(REPO_ROOT, 'assets/rig/shin.rig.json');

function loadRealRig(): RigManifest {
	const raw: unknown = JSON.parse(fs.readFileSync(RIG_PATH, 'utf-8'));
	const result = validateRigManifest(raw);
	if (!result.ok) {
		throw new Error(`Invalid real rig: ${result.errors.join('; ')}`);
	}
	return result.manifest;
}

describe('ParamsMixer & ShowcaseChoreographer', () => {
	const manifest = loadRealRig();

	it('applies PRD §4.1 four parameter formulas, calm_truth zero rule, and lock overrides', () => {
		const mixer = new ParamsMixer(manifest, createSeededRng('formula-seed'));
		mixer.setInputMode('manual');

		const calm = mixer.step(0.016, 16).params;
		expect(calm.ParamAngleX).toBe(0);
		expect(calm.ParamAngleY).toBe(0);
		expect(calm.ParamAngleZ).toBe(0);
		expect(calm.ParamEyeStarScale).toBe(1);
		expect(calm.ParamMouthOpenY).toBe(0);

		mixer.setExpression('startled');
		const firstStep = mixer.step(0.05, 66);
		expect(firstStep.impulses.some((imp) => imp.chainId === 'ahoge')).toBe(true);
		expect(firstStep.params.ParamAngleY).toBeGreaterThan(0);
		expect(firstStep.params.ParamAngleY).toBeLessThan(4.0);
		for (let i = 0; i < 10; i += 1) {
			mixer.step(0.05, 116 + i * 50);
		}
		const startled = mixer.getCurrentParams();
		expect(startled.ParamAngleY).toBeCloseTo(4.0, 2);
		expect(startled.ParamEyeStarScale).toBeCloseTo(1.45, 2);
		expect(startled.ParamMouthOpenY).toBeCloseTo(0.45, 2);

		mixer.setExpression('sleepy');
		for (let i = 0; i < 12; i += 1) {
			mixer.step(0.05, 700 + i * 50);
		}
		const sleepy = mixer.getCurrentParams();
		expect(sleepy.ParamEyeLOpen).toBeCloseTo(0.48, 2);
		expect(sleepy.ParamEyeROpen).toBeCloseTo(0.48, 2);

		mixer.setParam('ParamAngleX', 18.5);
		mixer.setParam('ParamMouthOpenY', 0.9);
		const locked = mixer.step(0.016, 1032).params;
		expect(locked.ParamAngleX).toBe(18.5);
		expect(locked.ParamMouthOpenY).toBe(0.9);

		const buf = new Float32Array(LIVE_PARAM_ORDER.length);
		mixer.readControllableParams(buf);
		expect(buf[LIVE_PARAM_ORDER.indexOf('ParamAngleX')]).toBeCloseTo(18.5, 4);
		expect(buf[LIVE_PARAM_ORDER.indexOf('ParamMouthOpenY')]).toBeCloseTo(0.9, 4);

		mixer.unlockParam('ParamAngleX');
		expect(mixer.getLockedParamIds().has('ParamAngleX')).toBe(false);
	});

	it('produces deterministic seeded blinks, pauses both eyes when one eye is locked, and smoothly centers pointer 1s after leave', () => {
		const runBlinkTrace = (seed: string): number[] => {
			const m = new ParamsMixer(manifest, createSeededRng(seed));
			m.setInputMode('manual');
			const blinkFrames: number[] = [];
			let wasBlinking = false;
			for (let f = 0; f < 900; f += 1) {
				const p = m.step(1 / 60, f * (1000 / 60)).params;
				const isBlinking = p.ParamEyeLOpen < 0.5;
				if (isBlinking && !wasBlinking) blinkFrames.push(f);
				wasBlinking = isBlinking;
			}
			return blinkFrames;
		};

		const traceA = runBlinkTrace('kuon-shin-seed-42');
		const traceB = runBlinkTrace('kuon-shin-seed-42');
		expect(traceA.length).toBeGreaterThanOrEqual(2);
		expect(traceA).toEqual(traceB);

		const eyeLockMixer = new ParamsMixer(manifest, createSeededRng('kuon-shin-seed-42'));
		eyeLockMixer.setInputMode('manual');
		eyeLockMixer.setParam('ParamEyeLOpen', 0.8);
		for (let f = 0; f < 900; f += 1) {
			const p = eyeLockMixer.step(1 / 60, f * (1000 / 60)).params;
			expect(p.ParamEyeLOpen).toBeCloseTo(0.8, 5);
			expect(p.ParamEyeROpen).toBeCloseTo(1.0, 5);
		}

		const ptrMixer = new ParamsMixer(manifest, createSeededRng('ptr-seed'));
		ptrMixer.setPointerTarget(1, 0.5);
		for (let f = 0; f < 60; f += 1) {
			ptrMixer.step(1 / 60, f * 16);
		}
		expect(ptrMixer.getCurrentParams().ParamAngleX).toBeGreaterThan(15);

		ptrMixer.notifyPointerLeave(1000);
		ptrMixer.step(1 / 60, 1500);
		expect(ptrMixer.getCurrentParams().ParamAngleX).toBeGreaterThan(15);

		for (let f = 0; f < 90; f += 1) {
			ptrMixer.step(1 / 60, 2000 + f * 16);
		}
		expect(Math.abs(ptrMixer.getCurrentParams().ParamAngleX)).toBeLessThan(3);
	});

	it('honors all showcase snapshot exit rules and non-interrupting actions, plus resetParams scope', () => {
		const mixer = new ParamsMixer(manifest, createSeededRng('showcase-seed'));
		mixer.setExpression('focused');
		mixer.setGlasses(true);
		mixer.setParam('ParamAngleX', 12);
		expect(mixer.getLockedParamIds().size).toBe(1);

		mixer.setInputMode('showcase');
		expect(mixer.getInputMode()).toBe('showcase');
		expect(mixer.getLockedParamIds().size).toBe(0);

		const seenExprs = new Set<ExpressionId>();
		const seenGlasses = new Set<boolean>();
		for (let s = 0; s < 240; s += 1) {
			mixer.step(0.1, s * 100);
			seenExprs.add(mixer.getExpression());
			seenGlasses.add(mixer.getGlassesVisible());
		}
		expect(seenExprs.size).toBe(5);
		expect(seenGlasses.has(true)).toBe(true);
		expect(seenGlasses.has(false)).toBe(true);

		mixer.setPhysicsScale(1.6);
		mixer.triggerHitReaction('ahoge');
		expect(mixer.getInputMode()).toBe('showcase');
		expect(mixer.consumePendingImpulses().length).toBeGreaterThan(0);

		mixer.setParam('ParamAngleY', -8);
		expect(mixer.getInputMode()).toBe('pointer');
		expect(mixer.getExpression()).toBe('focused');
		expect(mixer.getGlassesVisible()).toBe(true);
		expect(mixer.getLockedParamIds().has('ParamAngleY')).toBe(true);

		mixer.setInputMode('showcase');
		mixer.step(10, 50000);
		mixer.setExpression('curious');
		expect(mixer.getInputMode()).toBe('pointer');
		expect(mixer.getExpression()).toBe('curious');
		expect(mixer.getGlassesVisible()).toBe(true);

		mixer.setInputMode('showcase');
		mixer.step(2, 60000);
		mixer.setGlasses(false);
		expect(mixer.getInputMode()).toBe('pointer');
		expect(mixer.getExpression()).toBe('curious');
		expect(mixer.getGlassesVisible()).toBe(false);

		mixer.setInputMode('showcase');
		mixer.setInputMode('manual');
		expect(mixer.getInputMode()).toBe('pointer');
		expect(mixer.getExpression()).toBe('curious');
		expect(mixer.getGlassesVisible()).toBe(false);

		mixer.setParam('ParamAngleZ', 10);
		mixer.setPhysicsScale(1.8);
		mixer.setGlasses(true);
		mixer.setExpression('sleepy');
		mixer.resetParams();
		expect(mixer.getLockedParamIds().size).toBe(0);
		expect(mixer.getPhysicsScale()).toBe(1.0);
		expect(mixer.getExpression()).toBe('sleepy');
		expect(mixer.getGlassesVisible()).toBe(true);
		expect(mixer.getInputMode()).toBe('pointer');
	});

	it('suppresses facial reactions and expression layer in camera mode while keeping physics impulses and initializing auto-blink', () => {
		const mixer = new ParamsMixer(manifest, createSeededRng('cam-mode-seed'));
		mixer.setExpression('sleepy');
		mixer.step(0.5, 500);
		mixer.enterCameraMode();
		expect(mixer.getInputMode()).toBe('camera');
		expect(mixer.getPreCameraMode()).toBe('pointer');

		let sawBlinkDuringInit = false;
		for (let f = 0; f < 600; f += 1) {
			const res = mixer.step(1 / 60, 500 + f * 16, { active: false, faceDetected: false, params: {} });
			if (res.params.ParamEyeLOpen < 0.5) sawBlinkDuringInit = true;
		}
		expect(sawBlinkDuringInit).toBe(true);

		mixer.triggerHitReaction('badge_torso');
		let stepRes = mixer.step(1 / 60, 12000, {
			active: true,
			faceDetected: true,
			params: { ParamAngleX: -12, ParamEyeLOpen: 0.9, ParamEyeROpen: 0.9 },
		});
		expect(stepRes.impulses.some((i) => i.chainId === 'badge_star')).toBe(true);
		for (let i = 1; i <= 30; i += 1) {
			stepRes = mixer.step(1 / 60, 12000 + i * 16, {
				active: true,
				faceDetected: true,
				params: { ParamAngleX: -12, ParamEyeLOpen: 0.9, ParamEyeROpen: 0.9 },
			});
		}
		expect(stepRes.params.ParamAngleX).toBeCloseTo(-12, 1);
		expect(stepRes.params.ParamEyeLOpen).toBeCloseTo(0.9, 2);

		mixer.exitCameraModeToPrevious();
		expect(mixer.getInputMode()).toBe('pointer');
		expect(mixer.getExpression()).toBe('sleepy');

		mixer.setInputMode('showcase');
		mixer.enterCameraMode();
		expect(mixer.getPreCameraMode()).toBe('showcase');
		mixer.exitCameraModeToPrevious();
		expect(mixer.getInputMode()).toBe('showcase');
	});

	it('smoothly eases non-zero pointer pose to neutral during camera initializing instead of snapping to zero', () => {
		const mixer = new ParamsMixer(manifest, createSeededRng('init-ease-seed'));
		mixer.setPointerTarget(1, 0.9);
		for (let f = 0; f < 60; f += 1) {
			mixer.step(1 / 60, f * 16);
		}
		const beforeX = mixer.getCurrentParams().ParamAngleX;
		const beforeY = mixer.getCurrentParams().ParamAngleY;
		expect(beforeX).toBeGreaterThan(16);
		expect(beforeY).toBeGreaterThan(12);

		mixer.enterCameraMode();
		const firstFrame = mixer.step(0.016, 1016, { active: false, faceDetected: false, params: {} }).params;
		expect(firstFrame.ParamAngleX).toBeGreaterThan(beforeX * 0.85);
		expect(firstFrame.ParamAngleX).toBeLessThan(beforeX);
		expect(firstFrame.ParamAngleY).toBeGreaterThan(beforeY * 0.85);
		expect(firstFrame.ParamAngleY).toBeLessThan(beforeY);

		let sawBlink = false;
		for (let f = 1; f <= 60; f += 1) {
			const p = mixer.step(1 / 60, 1016 + f * 16, { active: false, faceDetected: false, params: {} }).params;
			if (p.ParamEyeLOpen < 0.5) sawBlink = true;
		}
		const afterOneSec = mixer.getCurrentParams();
		expect(Math.abs(afterOneSec.ParamAngleX)).toBeLessThan(0.5);
		expect(Math.abs(afterOneSec.ParamAngleY)).toBeLessThan(0.5);

		for (let f = 61; f <= 420; f += 1) {
			const p = mixer.step(1 / 60, 1016 + f * 16, { active: false, faceDetected: false, params: {} }).params;
			if (p.ParamEyeLOpen < 0.5) sawBlink = true;
		}
		expect(sawBlink).toBe(true);
	});
});
