import { MODEL_PARAM_RANGES } from './constants.ts';
import type { ModelParamId, RigManifest, RigPhysicsChain } from './types.ts';

const MAX_FRAME_DT_SEC = 1 / 30;
const FIXED_SUBSTEP_SEC = 1 / 120;
const GRAVITY_ACCEL = 9.81;
const INERTIA_GAIN_DEG_PER_SEC = 95;
const HAIR_INERTIA_GAIN_DEG_PER_SEC = 235;
const EYE_JELLY_INERTIA_GAIN = 95;
const HAIR_CHAIN_IDS: ReadonlySet<string> = new Set([
	'ahoge',
	'hair_bangs',
	'hair_side_L',
	'hair_side_R',
	'hair_back',
]);
const MAX_NORM_DRIVE_VEL = 25;
const ZERO_SCALE_EXTRA_DAMPING = 4;
const EYE_JELLY_MAX_OFFSET_PX = 1.45;

export interface PhysicsSegmentState {
	angleDeg: number;
	velocityDegPerSec: number;
}

export interface PhysicsChainState {
	readonly chain: RigPhysicsChain;
	readonly segments: PhysicsSegmentState[];
	angleDeg: number;
	velocityDegPerSec: number;
	prevDrive: number;
	prevDriveY: number;
	angleYDeg: number;
	velocityYDegPerSec: number;
	initialized: boolean;
}

export interface PhysicsSolverState {
	readonly chains: readonly PhysicsChainState[];
	readonly byId: ReadonlyMap<string, PhysicsChainState>;
}

export interface EyeJellyOffsets {
	readonly screenLeft: readonly [number, number];
	readonly screenRight: readonly [number, number];
}

export interface PhysicsFrameSnapshot {
	readonly angles: Readonly<Record<string, number>>;
	readonly segments: Readonly<Record<string, readonly [number, number, number]>>;
	readonly eyeJelly: EyeJellyOffsets;
}

function clamp(value: number, min: number, max: number): number {
	return value < min ? min : value > max ? max : value;
}

function getParamHalfSpan(paramId: ModelParamId): number {
	const range = MODEL_PARAM_RANGES[paramId];
	const span = Math.max(Math.abs(range.min), Math.abs(range.max));
	return span > 0 ? span : 1;
}

function computeNormalizedDrive(
	chain: RigPhysicsChain,
	params: Readonly<Record<ModelParamId, number>>,
): number {
	let sum = 0;
	for (const [key, weight] of Object.entries(chain.inputWeights) as [
		ModelParamId,
		number | undefined,
	][]) {
		if (weight === undefined) continue;
		const value = params[key];
		if (!Number.isFinite(value)) continue;
		sum += (value / getParamHalfSpan(key)) * weight;
	}
	return sum;
}

function computeEyeJellyDriveY(
	chainId: string,
	params: Readonly<Record<ModelParamId, number>>,
): number {
	const openParam: ModelParamId = chainId === 'eye_jelly_L' ? 'ParamEyeROpen' : 'ParamEyeLOpen';
	const angleY = (params.ParamAngleY ?? 0) / 30;
	const ballY = params.ParamEyeBallY ?? 0;
	const open = params[openParam] ?? 1;
	return angleY * 0.45 + ballY * 0.9 + open * 0.85;
}

export function createPhysicsState(manifest: RigManifest): PhysicsSolverState {
	const chains: PhysicsChainState[] = manifest.physicsChains.map((chain) => {
		const segCount = Math.max(1, Math.min(3, chain.segments ?? 1));
		const segments: PhysicsSegmentState[] = Array.from({ length: segCount }, () => ({
			angleDeg: 0,
			velocityDegPerSec: 0,
		}));
		return {
			chain,
			segments,
			angleDeg: 0,
			velocityDegPerSec: 0,
			prevDrive: 0,
			prevDriveY: 0,
			angleYDeg: 0,
			velocityYDegPerSec: 0,
			initialized: false,
		};
	});
	const byId = new Map<string, PhysicsChainState>();
	for (const entry of chains) {
		byId.set(entry.chain.id, entry);
	}
	return { chains, byId };
}

export function resetPhysicsState(state: PhysicsSolverState): void {
	for (const entry of state.chains) {
		entry.angleDeg = 0;
		entry.velocityDegPerSec = 0;
		entry.prevDrive = 0;
		entry.prevDriveY = 0;
		entry.angleYDeg = 0;
		entry.velocityYDegPerSec = 0;
		entry.initialized = false;
		for (const seg of entry.segments) {
			seg.angleDeg = 0;
			seg.velocityDegPerSec = 0;
		}
	}
}

export function injectPhysicsImpulse(
	state: PhysicsSolverState,
	chainId: string,
	impulseDegPerSec: number,
	physicsScale = 1,
): void {
	const entry = state.byId.get(chainId);
	if (!entry || !Number.isFinite(impulseDegPerSec)) return;
	const scale = clamp(Number.isFinite(physicsScale) ? physicsScale : 1, 0, 2);
	if (scale <= 0) return;
	const delta = impulseDegPerSec * scale;
	entry.velocityDegPerSec += delta;
	const seg0 = entry.segments[0];
	if (seg0) {
		seg0.velocityDegPerSec += delta;
	}
	if (entry.chain.mode === 'eyeJelly') {
		entry.velocityYDegPerSec += delta * 0.6;
	}
}

export function stepPhysics(
	state: PhysicsSolverState,
	dtSec: number,
	params: Readonly<Record<ModelParamId, number>>,
	physicsScale: number,
): Readonly<Record<string, number>> {
	const clampedDt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, MAX_FRAME_DT_SEC) : 0;
	const scale = clamp(Number.isFinite(physicsScale) ? physicsScale : 1, 0, 2);

	if (clampedDt > 0) {
		const steps = Math.max(1, Math.ceil(clampedDt / FIXED_SUBSTEP_SEC));
		const h = clampedDt / steps;

		for (const entry of state.chains) {
			const { chain, segments } = entry;
			const drive = computeNormalizedDrive(chain, params);
			const isJelly = chain.mode === 'eyeJelly';
			const driveY = isJelly ? computeEyeJellyDriveY(chain.id, params) : 0;

			if (!entry.initialized) {
				entry.prevDrive = drive;
				entry.prevDriveY = driveY;
				entry.initialized = true;
			}

			const rawDriveVel = (drive - entry.prevDrive) / clampedDt;
			const driveVel = clamp(rawDriveVel, -MAX_NORM_DRIVE_VEL, MAX_NORM_DRIVE_VEL);
			entry.prevDrive = drive;

			const rawDriveVelY = isJelly ? (driveY - entry.prevDriveY) / clampedDt : 0;
			const driveVelY = clamp(rawDriveVelY, -MAX_NORM_DRIVE_VEL, MAX_NORM_DRIVE_VEL);
			entry.prevDriveY = driveY;

			const chainGain = isJelly
				? EYE_JELLY_INERTIA_GAIN
				: HAIR_CHAIN_IDS.has(chain.id)
					? HAIR_INERTIA_GAIN_DEG_PER_SEC
					: INERTIA_GAIN_DEG_PER_SEC;
			const driveAccel = scale > 0 ? -driveVel * chainGain * scale : 0;
			const driveAccelY = isJelly && scale > 0 ? -driveVelY * EYE_JELLY_INERTIA_GAIN * 0.7 * scale : 0;
			const kEff = chain.stiffness + chain.gravity * GRAVITY_ACCEL;
			const dampingEff = scale === 0 ? chain.damping + ZERO_SCALE_EXTRA_DAMPING : chain.damping;
			const segCount = segments.length;

			for (let s = 0; s < steps; s += 1) {
				const s0 = segments[0]!;
				let a0 = Number.isFinite(s0.angleDeg) ? s0.angleDeg : 0;
				let v0 = Number.isFinite(s0.velocityDegPerSec) ? s0.velocityDegPerSec : 0;
				const acc0 = driveAccel - kEff * a0 - dampingEff * v0;
				v0 += acc0 * h;
				a0 += v0 * h;
				if (a0 > chain.maxAngleDeg) {
					a0 = chain.maxAngleDeg;
					if (v0 > 0) v0 = 0;
				} else if (a0 < -chain.maxAngleDeg) {
					a0 = -chain.maxAngleDeg;
					if (v0 < 0) v0 = 0;
				}
				s0.angleDeg = a0;
				s0.velocityDegPerSec = v0;

				let prevAngle = a0;
				let prevVel = v0;
				let prevAccel = acc0;

				for (let k = 1; k < segCount; k += 1) {
					const seg = segments[k]!;
					let ak = Number.isFinite(seg.angleDeg) ? seg.angleDeg : 0;
					let vk = Number.isFinite(seg.velocityDegPerSec) ? seg.velocityDegPerSec : 0;
					const segStiff = kEff * (1.18 + k * 0.14);
					const segDamp = dampingEff * (1.06 + k * 0.08);
					const couplingAccel =
						segStiff * (prevAngle - ak) -
						segDamp * (vk - prevVel * 0.45) -
						chain.gravity * GRAVITY_ACCEL * 0.45 * ak -
						prevAccel * 0.22;
					vk += couplingAccel * h;
					ak += vk * h;
					const segMax = chain.maxAngleDeg * (1 + k * 0.08);
					if (ak > segMax) {
						ak = segMax;
						if (vk > 0) vk = 0;
					} else if (ak < -segMax) {
						ak = -segMax;
						if (vk < 0) vk = 0;
					}
					seg.angleDeg = ak;
					seg.velocityDegPerSec = vk;
					prevAngle = ak;
					prevVel = vk;
					prevAccel = couplingAccel;
				}

				if (isJelly) {
					let ay = Number.isFinite(entry.angleYDeg) ? entry.angleYDeg : 0;
					let vy = Number.isFinite(entry.velocityYDegPerSec) ? entry.velocityYDegPerSec : 0;
					const accY = driveAccelY - kEff * 1.15 * ay - dampingEff * 1.05 * vy;
					vy += accY * h;
					ay += vy * h;
					if (ay > chain.maxAngleDeg) {
						ay = chain.maxAngleDeg;
						if (vy > 0) vy = 0;
					} else if (ay < -chain.maxAngleDeg) {
						ay = -chain.maxAngleDeg;
						if (vy < 0) vy = 0;
					}
					entry.angleYDeg = ay;
					entry.velocityYDegPerSec = vy;
				}
			}

			const lead = segments[0]!;
			const tip = segments[segCount - 1]!;
			entry.angleDeg = Number.isFinite(tip.angleDeg) ? tip.angleDeg : 0;
			entry.velocityDegPerSec = Number.isFinite(lead.velocityDegPerSec) ? lead.velocityDegPerSec : 0;
		}
	}

	return readPhysicsAngles(state);
}

export function readPhysicsAngles(state: PhysicsSolverState): Record<string, number> {
	const out: Record<string, number> = {};
	for (const entry of state.chains) {
		out[entry.chain.id] = entry.angleDeg;
	}
	return out;
}

export function readPhysicsSegmentAngles(
	state: PhysicsSolverState,
): Record<string, readonly [number, number, number]> {
	const out: Record<string, readonly [number, number, number]> = {};
	for (const entry of state.chains) {
		const segs = entry.segments;
		if (segs.length >= 3) {
			out[entry.chain.id] = [segs[0]!.angleDeg, segs[1]!.angleDeg, segs[2]!.angleDeg];
		} else if (segs.length === 2) {
			const a0 = segs[0]!.angleDeg;
			const a1 = segs[1]!.angleDeg;
			out[entry.chain.id] = [a0, (a0 + a1) * 0.5, a1];
		} else {
			const a0 = segs[0]?.angleDeg ?? entry.angleDeg;
			out[entry.chain.id] = [a0, a0, a0];
		}
	}
	return out;
}

export function readEyeJellyOffsets(state: PhysicsSolverState): EyeJellyOffsets {
	const toOffset = (chainId: string): readonly [number, number] => {
		const entry = state.byId.get(chainId);
		if (!entry) return [0, 0];
		const maxDeg = Math.max(1, entry.chain.maxAngleDeg);
		const ox = clamp(entry.angleDeg / maxDeg, -1, 1) * EYE_JELLY_MAX_OFFSET_PX;
		const oy = clamp(entry.angleYDeg / maxDeg, -1, 1) * (EYE_JELLY_MAX_OFFSET_PX * 0.78);
		return [ox, oy];
	};
	return {
		screenLeft: toOffset('eye_jelly_L'),
		screenRight: toOffset('eye_jelly_R'),
	};
}

export function readPhysicsFrameSnapshot(state: PhysicsSolverState): PhysicsFrameSnapshot {
	return {
		angles: readPhysicsAngles(state),
		segments: readPhysicsSegmentAngles(state),
		eyeJelly: readEyeJellyOffsets(state),
	};
}
