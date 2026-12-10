import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createDefaultParams } from '../deformer.ts';
import {
	createPhysicsState,
	injectPhysicsImpulse,
	readEyeJellyOffsets,
	readPhysicsAngles,
	readPhysicsFrameSnapshot,
	readPhysicsSegmentAngles,
	stepPhysics,
} from '../physics.ts';
import { validateRigManifest } from '../rig-validator.ts';
import type { RigManifest } from '../types.ts';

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

function countReboundPeaks(series: readonly number[], minPeakDeg = 0.5): number {
	let count = 0;
	for (let i = 1; i < series.length - 1; i += 1) {
		const prev = series[i - 1] ?? 0;
		const cur = series[i] ?? 0;
		const next = series[i + 1] ?? 0;
		const isLocalMax = cur > prev && cur >= next && cur >= minPeakDeg;
		const isLocalMin = cur < prev && cur <= next && cur <= -minPeakDeg;
		if (isLocalMax || isLocalMin) {
			count += 1;
		}
	}
	return count;
}

describe('physics (v2 multi-segment coupled pendulum + 2D eye jelly solver)', () => {
	const manifest = loadRealRig();
	const expectedChainIds = [
		'ahoge',
		'hair_bangs',
		'hair_side_L',
		'hair_side_R',
		'hair_back',
		'badge_star',
		'skirt_pleated',
		'arm_L',
		'arm_R',
		'eye_jelly_L',
		'eye_jelly_R',
	];

	it('loads all 11 chains and demonstrates lag, 1..3 damped rebounds (>=0.5 deg), and <0.5 deg settling within 2.0s', () => {
		const state = createPhysicsState(manifest);
		expect(state.chains.map((c) => c.chain.id)).toEqual(expectedChainIds);

		const dt = 1 / 60;
		const driveFrames = 24;
		const settleFrames = 120;
		const driveSeries = new Map<string, number[]>();
		const postStopSeries = new Map<string, number[]>();
		for (const id of expectedChainIds) {
			driveSeries.set(id, []);
			postStopSeries.set(id, []);
		}

		let peakInputFrame = 0;
		let peakInputAbs = 0;
		for (let f = 0; f < driveFrames; f += 1) {
			const phase = (f / (driveFrames - 1)) * Math.PI * 1.5;
			const s = Math.sin(phase);
			if (Math.abs(s) > peakInputAbs) {
				peakInputAbs = Math.abs(s);
				peakInputFrame = f;
			}
			const params = {
				...createDefaultParams(),
				ParamAngleX: 30 * s,
				ParamBodyAngleX: 10 * s,
				ParamEyeBallX: 0.7 * s,
			};
			const angles = stepPhysics(state, dt, params, 1.0);
			for (const id of expectedChainIds) {
				driveSeries.get(id)!.push(angles[id] ?? 0);
			}
		}

		const finalHoldParams = {
			...createDefaultParams(),
			ParamAngleX: -30,
			ParamBodyAngleX: -10,
			ParamEyeBallX: -0.7,
		};
		for (let f = 0; f < settleFrames; f += 1) {
			const angles = stepPhysics(state, dt, finalHoldParams, 1.0);
			for (const id of expectedChainIds) {
				postStopSeries.get(id)!.push(angles[id] ?? 0);
			}
		}

		for (const id of expectedChainIds) {
			const full = [...driveSeries.get(id)!, ...postStopSeries.get(id)!];
			let maxAbs = 0;
			let peakFrame = 0;
			for (let i = 0; i < full.length; i += 1) {
				const a = Math.abs(full[i] ?? 0);
				if (a > maxAbs) {
					maxAbs = a;
					peakFrame = i;
				}
			}
			expect(peakFrame).toBeGreaterThan(peakInputFrame);

			const post = postStopSeries.get(id)!;
			const rebounds = countReboundPeaks(post, 0.5);
			expect(rebounds).toBeGreaterThanOrEqual(1);
			expect(rebounds).toBeLessThanOrEqual(3);

			const settledAngle = Math.abs(post[post.length - 1] ?? 999);
			expect(settledAngle).toBeLessThan(0.5);
		}
	});

	it('produces multi-segment phase lag on 3-segment hair_back and bounded 2D eye jelly offsets', () => {
		const state = createPhysicsState(manifest);
		injectPhysicsImpulse(state, 'hair_back', 160, 1.0);
		injectPhysicsImpulse(state, 'eye_jelly_L', 180, 1.0);
		injectPhysicsImpulse(state, 'eye_jelly_R', 180, 1.0);

		let sawDistinctSegments = false;
		let maxJellyPx = 0;
		for (let f = 0; f < 30; f += 1) {
			stepPhysics(
				state,
				1 / 60,
				{ ...createDefaultParams(), ParamAngleX: f < 10 ? 25 : -10, ParamEyeBallY: f < 10 ? 0.5 : -0.4 },
				1.0,
			);
			const segs = readPhysicsSegmentAngles(state).hair_back!;
			if (Math.abs(segs[0] - segs[2]) > 0.3) {
				sawDistinctSegments = true;
			}
			const jelly = readEyeJellyOffsets(state);
			maxJellyPx = Math.max(
				maxJellyPx,
				Math.hypot(jelly.screenLeft[0], jelly.screenLeft[1]),
				Math.hypot(jelly.screenRight[0], jelly.screenRight[1]),
			);
		}
		expect(sawDistinctSegments).toBe(true);
		expect(maxJellyPx).toBeGreaterThan(0.1);
		expect(maxJellyPx).toBeLessThanOrEqual(2.2);

		const snap = readPhysicsFrameSnapshot(state);
		expect(Object.keys(snap.angles)).toHaveLength(11);
		expect(snap.segments.hair_back).toHaveLength(3);
	});

	it('stays finite, bounded by maxAngleDeg, and non-divergent across physicsScale 0/1/2 and 5.0s suspend dt', () => {
		for (const scale of [0, 1.0, 2.0]) {
			const state = createPhysicsState(manifest);
			for (let i = 0; i < 60; i += 1) {
				const sign = i % 4 < 2 ? 1 : -1;
				const params = {
					...createDefaultParams(),
					ParamAngleX: 30 * sign,
					ParamAngleZ: 30 * sign,
					ParamBodyAngleX: 10 * sign,
					ParamBodyAngleZ: 10 * sign,
				};
				const angles = stepPhysics(state, 1 / 60, params, scale);
				for (const entry of state.chains) {
					const val = angles[entry.chain.id] ?? NaN;
					expect(Number.isFinite(val)).toBe(true);
					expect(Math.abs(val)).toBeLessThanOrEqual(entry.chain.maxAngleDeg + 1e-6);
					if (scale === 0) {
						expect(Math.abs(val)).toBe(0);
					}
				}
			}

			const postSuspend = stepPhysics(
				state,
				5.0,
				{ ...createDefaultParams(), ParamAngleX: -30, ParamBodyAngleX: -10 },
				scale,
			);
			for (const entry of state.chains) {
				const val = postSuspend[entry.chain.id] ?? NaN;
				expect(Number.isFinite(val)).toBe(true);
				expect(Math.abs(val)).toBeLessThanOrEqual(entry.chain.maxAngleDeg + 1e-6);
			}
		}
	});

	it('decays smoothly to zero when physicsScale drops from 1.0 to 0 and responds to injectPhysicsImpulse', () => {
		const state = createPhysicsState(manifest);
		injectPhysicsImpulse(state, 'ahoge', 220, 1.0);
		let excitedMax = 0;
		for (let i = 0; i < 15; i += 1) {
			const angles = stepPhysics(state, 1 / 60, createDefaultParams(), 1.0);
			excitedMax = Math.max(excitedMax, Math.abs(angles.ahoge ?? 0));
		}
		expect(excitedMax).toBeGreaterThan(5);

		const beforeZero = Math.abs(readPhysicsAngles(state).ahoge ?? 0);
		const firstZeroStep = Math.abs(stepPhysics(state, 1 / 60, createDefaultParams(), 0).ahoge ?? 0);
		expect(firstZeroStep).toBeGreaterThan(0);
		expect(Math.abs(firstZeroStep - beforeZero)).toBeLessThan(beforeZero);

		for (let i = 0; i < 180; i += 1) {
			stepPhysics(state, 1 / 60, createDefaultParams(), 0);
		}
		for (const entry of state.chains) {
			expect(Math.abs(entry.angleDeg)).toBeLessThan(0.05);
		}
	});

	it('keeps all 11 chains <0.5 deg under live breathing while hair_bangs responds vividly to everyday pointer sweep', () => {
		const state = createPhysicsState(manifest);
		const dt = 1 / 60;
		const params = createDefaultParams();

		// 1) 日常平滑鼠标扫视（250ms 内 ParamAngleX 从 -12° 扫至 +12°），刘海应产生显著灵动惯性角
		let sweepMaxBangs = 0;
		for (let f = 0; f < 30; f += 1) {
			const t = f * dt;
			const u = Math.min(1, f / 15);
			params.ParamAngleX = -12 + 24 * u;
			params.ParamBodyAngleX = -3 + 6 * u;
			params.ParamBreath = 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 3.8);
			const angles = stepPhysics(state, dt, params, 1.0);
			sweepMaxBangs = Math.max(sweepMaxBangs, Math.abs(angles.hair_bangs ?? 0));
		}
		expect(sweepMaxBangs).toBeGreaterThanOrEqual(8.0);

		// 2) 停手保持 2.0s 且呼吸持续运行，全部 11 条链（含受呼吸驱动的 arm_L/R）仍须严格收敛 < 0.5°
		params.ParamAngleX = 0;
		params.ParamBodyAngleX = 0;
		for (let f = 0; f < 130; f += 1) {
			const t = (30 + f) * dt;
			params.ParamBreath = 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 3.8);
			stepPhysics(state, dt, params, 1.0);
		}
		const settled = readPhysicsAngles(state);
		for (const id of expectedChainIds) {
			expect(Math.abs(settled[id] ?? 999)).toBeLessThan(0.5);
		}
	});
});
