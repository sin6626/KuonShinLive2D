import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
	CameraTrackingController,
	extractHeadEulerDeg,
	mapFaceFrameToParams,
	NO_FACE_DEBOUNCE_MS,
	SELFIE_MIRROR_SWAP_LR,
	type VideoElementLike,
} from '../camera-tracking.ts';
import {
	createDefaultParams,
	createRigMeshTemplates,
	evaluateRigMeshes,
} from '../deformer.ts';
import { validateRigManifest } from '../rig-validator.ts';
import type { CameraTrackingState, FaceFrameResult } from '../types.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const RIG_PATH = path.join(REPO_ROOT, 'assets/rig/shin.rig.json');
const FIXTURE_PATH = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'../__fixtures__/arkit52-sample.json',
);

function makeColumnMajorHeadMatrix(
	yawCamRightDeg: number,
	pitchUpDeg: number,
	rollCcwDeg: number,
	scale = 1,
): Float32Array {
	const psi = (yawCamRightDeg * Math.PI) / 180;
	const phi = (-pitchUpDeg * Math.PI) / 180;
	const theta = (rollCcwDeg * Math.PI) / 180;

	const cy = Math.cos(psi);
	const sy = Math.sin(psi);
	const cx = Math.cos(phi);
	const sx = Math.sin(phi);
	const cz = Math.cos(theta);
	const sz = Math.sin(theta);

	const r00 = cy * cz + sy * sx * sz;
	const r10 = cx * sz;
	const r20 = -sy * cz + cy * sx * sz;

	const r01 = -cy * sz + sy * sx * cz;
	const r11 = cx * cz;
	const r21 = sy * sz + cy * sx * cz;

	const r02 = sy * cx;
	const r12 = -sx;
	const r22 = cy * cx;

	return new Float32Array([
		r00 * scale, r10 * scale, r20 * scale, 0,
		r01 * scale, r11 * scale, r21 * scale, 0,
		r02 * scale, r12 * scale, r22 * scale, 0,
		0, 0, 0, 1,
	]);
}

function meanCoord(positions: Float32Array, offset: 0 | 1): number {
	let sum = 0;
	const n = positions.length / 2;
	for (let i = offset; i < positions.length; i += 2) {
		sum += positions[i] ?? 0;
	}
	return sum / n;
}

interface FixtureFile {
	readonly frames: readonly {
		readonly name: string;
		readonly blendshapes: Readonly<Record<string, number>>;
		readonly headTransformMatrix: readonly number[];
	}[];
}

function makeFakeTrack(): {
	track: MediaStreamTrack;
	getReadyState: () => 'live' | 'ended';
	stopSpy: ReturnType<typeof vi.fn>;
} {
	let readyState: 'live' | 'ended' = 'live';
	const stopSpy = vi.fn(() => {
		readyState = 'ended';
	});
	const track = {
		get readyState() {
			return readyState;
		},
		stop: stopSpy,
	} as unknown as MediaStreamTrack;
	return { track, getReadyState: () => readyState, stopSpy };
}

function makeFakeStream(track: MediaStreamTrack): MediaStream {
	return {
		getTracks: () => [track],
	} as unknown as MediaStream;
}

function makeFakeVideo(readyState = 4, width = 640, height = 480): VideoElementLike {
	return {
		srcObject: null,
		muted: true,
		playsInline: true,
		readyState,
		videoWidth: width,
		videoHeight: height,
		async play() {},
		pause() {},
	};
}

describe('CameraTrackingController & ARKit 52 mapping', () => {
	it('maps AC-18a ARKit 52 fixture according to selfie-mirror truth table without touching ParamEyeStarScale', () => {
		expect(SELFIE_MIRROR_SWAP_LR).toBe(true);
		const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf-8')) as FixtureFile;
		const byName = new Map(fixture.frames.map((f) => [f.name, f]));

		const mapByName = (name: string) => {
			const f = byName.get(name)!;
			return mapFaceFrameToParams({
				blendshapes: f.blendshapes,
				headTransformMatrix: new Float32Array(f.headTransformMatrix),
			});
		};

		const turnLeft = mapByName('user_turn_left_20deg');
		expect(turnLeft.ParamAngleX).toBeCloseTo(-20, 1);
		expect(turnLeft.ParamAngleY).toBeCloseTo(0, 2);
		expect(turnLeft.ParamAngleZ).toBeCloseTo(0, 2);
		expect(turnLeft.ParamBodyAngleX).toBeLessThan(0);

		const pitchUp = mapByName('user_pitch_up_15deg');
		expect(pitchUp.ParamAngleY).toBeCloseTo(15, 1);
		expect(pitchUp.ParamAngleX).toBeCloseTo(0, 2);
		expect(pitchUp.ParamAngleZ).toBeCloseTo(0, 2);

		const pitchDown = mapByName('user_pitch_down_12deg');
		expect(pitchDown.ParamAngleY).toBeCloseTo(-12, 1);
		expect(pitchDown.ParamAngleX).toBeCloseTo(0, 2);
		expect(pitchDown.ParamAngleZ).toBeCloseTo(0, 2);

		const rollLeftShoulder = mapByName('user_roll_left_shoulder_15deg');
		expect(rollLeftShoulder.ParamAngleZ).toBeCloseTo(-15, 1);
		expect(rollLeftShoulder.ParamAngleX).toBeCloseTo(0, 2);
		expect(rollLeftShoulder.ParamAngleY).toBeCloseTo(0, 2);

		const rollRightShoulder = mapByName('user_roll_right_shoulder_15deg');
		expect(rollRightShoulder.ParamAngleZ).toBeCloseTo(15, 1);

		const winkLeft = mapByName('user_wink_left');
		expect(winkLeft.ParamEyeROpen).toBeLessThan(0.15);
		expect(winkLeft.ParamEyeLOpen).toBeGreaterThan(0.9);

		const winkRight = mapByName('user_wink_right');
		expect(winkRight.ParamEyeLOpen).toBeLessThan(0.15);
		expect(winkRight.ParamEyeROpen).toBeGreaterThan(0.9);

		const mouthSmile = mapByName('user_mouth_open_smile_gaze_left');
		expect(mouthSmile.ParamMouthOpenY).toBeCloseTo(0.82, 2);
		expect(mouthSmile.ParamMouthForm).toBeGreaterThan(0.6);
		expect(mouthSmile.ParamEyeBallX).toBeLessThan(-0.7);
		expect(mouthSmile.ParamBrowLY).toBeGreaterThan(0.4);
		expect(mouthSmile.ParamEyeStarScale).toBeUndefined();
	});

	it('decomposes scaled and combined 3-axis 4x4 matrices without cross-axis coupling and matches deformer geometry', () => {
		const unitCombined = makeColumnMajorHeadMatrix(22, 14, -16, 1.0);
		const scaledCombined = makeColumnMajorHeadMatrix(22, 14, -16, 1.8);

		const unitEuler = extractHeadEulerDeg(unitCombined);
		const scaledEuler = extractHeadEulerDeg(scaledCombined);
		expect(unitEuler.yawCamRightDeg).toBeCloseTo(22, 3);
		expect(unitEuler.pitchUpDeg).toBeCloseTo(14, 3);
		expect(unitEuler.rollCcwDeg).toBeCloseTo(-16, 3);
		expect(scaledEuler.yawCamRightDeg).toBeCloseTo(22, 3);
		expect(scaledEuler.pitchUpDeg).toBeCloseTo(14, 3);
		expect(scaledEuler.rollCcwDeg).toBeCloseTo(-16, 3);

		const mapped = mapFaceFrameToParams({ blendshapes: {}, headTransformMatrix: scaledCombined });
		expect(mapped.ParamAngleX).toBeCloseTo(-22, 2);
		expect(mapped.ParamAngleY).toBeCloseTo(14, 2);
		expect(mapped.ParamAngleZ).toBeCloseTo(-16, 2);

		const zeroDeg = extractHeadEulerDeg(new Float32Array(16));
		expect(Number.isFinite(zeroDeg.yawCamRightDeg)).toBe(true);
		expect(Number.isFinite(zeroDeg.pitchUpDeg)).toBe(true);
		expect(Number.isFinite(zeroDeg.rollCcwDeg)).toBe(true);

		const rigValidation = validateRigManifest(JSON.parse(fs.readFileSync(RIG_PATH, 'utf-8')));
		if (!rigValidation.ok) throw new Error('real rig invalid');
		const templates = createRigMeshTemplates(rigValidation.manifest);
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const restBangsX = meanCoord(restFrame.byId.get('hair_bangs')!.positions, 0);
		const restBangsY = meanCoord(restFrame.byId.get('hair_bangs')!.positions, 1);
		const restAhogeX = meanCoord(restFrame.byId.get('ahoge')!.positions, 0);

		const yawMapped = mapFaceFrameToParams({
			blendshapes: {},
			headTransformMatrix: makeColumnMajorHeadMatrix(20, 0, 0, 1.5),
		});
		const yawFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ...yawMapped });
		expect(meanCoord(yawFrame.byId.get('hair_bangs')!.positions, 0)).toBeLessThan(restBangsX);

		const pitchMapped = mapFaceFrameToParams({
			blendshapes: {},
			headTransformMatrix: makeColumnMajorHeadMatrix(0, 15, 0, 1.5),
		});
		const pitchFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ...pitchMapped });
		expect(meanCoord(pitchFrame.byId.get('hair_bangs')!.positions, 1)).toBeLessThan(restBangsY);

		const rollLeftMapped = mapFaceFrameToParams({
			blendshapes: {},
			headTransformMatrix: makeColumnMajorHeadMatrix(0, 0, -15, 1.5),
		});
		const rollLeftFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ...rollLeftMapped });
		expect(meanCoord(rollLeftFrame.byId.get('ahoge')!.positions, 0)).toBeLessThan(restAhogeX);

		const rollRightMapped = mapFaceFrameToParams({
			blendshapes: {},
			headTransformMatrix: makeColumnMajorHeadMatrix(0, 0, 15, 1.5),
		});
		const rollRightFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ...rollRightMapped });
		expect(meanCoord(rollRightFrame.byId.get('ahoge')!.positions, 0)).toBeGreaterThan(restAhogeX);
	});

	it('covers all 5 error codes with strict initialization order and never rejects start()', async () => {
		const insecure = new CameraTrackingController({
			getMediaDevices: () => undefined,
			createVideoElement: () => makeFakeVideo(),
		});
		await expect(insecure.start()).resolves.toBeUndefined();
		expect(insecure.getState()).toEqual({ phase: 'degraded', errorCode: 'INSECURE_CONTEXT' });

		const getUserMediaNoCam = vi.fn();
		const createFaceNoCam = vi.fn();
		const noCam = new CameraTrackingController({
			deps: {
				enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'mic-1' }],
				getUserMedia: getUserMediaNoCam,
				createFaceSource: createFaceNoCam,
			},
			createVideoElement: () => makeFakeVideo(),
		});
		await noCam.start();
		expect(noCam.getState()).toEqual({ phase: 'degraded', errorCode: 'NO_CAMERA' });
		expect(getUserMediaNoCam).not.toHaveBeenCalled();
		expect(createFaceNoCam).not.toHaveBeenCalled();

		const denied = new CameraTrackingController({
			deps: {
				enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'cam-1' }],
				getUserMedia: async () => {
					const e = new Error('denied');
					e.name = 'NotAllowedError';
					throw e;
				},
				createFaceSource: createFaceNoCam,
			},
			createVideoElement: () => makeFakeVideo(),
		});
		await denied.start();
		expect(denied.getState()).toEqual({ phase: 'degraded', errorCode: 'PERMISSION_DENIED' });
		expect(createFaceNoCam).not.toHaveBeenCalled();

		const busy = new CameraTrackingController({
			deps: {
				enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'cam-1' }],
				getUserMedia: async () => {
					const e = new Error('busy');
					e.name = 'NotReadableError';
					throw e;
				},
			},
			createVideoElement: () => makeFakeVideo(),
		});
		await busy.start();
		expect(busy.getState()).toEqual({ phase: 'degraded', errorCode: 'DEVICE_BUSY' });

		const { track, getReadyState } = makeFakeTrack();
		const timeoutCtrl = new CameraTrackingController({
			timeoutMs: 25,
			deps: {
				enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'cam-1' }],
				getUserMedia: async () => makeFakeStream(track),
				createFaceSource: ({ signal }) =>
					new Promise((_resolve, reject) => {
						signal.addEventListener('abort', () => reject(new Error('aborted')));
					}),
			},
			createVideoElement: () => makeFakeVideo(),
		});
		await timeoutCtrl.start();
		expect(timeoutCtrl.getState()).toEqual({ phase: 'degraded', errorCode: 'MODEL_LOAD_FAILED' });
		expect(getReadyState()).toBe('ended');
	});

	it('stops late-arriving streams and sources when cancelled mid-initialization', async () => {
		const { track, getReadyState } = makeFakeTrack();
		let resolveStream!: (stream: MediaStream) => void;
		let markGetUserMediaCalled!: () => void;
		const getUserMediaCalled = new Promise<void>((r) => {
			markGetUserMediaCalled = r;
		});
		const streamPromise = new Promise<MediaStream>((resolve) => {
			resolveStream = resolve;
		});
		const createFaceSource = vi.fn();

		const ctrl = new CameraTrackingController({
			deps: {
				enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'cam-1' }],
				getUserMedia: () => {
					markGetUserMediaCalled();
					return streamPromise;
				},
				createFaceSource,
			},
			createVideoElement: () => makeFakeVideo(),
		});

		const startPromise = ctrl.start();
		await getUserMediaCalled;
		expect(ctrl.getState()).toEqual({ phase: 'initializing' });
		ctrl.stop();
		expect(ctrl.getState()).toEqual({ phase: 'off' });

		resolveStream(makeFakeStream(track));
		await startPromise;

		expect(getReadyState()).toBe('ended');
		expect(createFaceSource).not.toHaveBeenCalled();
		expect(ctrl.getState()).toEqual({ phase: 'off' });

		const { track: track2, getReadyState: getReadyState2 } = makeFakeTrack();
		const lateCloseSpy = vi.fn();
		let resolveSource!: (src: { detectForVideo: () => null; close: () => void }) => void;
		let markCreateSourceCalled!: () => void;
		const createSourceCalled = new Promise<void>((r) => {
			markCreateSourceCalled = r;
		});
		const ctrl2 = new CameraTrackingController({
			deps: {
				enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'cam-1' }],
				getUserMedia: async () => makeFakeStream(track2),
				createFaceSource: () => {
					markCreateSourceCalled();
					return new Promise((resolve) => {
						resolveSource = resolve;
					});
				},
			},
			createVideoElement: () => makeFakeVideo(),
		});
		const p2 = ctrl2.start();
		await createSourceCalled;
		ctrl2.stop();
		resolveSource({ detectForVideo: () => null, close: lateCloseSpy });
		await p2;
		expect(getReadyState2()).toBe('ended');
		expect(lateCloseSpy).toHaveBeenCalledTimes(1);
		expect(ctrl2.getState()).toEqual({ phase: 'off' });
	});

	it('tracks wall-clock 1000ms no-face debounce on static frames, eases back to neutral, and ends tracks on stop (AC-18b)', async () => {
		let nowMs = 1000;
		const { track, getReadyState } = makeFakeTrack();
		const closeSpy = vi.fn();
		let nextResult: FaceFrameResult | null = {
			blendshapes: { jawOpen: 0.7, eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 },
			headTransformMatrix: new Float32Array([
				0.9396926, 0, -0.3420201, 0,
				0, 1, 0, 0,
				0.3420201, 0, 0.9396926, 0,
				0, 0, 0, 1,
			]),
		};

		const states: CameraTrackingState[] = [];
		const ctrl = new CameraTrackingController({
			now: () => nowMs,
			onStateChange: (s) => states.push(s),
			createVideoElement: () => makeFakeVideo(4, 640, 480),
			deps: {
				enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'cam-1' }],
				getUserMedia: async () => makeFakeStream(track),
				createFaceSource: async () => ({
					detectForVideo: () => nextResult,
					close: closeSpy,
				}),
			},
		});

		await ctrl.start();
		expect(ctrl.getState()).toEqual({ phase: 'active', faceDetected: true });

		const f1 = ctrl.tick(1 / 60);
		expect(f1.active).toBe(true);
		expect(f1.faceDetected).toBe(true);
		expect(f1.params.ParamAngleX).toBeLessThan(-10);

		nextResult = null;
		nowMs += 900;
		const beforeDebounce = ctrl.tick(1 / 60);
		expect(beforeDebounce.faceDetected).toBe(true);

		nowMs += NO_FACE_DEBOUNCE_MS - 900;
		const afterDebounce = ctrl.tick(0.2);
		expect(afterDebounce.faceDetected).toBe(false);
		expect(ctrl.getState()).toEqual({ phase: 'active', faceDetected: false });
		expect(Math.abs(afterDebounce.params.ParamAngleX ?? 99)).toBeLessThan(
			Math.abs(f1.params.ParamAngleX ?? 0),
		);

		ctrl.stop();
		expect(getReadyState()).toBe('ended');
		expect(closeSpy).toHaveBeenCalledTimes(1);
		expect(ctrl.getState()).toEqual({ phase: 'off' });
		expect(ctrl.tick(1 / 60).active).toBe(false);
		expect(states.some((s) => s.phase === 'active' && !s.faceDetected)).toBe(true);
	});
});
