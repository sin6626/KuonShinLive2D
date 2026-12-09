import { MODEL_PARAM_RANGES } from './constants.ts';
import type { ModelParamId, RigManifest, RigPhysicsChain } from './types.ts';

const MAX_FRAME_DT_SEC = 1 / 30;
const FIXED_SUBSTEP_SEC = 1 / 120;
const GRAVITY_ACCEL = 9.81;
const INERTIA_GAIN_DEG_PER_SEC = 95;
const MAX_NORM_DRIVE_VEL = 25;
const ZERO_SCALE_EXTRA_DAMPING = 4;

export interface PhysicsChainState {
	readonly chain: RigPhysicsChain;
	angleDeg: number;
	velocityDegPerSec: number;
	prevDrive: number;
	initialized: boolean;
}

export interface PhysicsSolverState {
	readonly chains: readonly PhysicsChainState[];
	readonly byId: ReadonlyMap<string, PhysicsChainState>;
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

export function createPhysicsState(manifest: RigManifest): PhysicsSolverState {
	const chains: PhysicsChainState[] = manifest.physicsChains.map((chain) => ({
		chain,
		angleDeg: 0,
		velocityDegPerSec: 0,
		prevDrive: 0,
		initialized: false,
	}));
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
		entry.initialized = false;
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
	entry.velocityDegPerSec += impulseDegPerSec * scale;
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
			const { chain } = entry;
			const drive = computeNormalizedDrive(chain, params);
			if (!entry.initialized) {
				entry.prevDrive = drive;
				entry.initialized = true;
			}

			const rawDriveVel = (drive - entry.prevDrive) / clampedDt;
			const driveVel = clamp(rawDriveVel, -MAX_NORM_DRIVE_VEL, MAX_NORM_DRIVE_VEL);
			entry.prevDrive = drive;

			const driveAccel = scale > 0 ? -driveVel * INERTIA_GAIN_DEG_PER_SEC * scale : 0;
			const kEff = chain.stiffness + chain.gravity * GRAVITY_ACCEL;
			const dampingEff = scale === 0 ? chain.damping + ZERO_SCALE_EXTRA_DAMPING : chain.damping;

			let angle = Number.isFinite(entry.angleDeg) ? entry.angleDeg : 0;
			let vel = Number.isFinite(entry.velocityDegPerSec) ? entry.velocityDegPerSec : 0;

			for (let s = 0; s < steps; s += 1) {
				const accel = driveAccel - kEff * angle - dampingEff * vel;
				vel += accel * h;
				angle += vel * h;

				if (angle > chain.maxAngleDeg) {
					angle = chain.maxAngleDeg;
					if (vel > 0) vel = 0;
				} else if (angle < -chain.maxAngleDeg) {
					angle = -chain.maxAngleDeg;
					if (vel < 0) vel = 0;
				}
			}

			entry.angleDeg = Number.isFinite(angle) ? angle : 0;
			entry.velocityDegPerSec = Number.isFinite(vel) ? vel : 0;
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
