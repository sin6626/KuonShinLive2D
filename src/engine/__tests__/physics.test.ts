import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createDefaultParams } from '../deformer.ts';
import {
	createPhysicsState,
	injectPhysicsImpulse,
	readPhysicsAngles,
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

describe('physics (Physics3 second-order spring-damper solver)', () => {
	const manifest = loadRealRig();
	const expectedChainIds = [
		'ahoge',
		'hair_bangs',
		'hair_side_left',
		'hair_side_right',
		'hair_back',
		'badge_star',
		'skirt',
	];

	it('loads all 7 chains and demonstrates lag, 1..3 damped rebounds (>=0.5 deg), and <0.5 deg settling within 2.0s', () => {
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
});
