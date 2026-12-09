import type { CameraInputFrame } from './params-mixer.ts';
import type {
	CameraTrackingDeps,
	CameraTrackingErrorCode,
	CameraTrackingState,
	FaceFrameResult,
	FaceLandmarkerSource,
	FaceSourceInitOptions,
	ModelParamId,
} from './types.ts';

export const SELFIE_MIRROR_SWAP_LR = true;
export const NO_FACE_DEBOUNCE_MS = 1000;
export const DEFAULT_MEDIAPIPE_TIMEOUT_MS = 15000;
export const DEFAULT_MEDIAPIPE_WASM_ROOT = '/mediapipe/wasm';
export const DEFAULT_MEDIAPIPE_MODEL_URL = '/mediapipe/models/face_landmarker.task';

const SMOOTH_LAMBDA = 18;
const RAD_TO_DEG = 180 / Math.PI;

export interface VideoElementLike {
	srcObject: MediaProvider | null;
	muted: boolean;
	playsInline: boolean;
	readyState: number;
	videoWidth: number;
	videoHeight: number;
	play(): Promise<void>;
	pause(): void;
}

export interface MediaDevicesLike {
	enumerateDevices?: () => Promise<readonly Pick<MediaDeviceInfo, 'kind' | 'deviceId'>[]>;
	getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
}

export interface CameraTrackingInternalOptions {
	readonly deps?: CameraTrackingDeps;
	readonly wasmRoot?: string;
	readonly modelUrl?: string;
	readonly timeoutMs?: number;
	readonly createVideoElement?: () => VideoElementLike;
	readonly getMediaDevices?: () => MediaDevicesLike | undefined;
	readonly now?: () => number;
	readonly onStateChange?: (state: CameraTrackingState) => void;
}

function clamp(value: number, min: number, max: number): number {
	return value < min ? min : value > max ? max : value;
}

function normalizeColumn(x: number, y: number, z: number, fx: number, fy: number, fz: number): [number, number, number] {
	const len = Math.hypot(x, y, z);
	if (!Number.isFinite(len) || len < 1e-6) {
		return [fx, fy, fz];
	}
	return [x / len, y / len, z / len];
}

export function extractHeadEulerDeg(matrix: Float32Array): {
	readonly yawCamRightDeg: number;
	readonly pitchUpDeg: number;
	readonly rollCcwDeg: number;
} {
	if (matrix.length < 16) {
		return { yawCamRightDeg: 0, pitchUpDeg: 0, rollCcwDeg: 0 };
	}
	const [, r10] = normalizeColumn(matrix[0] ?? 1, matrix[1] ?? 0, matrix[2] ?? 0, 1, 0, 0);
	const [, r11] = normalizeColumn(matrix[4] ?? 0, matrix[5] ?? 1, matrix[6] ?? 0, 0, 1, 0);
	const [r02, r12, r22] = normalizeColumn(matrix[8] ?? 0, matrix[9] ?? 0, matrix[10] ?? 1, 0, 0, 1);

	const pitchUpDeg = Math.asin(clamp(r12, -1, 1)) * RAD_TO_DEG;
	const yawCamRightDeg = Math.atan2(r02, r22) * RAD_TO_DEG;
	const rollCcwDeg = Math.atan2(r10, r11) * RAD_TO_DEG;
	return { yawCamRightDeg, pitchUpDeg, rollCcwDeg };
}

export function mapFaceFrameToParams(frame: FaceFrameResult): Partial<Record<ModelParamId, number>> {
	const bs = frame.blendshapes;
	const read = (key: string): number => {
		const v = bs[key];
		return typeof v === 'number' && Number.isFinite(v) ? clamp(v, 0, 1) : 0;
	};

	const userBlinkL = read('eyeBlinkLeft');
	const userBlinkR = read('eyeBlinkRight');
	const userSquintL = read('eyeSquintLeft');
	const userSquintR = read('eyeSquintRight');
	const userSmileL = read('mouthSmileLeft');
	const userSmileR = read('mouthSmileRight');
	const userFrownL = read('mouthFrownLeft');
	const userFrownR = read('mouthFrownRight');
	const userBrowInner = read('browInnerUp');
	const userBrowOuterL = read('browOuterUpLeft');
	const userBrowOuterR = read('browOuterUpRight');
	const userBrowDownL = read('browDownLeft');
	const userBrowDownR = read('browDownRight');
	const userLookOutL = read('eyeLookOutLeft');
	const userLookInL = read('eyeLookInLeft');
	const userLookOutR = read('eyeLookOutRight');
	const userLookInR = read('eyeLookInRight');
	const userLookUpL = read('eyeLookUpLeft');
	const userLookUpR = read('eyeLookUpRight');
	const userLookDownL = read('eyeLookDownLeft');
	const userLookDownR = read('eyeLookDownRight');
	const jawOpen = read('jawOpen');

	const swap = SELFIE_MIRROR_SWAP_LR;
	const modelEyeLOpen = clamp(1 - (swap ? userBlinkR : userBlinkL), 0, 1);
	const modelEyeROpen = clamp(1 - (swap ? userBlinkL : userBlinkR), 0, 1);

	const userEyeSmileL = clamp(userSquintL * 0.65 + userSmileL * 0.55, 0, 1);
	const userEyeSmileR = clamp(userSquintR * 0.65 + userSmileR * 0.55, 0, 1);
	const modelEyeLSmile = swap ? userEyeSmileR : userEyeSmileL;
	const modelEyeRSmile = swap ? userEyeSmileL : userEyeSmileR;

	const userGazeX = ((userLookInL + userLookOutR) - (userLookOutL + userLookInR)) * 0.5;
	const modelEyeBallX = clamp(swap ? userGazeX : -userGazeX, -1, 1);
	const modelEyeBallY = clamp(((userLookUpL + userLookUpR) - (userLookDownL + userLookDownR)) * 0.5, -1, 1);

	const userBrowYL = clamp((userBrowInner * 0.6 + userBrowOuterL * 0.7) - userBrowDownL * 0.9, -1, 1);
	const userBrowYR = clamp((userBrowInner * 0.6 + userBrowOuterR * 0.7) - userBrowDownR * 0.9, -1, 1);
	const userBrowAngleL = clamp((userBrowInner - userBrowOuterL) * 0.8 - userBrowDownL * 0.4, -1, 1);
	const userBrowAngleR = clamp((userBrowInner - userBrowOuterR) * 0.8 - userBrowDownR * 0.4, -1, 1);
	const modelBrowLY = swap ? userBrowYR : userBrowYL;
	const modelBrowRY = swap ? userBrowYL : userBrowYR;
	const modelBrowLAngle = swap ? userBrowAngleR : userBrowAngleL;
	const modelBrowRAngle = swap ? userBrowAngleL : userBrowAngleR;

	const mouthOpenY = clamp(jawOpen, 0, 1);
	const mouthForm = clamp(((userSmileL + userSmileR) - (userFrownL + userFrownR)) * 0.5, -1, 1);

	let angleX = 0;
	let angleY = 0;
	let angleZ = 0;
	if (frame.headTransformMatrix) {
		const { yawCamRightDeg, pitchUpDeg, rollCcwDeg } = extractHeadEulerDeg(frame.headTransformMatrix);
		angleX = clamp(yawCamRightDeg * (swap ? -1 : 1), -30, 30);
		angleY = clamp(pitchUpDeg, -30, 30);
		angleZ = clamp(rollCcwDeg * (swap ? 1 : -1), -30, 30);
	}

	return {
		ParamAngleX: angleX,
		ParamAngleY: angleY,
		ParamAngleZ: angleZ,
		ParamBodyAngleX: clamp(angleX * 0.2, -10, 10),
		ParamBodyAngleZ: clamp(angleZ * 0.18, -10, 10),
		ParamEyeLOpen: modelEyeLOpen,
		ParamEyeROpen: modelEyeROpen,
		ParamEyeLSmile: modelEyeLSmile,
		ParamEyeRSmile: modelEyeRSmile,
		ParamEyeBallX: modelEyeBallX,
		ParamEyeBallY: modelEyeBallY,
		ParamMouthOpenY: mouthOpenY,
		ParamMouthForm: mouthForm,
		ParamBrowLY: modelBrowLY,
		ParamBrowRY: modelBrowRY,
		ParamBrowLAngle: modelBrowLAngle,
		ParamBrowRAngle: modelBrowRAngle,
	};
}

function classifyGetUserMediaError(err: unknown): CameraTrackingErrorCode {
	const name =
		typeof err === 'object' && err !== null && 'name' in err
			? String((err as { name: unknown }).name)
			: '';
	if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
		return 'PERMISSION_DENIED';
	}
	if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
		return 'NO_CAMERA';
	}
	return 'DEVICE_BUSY';
}

function stopMediaStream(stream: MediaStream | null): void {
	if (!stream) return;
	for (const track of stream.getTracks()) {
		try {
			track.stop();
		} catch {}
	}
}

async function createDefaultMediaPipeSource(
	options: FaceSourceInitOptions,
): Promise<FaceLandmarkerSource> {
	const visionModule = await import('@mediapipe/tasks-vision');
	if (options.signal.aborted) {
		throw new Error('aborted');
	}
	const fileset = await visionModule.FilesetResolver.forVisionTasks(options.wasmRoot);
	if (options.signal.aborted) {
		throw new Error('aborted');
	}
	const landmarker = await visionModule.FaceLandmarker.createFromOptions(fileset, {
		baseOptions: {
			modelAssetPath: options.modelUrl,
		},
		runningMode: 'VIDEO',
		outputFaceBlendshapes: true,
		outputFacialTransformationMatrixes: true,
		numFaces: 1,
	});
	if (options.signal.aborted) {
		landmarker.close();
		throw new Error('aborted');
	}

	return {
		detectForVideo(video: HTMLVideoElement, timestampMs: number): FaceFrameResult | null {
			const res = landmarker.detectForVideo(video, timestampMs);
			const categories = res.faceBlendshapes?.[0]?.categories;
			if (!categories || categories.length === 0) return null;
			const blendshapes: Record<string, number> = {};
			for (const cat of categories) {
				blendshapes[cat.categoryName] = cat.score;
			}
			const rawMatrix = res.facialTransformationMatrixes?.[0]?.data;
			const headTransformMatrix = rawMatrix ? new Float32Array(rawMatrix) : undefined;
			return headTransformMatrix ? { blendshapes, headTransformMatrix } : { blendshapes };
		},
		close(): void {
			landmarker.close();
		},
	};
}

function createBrowserVideoElement(): VideoElementLike {
	const video = document.createElement('video');
	video.muted = true;
	video.playsInline = true;
	return video;
}

export class CameraTrackingController {
	private readonly deps: CameraTrackingDeps;
	private readonly wasmRoot: string;
	private readonly modelUrl: string;
	private readonly timeoutMs: number;
	private readonly createVideoElement: () => VideoElementLike;
	private readonly getMediaDevices: () => MediaDevicesLike | undefined;
	private readonly now: () => number;
	private readonly onStateChange: ((state: CameraTrackingState) => void) | undefined;

	private state: CameraTrackingState = { phase: 'off' };
	private sessionId = 0;
	private activeStream: MediaStream | null = null;
	private activeVideo: VideoElementLike | null = null;
	private activeSource: FaceLandmarkerSource | null = null;
	private abortController: AbortController | null = null;

	private lastFaceDetectedWallMs = 0;
	private lastDetectTimestampMs = -1;
	private smoothedParams: Partial<Record<ModelParamId, number>> = {};

	constructor(options: CameraTrackingInternalOptions = {}) {
		this.deps = options.deps ?? {};
		this.wasmRoot = options.wasmRoot ?? DEFAULT_MEDIAPIPE_WASM_ROOT;
		this.modelUrl = options.modelUrl ?? DEFAULT_MEDIAPIPE_MODEL_URL;
		this.timeoutMs = options.timeoutMs ?? DEFAULT_MEDIAPIPE_TIMEOUT_MS;
		this.createVideoElement = options.createVideoElement ?? createBrowserVideoElement;
		this.getMediaDevices =
			options.getMediaDevices ??
			(() => (typeof navigator !== 'undefined' ? (navigator.mediaDevices as MediaDevicesLike | undefined) : undefined));
		this.now = options.now ?? (() => performance.now());
		this.onStateChange = options.onStateChange;
	}

	getState(): CameraTrackingState {
		return this.state;
	}

	private setState(next: CameraTrackingState): void {
		const prev = this.state;
		if (
			prev.phase === next.phase &&
			(prev.phase !== 'active' || (next.phase === 'active' && prev.faceDetected === next.faceDetected)) &&
			(prev.phase !== 'degraded' || (next.phase === 'degraded' && prev.errorCode === next.errorCode))
		) {
			return;
		}
		this.state = next;
		this.onStateChange?.(next);
	}

	clearDegraded(): void {
		if (this.state.phase === 'degraded') {
			this.setState({ phase: 'off' });
		}
	}

	private teardownResources(): void {
		if (this.abortController) {
			this.abortController.abort();
			this.abortController = null;
		}
		if (this.activeSource) {
			try {
				this.activeSource.close();
			} catch {}
			this.activeSource = null;
		}
		if (this.activeVideo) {
			try {
				this.activeVideo.pause();
				this.activeVideo.srcObject = null;
			} catch {}
			this.activeVideo = null;
		}
		stopMediaStream(this.activeStream);
		this.activeStream = null;
		this.lastDetectTimestampMs = -1;
		this.smoothedParams = {};
	}

	stop(): void {
		this.sessionId += 1;
		this.teardownResources();
		if (this.state.phase !== 'off') {
			this.setState({ phase: 'off' });
		}
	}

	private failSession(mySession: number, errorCode: CameraTrackingErrorCode): void {
		if (mySession !== this.sessionId) return;
		this.teardownResources();
		this.setState({ phase: 'degraded', errorCode });
	}

	async start(): Promise<void> {
		this.sessionId += 1;
		const mySession = this.sessionId;
		this.teardownResources();
		this.setState({ phase: 'initializing' });

		try {
			const mediaDevices = this.getMediaDevices();
			const enumerateFn =
				this.deps.enumerateDevices ??
				(mediaDevices?.enumerateDevices ? () => mediaDevices.enumerateDevices!() : undefined);
			const getUserMediaFn =
				this.deps.getUserMedia ??
				(mediaDevices?.getUserMedia ? (c: MediaStreamConstraints) => mediaDevices.getUserMedia!(c) : undefined);

			if (!enumerateFn || !getUserMediaFn) {
				this.failSession(mySession, 'INSECURE_CONTEXT');
				return;
			}

			let devices: readonly Pick<MediaDeviceInfo, 'kind' | 'deviceId'>[];
			try {
				devices = await enumerateFn();
			} catch {
				this.failSession(mySession, 'NO_CAMERA');
				return;
			}
			if (mySession !== this.sessionId) return;

			if (!devices.some((d) => d.kind === 'videoinput')) {
				this.failSession(mySession, 'NO_CAMERA');
				return;
			}

			let stream: MediaStream;
			try {
				stream = await getUserMediaFn({
					video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
					audio: false,
				});
			} catch (err) {
				this.failSession(mySession, classifyGetUserMediaError(err));
				return;
			}

			if (mySession !== this.sessionId) {
				stopMediaStream(stream);
				return;
			}
			this.activeStream = stream;

			const video = this.createVideoElement();
			video.muted = true;
			video.playsInline = true;
			video.srcObject = stream;
			try {
				await video.play();
			} catch {}
			if (mySession !== this.sessionId) {
				stopMediaStream(stream);
				return;
			}
			this.activeVideo = video;

			const abortController = new AbortController();
			this.abortController = abortController;
			const createSource = this.deps.createFaceSource ?? createDefaultMediaPipeSource;

			let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
			const timeoutPromise = new Promise<never>((_, reject) => {
				timeoutHandle = setTimeout(() => {
					abortController.abort();
					reject(new Error('MODEL_LOAD_TIMEOUT'));
				}, this.timeoutMs);
			});

			let source: FaceLandmarkerSource;
			try {
				source = await Promise.race([
					createSource({
						wasmRoot: this.wasmRoot,
						modelUrl: this.modelUrl,
						signal: abortController.signal,
					}),
					timeoutPromise,
				]);
			} catch {
				if (timeoutHandle !== null) clearTimeout(timeoutHandle);
				this.failSession(mySession, 'MODEL_LOAD_FAILED');
				return;
			}
			if (timeoutHandle !== null) clearTimeout(timeoutHandle);

			if (mySession !== this.sessionId) {
				try {
					source.close();
				} catch {}
				stopMediaStream(stream);
				return;
			}

			this.activeSource = source;
			this.lastFaceDetectedWallMs = this.now();
			this.lastDetectTimestampMs = -1;
			this.smoothedParams = {};
			this.setState({ phase: 'active', faceDetected: true });
		} catch {
			this.failSession(mySession, 'MODEL_LOAD_FAILED');
		}
	}

	tick(dtSec: number): CameraInputFrame {
		if (this.state.phase !== 'active' || !this.activeSource || !this.activeVideo) {
			return { active: false, faceDetected: false, params: {} };
		}

		const nowMs = this.now();
		let detected: FaceFrameResult | null = null;

		if (this.activeVideo.readyState >= 2 && this.activeVideo.videoWidth > 0) {
			const ts = Math.max(nowMs, this.lastDetectTimestampMs + 1);
			this.lastDetectTimestampMs = ts;
			try {
				detected = this.activeSource.detectForVideo(this.activeVideo as HTMLVideoElement, ts);
			} catch {
				detected = null;
			}
		}

		if (detected) {
			this.lastFaceDetectedWallMs = nowMs;
			if (!this.state.faceDetected) {
				this.setState({ phase: 'active', faceDetected: true });
			}
			const target = mapFaceFrameToParams(detected);
			const alpha = dtSec > 0 ? 1 - Math.exp(-SMOOTH_LAMBDA * dtSec) : 1;
			for (const [k, v] of Object.entries(target) as [ModelParamId, number][]) {
				const prev = this.smoothedParams[k];
				this.smoothedParams[k] = prev === undefined ? v : prev + (v - prev) * alpha;
			}
			return { active: true, faceDetected: true, params: { ...this.smoothedParams } };
		}

		const sinceLastMs = nowMs - this.lastFaceDetectedWallMs;
		if (sinceLastMs >= NO_FACE_DEBOUNCE_MS) {
			if (this.state.faceDetected) {
				this.setState({ phase: 'active', faceDetected: false });
			}
			const decay = dtSec > 0 ? Math.exp(-8 * dtSec) : 0;
			for (const key of Object.keys(this.smoothedParams) as ModelParamId[]) {
				const cur = this.smoothedParams[key] ?? 0;
				const neutral = key === 'ParamEyeLOpen' || key === 'ParamEyeROpen' ? 1 : 0;
				this.smoothedParams[key] = neutral + (cur - neutral) * decay;
			}
			return { active: true, faceDetected: false, params: { ...this.smoothedParams } };
		}

		return { active: true, faceDetected: this.state.faceDetected, params: { ...this.smoothedParams } };
	}
}
