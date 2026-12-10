import { CameraController } from './camera.ts';
import {
	CameraTrackingController,
	DEFAULT_MEDIAPIPE_MODEL_URL,
	DEFAULT_MEDIAPIPE_TIMEOUT_MS,
	DEFAULT_MEDIAPIPE_WASM_ROOT,
} from './camera-tracking.ts';
import { LIVE_PARAM_ORDER, MODEL_PARAM_RANGES, PARAM_METADATA } from './constants.ts';
import {
	createDefaultParams,
	evaluateRigMeshes,
	type EvaluatedRigFrame,
	type RigMeshTemplates,
} from './deformer.ts';
import { getHitAreaCenter, hitTestAreas, PointerGestureTracker } from './hit-test.ts';
import { ParamsMixer } from './params-mixer.ts';
import {
	createPhysicsState,
	injectPhysicsImpulse,
	readPhysicsAngles,
	readPhysicsFrameSnapshot,
	stepPhysics,
	type PhysicsSolverState,
} from './physics.ts';
import { WebGL2RigRenderer, type IrisMaskSampleResult } from './renderer.ts';
import { createSeededRng, resolveSeedFromUrl } from './seeded-rng.ts';
import type {
	CameraPreset,
	CameraTrackingDeps,
	CameraTrackingErrorCode,
	CameraTrackingState,
	ControllableParamId,
	CreateEngineOptions,
	EngineLoadState,
	EngineStats,
	EngineUiState,
	ExpressionId,
	FaceFrameResult,
	FaceLandmarkerSource,
	FaceSourceInitOptions,
	InputMode,
	Live2DEngine,
	ModelParamId,
	ParamGroupId,
	ParamMetadata,
	RigManifest,
	ViewportInset,
} from './types.ts';

export { LIVE_PARAM_ORDER, PARAM_METADATA };
export type {
	CameraPreset,
	CameraTrackingDeps,
	CameraTrackingErrorCode,
	CameraTrackingState,
	ControllableParamId,
	CreateEngineOptions,
	EngineLoadState,
	EngineStats,
	EngineUiState,
	ExpressionId,
	FaceFrameResult,
	FaceLandmarkerSource,
	FaceSourceInitOptions,
	InputMode,
	IrisMaskSampleResult,
	Live2DEngine,
	ModelParamId,
	ParamGroupId,
	ParamMetadata,
	ViewportInset,
};

export interface ClientPoint {
	readonly x: number;
	readonly y: number;
}

export interface EngineDebugBridge {
	sampleIrisMask(): IrisMaskSampleResult;
	readPhysicsAngles(): Record<string, number>;
	hitAreaClientPoint(id: string): ClientPoint | null;
}

export interface KuonShinEngineHandle {
	readonly engine: Live2DEngine;
	readonly createLive2DEngine: typeof createLive2DEngine;
	readonly debug: EngineDebugBridge;
}

declare global {
	interface Window {
		__KUON_SHIN_ENGINE__?: KuonShinEngineHandle;
	}
}

const DEFAULT_RIG_URL = '/assets/rig/shin.rig.json';
const WHEEL_ZOOM_SENSITIVITY = 0.0012;

let activePrimaryInstance: Live2DEngineImpl | null = null;

function clamp(value: number, min: number, max: number): number {
	return value < min ? min : value > max ? max : value;
}

export function normalizePointerToStage(
	clientX: number,
	clientY: number,
	viewportWidth: number,
	viewportHeight: number,
	inset: ViewportInset,
): readonly [number, number] {
	const insetRight = Math.max(0, Number.isFinite(inset.right) ? (inset.right ?? 0) : 0);
	const insetBottom = Math.max(0, Number.isFinite(inset.bottom) ? (inset.bottom ?? 0) : 0);
	const visibleW = Math.max(1, viewportWidth - insetRight);
	const visibleH = Math.max(1, viewportHeight - insetBottom);
	const normX = clamp((clientX / visibleW) * 2 - 1, -1, 1);
	const normY = clamp(1 - (clientY / visibleH) * 2, -1, 1);
	return [normX, normY];
}

function nowMs(): number {
	return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function readDebugIrisMaskFromUrl(): boolean {
	if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
		return false;
	}
	return new URLSearchParams(window.location.search).get('debugIrisMask') === '1';
}

function isLoadEqual(a: EngineLoadState, b: EngineLoadState): boolean {
	if (a.status !== b.status) return false;
	if (a.status === 'error' && b.status === 'error') {
		return a.message === b.message && a.retryable === b.retryable;
	}
	return true;
}

function isCameraTrackingEqual(a: CameraTrackingState, b: CameraTrackingState): boolean {
	if (a.phase !== b.phase) return false;
	if (a.phase === 'active' && b.phase === 'active') {
		return a.faceDetected === b.faceDetected;
	}
	if (a.phase === 'degraded' && b.phase === 'degraded') {
		return a.errorCode === b.errorCode;
	}
	return true;
}

function isLockedSetEqual(
	a: ReadonlySet<ControllableParamId>,
	b: ReadonlySet<ControllableParamId>,
): boolean {
	if (a.size !== b.size) return false;
	for (const id of a) {
		if (!b.has(id)) return false;
	}
	return true;
}

class Live2DEngineImpl implements Live2DEngine {
	private readonly rigUrl: string;
	private readonly resolvedSeed: string | null;
	private readonly renderer = new WebGL2RigRenderer();
	private readonly cameraTracking: CameraTrackingController;
	private readonly gesture = new PointerGestureTracker();
	private readonly listeners = new Set<() => void>();

	private canvas: HTMLCanvasElement | null = null;
	private manifest: RigManifest | null = null;
	private templates: RigMeshTemplates | null = null;
	private camera: CameraController | null = null;
	private physics: PhysicsSolverState | null = null;
	private mixer: ParamsMixer | null = null;
	private lastEvaluatedFrame: EvaluatedRigFrame | null = null;

	private loadState: EngineLoadState = { status: 'loading' };
	private debugIrisMask: boolean;
	private pendingInset: ViewportInset = {};
	private pendingCameraPreset: CameraPreset = 'bust';
	private pendingPointerTarget: readonly [number, number] | null = null;
	private lastPointerClient: readonly [number, number] | null = null;

	private preLoadInputMode: InputMode = 'pointer';
	private preLoadPreCameraMode: Exclude<InputMode, 'camera'> = 'pointer';
	private preLoadExpression: ExpressionId = 'calm_truth';
	private preLoadGlasses = false;
	private preLoadPhysicsScale = 1.0;
	private readonly preLoadLocked = new Map<ControllableParamId, number>();
	private readonly fallbackParams: Record<ModelParamId, number> = createDefaultParams();

	private uiState: EngineUiState;
	private rafId: number | null = null;
	private lastFrameMs = 0;
	private breezeElapsedSec = 0;
	private loadGeneration = 0;
	private inFlightLoad: Promise<void> | null = null;
	private cameraToggleSeq = 0;
	private domListenersBound = false;
	private destroyed = false;

	readonly debugBridge: EngineDebugBridge;

	constructor(options: CreateEngineOptions = {}) {
		this.rigUrl = options.rigUrl ?? DEFAULT_RIG_URL;
		this.resolvedSeed = resolveSeedFromUrl(options.seed);
		this.debugIrisMask = readDebugIrisMaskFromUrl();

		this.cameraTracking = new CameraTrackingController({
			deps: options.cameraDeps,
			wasmRoot: options.mediapipeWasmRoot ?? DEFAULT_MEDIAPIPE_WASM_ROOT,
			modelUrl: options.mediapipeModelUrl ?? DEFAULT_MEDIAPIPE_MODEL_URL,
			timeoutMs: options.mediapipeTimeoutMs ?? DEFAULT_MEDIAPIPE_TIMEOUT_MS,
			onStateChange: (nextState) => {
				if (nextState.phase === 'degraded') {
					if (this.mixer) {
						this.mixer.exitCameraModeToPrevious();
					} else if (this.preLoadInputMode === 'camera') {
						this.preLoadInputMode = this.preLoadPreCameraMode;
					}
				}
				this.reconcileUiState();
			},
		});

		this.uiState = this.buildUiStateSnapshot(new Set<ControllableParamId>());

		this.debugBridge = {
			sampleIrisMask: () => this.sampleIrisMaskSync(),
			readPhysicsAngles: () => (this.physics ? readPhysicsAngles(this.physics) : {}),
			hitAreaClientPoint: (id: string) => this.resolveHitAreaClientPoint(id),
		};
	}

	private updatePointerFromClient(clientX: number, clientY: number): void {
		if (typeof window === 'undefined') return;
		const [normX, normY] = normalizePointerToStage(
			clientX,
			clientY,
			window.innerWidth,
			window.innerHeight,
			this.pendingInset,
		);
		this.pendingPointerTarget = [normX, normY];
		this.mixer?.setPointerTarget(normX, normY);
	}

	private readonly onWindowPointerMove = (event: PointerEvent): void => {
		this.lastPointerClient = [event.clientX, event.clientY];
		this.updatePointerFromClient(event.clientX, event.clientY);
	};

	private readonly onPointerLeaveWindow = (): void => {
		this.lastPointerClient = null;
		this.mixer?.notifyPointerLeave(nowMs());
	};

	private readonly onWindowBlur = (): void => {
		this.lastPointerClient = null;
		this.gesture.cancel();
		this.mixer?.notifyPointerLeave(nowMs());
	};

	private readonly onCanvasPointerDown = (event: PointerEvent): void => {
		if (!this.canvas) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		this.gesture.begin(event.pointerId, event.clientX, event.clientY, event.timeStamp);
		try {
			this.canvas.setPointerCapture?.(event.pointerId);
		} catch {}
	};

	private readonly onCanvasPointerMove = (event: PointerEvent): void => {
		if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
			this.gesture.cancel(event.pointerId);
			return;
		}
		const outcome = this.gesture.move(event.pointerId, event.clientX, event.clientY);
		if (!outcome.dragging || !this.camera) return;
		const { width, height } = this.renderer.getViewportCssSize();
		this.camera.panByScreenDelta(outcome.deltaX, outcome.deltaY, width, height, nowMs());
	};

	private readonly onCanvasPointerUp = (event: PointerEvent): void => {
		const outcome = this.gesture.end(event.pointerId, event.clientX, event.clientY, event.timeStamp);
		if (this.canvas) {
			try {
				if (this.canvas.hasPointerCapture?.(event.pointerId)) {
					this.canvas.releasePointerCapture?.(event.pointerId);
				}
			} catch {}
		}
		if (outcome !== 'click' || !this.canvas || !this.camera || !this.manifest || !this.mixer) {
			return;
		}
		const frame = this.ensureEvaluatedFrame();
		if (!frame) return;

		const rect = this.canvas.getBoundingClientRect();
		const cssX = event.clientX - rect.left;
		const cssY = event.clientY - rect.top;
		const { width, height } = this.renderer.getViewportCssSize();
		const [lx, ly] = this.camera.screenToLogical(cssX, cssY, width, height);
		const hitId = hitTestAreas(frame, this.manifest.hitAreas, lx, ly);
		if (hitId) {
			this.mixer.triggerHitReaction(hitId);
			this.flushMixerImpulses();
		}
	};

	private readonly onCanvasPointerCancel = (event: PointerEvent): void => {
		this.gesture.cancel(event.pointerId);
	};

	private readonly onCanvasLostPointerCapture = (event: PointerEvent): void => {
		this.gesture.cancel(event.pointerId);
	};

	private readonly onCanvasWheel = (event: WheelEvent): void => {
		event.preventDefault();
		if (!this.camera) return;
		const factor = Math.exp(-event.deltaY * WHEEL_ZOOM_SENSITIVITY);
		this.camera.zoomByFactor(factor, nowMs());
	};

	private readonly onAnimationFrame = (frameNowMs: number): void => {
		this.rafId = null;
		if (this.destroyed) return;

		const dtSec = this.lastFrameMs > 0 ? Math.max(0, (frameNowMs - this.lastFrameMs) / 1000) : 0;
		this.lastFrameMs = frameNowMs;

		this.stepAndRender(frameNowMs, dtSec);
		this.scheduleNextFrame();
	};

	private bindDomListeners(canvas: HTMLCanvasElement): void {
		if (this.domListenersBound) return;
		if (typeof window !== 'undefined') {
			window.addEventListener('pointermove', this.onWindowPointerMove, { passive: true });
			window.addEventListener('blur', this.onWindowBlur);
		}
		if (typeof document !== 'undefined' && document.documentElement) {
			document.documentElement.addEventListener('pointerleave', this.onPointerLeaveWindow);
		}
		canvas.addEventListener('pointerdown', this.onCanvasPointerDown);
		canvas.addEventListener('pointermove', this.onCanvasPointerMove);
		canvas.addEventListener('pointerup', this.onCanvasPointerUp);
		canvas.addEventListener('pointercancel', this.onCanvasPointerCancel);
		canvas.addEventListener('lostpointercapture', this.onCanvasLostPointerCapture);
		canvas.addEventListener('wheel', this.onCanvasWheel, { passive: false });
		this.domListenersBound = true;
	}

	private unbindDomListeners(): void {
		if (!this.domListenersBound) return;
		if (typeof window !== 'undefined') {
			window.removeEventListener('pointermove', this.onWindowPointerMove);
			window.removeEventListener('blur', this.onWindowBlur);
		}
		if (typeof document !== 'undefined' && document.documentElement) {
			document.documentElement.removeEventListener('pointerleave', this.onPointerLeaveWindow);
		}
		if (this.canvas) {
			this.canvas.removeEventListener('pointerdown', this.onCanvasPointerDown);
			this.canvas.removeEventListener('pointermove', this.onCanvasPointerMove);
			this.canvas.removeEventListener('pointerup', this.onCanvasPointerUp);
			this.canvas.removeEventListener('pointercancel', this.onCanvasPointerCancel);
			this.canvas.removeEventListener('lostpointercapture', this.onCanvasLostPointerCapture);
			this.canvas.removeEventListener('wheel', this.onCanvasWheel);
		}
		this.gesture.cancel();
		this.domListenersBound = false;
	}

	private stopLoop(): void {
		if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(this.rafId);
		}
		this.rafId = null;
		this.lastFrameMs = 0;
	}

	private scheduleNextFrame(): void {
		if (this.destroyed || this.rafId !== null || typeof requestAnimationFrame !== 'function') {
			return;
		}
		this.rafId = requestAnimationFrame(this.onAnimationFrame);
	}

	private buildUiStateSnapshot(lockedParams: ReadonlySet<ControllableParamId>): EngineUiState {
		return {
			load: this.loadState,
			inputMode: this.mixer ? this.mixer.getInputMode() : this.preLoadInputMode,
			expression: this.mixer ? this.mixer.getExpression() : this.preLoadExpression,
			glassesVisible: this.mixer ? this.mixer.getGlassesVisible() : this.preLoadGlasses,
			cameraPreset: this.camera ? this.camera.getPreset() : this.pendingCameraPreset,
			physicsScale: this.mixer ? this.mixer.getPhysicsScale() : this.preLoadPhysicsScale,
			lockedParams,
			cameraTracking: this.cameraTracking.getState(),
			debugIrisMask: this.debugIrisMask,
		};
	}

	private reconcileUiState(): void {
		if (this.destroyed) return;
		const prev = this.uiState;
		const nextLockedCandidate = this.mixer
			? this.mixer.getLockedParamIds()
			: new Set<ControllableParamId>(this.preLoadLocked.keys());
		const lockedChanged = !isLockedSetEqual(prev.lockedParams, nextLockedCandidate);
		const lockedParams = lockedChanged ? nextLockedCandidate : prev.lockedParams;

		const candidate = this.buildUiStateSnapshot(lockedParams);
		if (
			!lockedChanged &&
			isLoadEqual(prev.load, candidate.load) &&
			prev.inputMode === candidate.inputMode &&
			prev.expression === candidate.expression &&
			prev.glassesVisible === candidate.glassesVisible &&
			prev.cameraPreset === candidate.cameraPreset &&
			prev.physicsScale === candidate.physicsScale &&
			isCameraTrackingEqual(prev.cameraTracking, candidate.cameraTracking) &&
			prev.debugIrisMask === candidate.debugIrisMask
		) {
			return;
		}

		this.uiState = candidate;
		for (const listener of [...this.listeners]) {
			listener();
		}
	}

	private flushMixerImpulses(): void {
		if (!this.mixer || !this.physics) return;
		const impulses = this.mixer.consumePendingImpulses();
		if (impulses.length === 0) return;
		const scale = this.mixer.getPhysicsScale();
		for (const imp of impulses) {
			injectPhysicsImpulse(this.physics, imp.chainId, imp.impulseDegPerSec, scale);
		}
	}

	private ensureEvaluatedFrame(): EvaluatedRigFrame | null {
		if (!this.templates || !this.mixer) return null;
		const snapshot = this.physics ? readPhysicsFrameSnapshot(this.physics) : undefined;
		const angles = snapshot ? snapshot.angles : {};
		const frame = evaluateRigMeshes(
			this.templates,
			this.mixer.getCurrentParams(),
			angles,
			snapshot,
			{
				breezeTimeSec: this.breezeElapsedSec,
				physicsScale: this.mixer.getPhysicsScale(),
			},
		);
		this.lastEvaluatedFrame = frame;
		return frame;
	}

	private stepAndRender(frameNowMs: number, dtSec: number): void {
		if (!this.templates || !this.camera || !this.physics || !this.mixer) return;

		if (Number.isFinite(dtSec) && dtSec > 0) {
			this.breezeElapsedSec += Math.min(dtSec, 0.1);
		}
		const cameraInput =
			this.mixer.getInputMode() === 'camera' ? this.cameraTracking.tick(dtSec) : undefined;
		const stepResult = this.mixer.step(dtSec, frameNowMs, cameraInput);

		const scale = this.mixer.getPhysicsScale();
		for (const imp of stepResult.impulses) {
			injectPhysicsImpulse(this.physics, imp.chainId, imp.impulseDegPerSec, scale);
		}

		const physicsAngles = stepPhysics(this.physics, dtSec, stepResult.params, scale);
		const physicsSnapshot = readPhysicsFrameSnapshot(this.physics);
		this.renderer.syncCanvasSize();
		const { width, height } = this.renderer.getViewportCssSize();
		this.camera.step(frameNowMs);
		const cameraTransform = this.camera.computeTransform(width, height);
		const frame = evaluateRigMeshes(
			this.templates,
			stepResult.params,
			physicsAngles,
			physicsSnapshot,
			{
				breezeTimeSec: this.breezeElapsedSec,
				physicsScale: scale,
			},
		);
		this.lastEvaluatedFrame = frame;

		if (!this.renderer.isContextLost()) {
			this.renderer.renderFrame(
				frame,
				cameraTransform,
				{ left: stepResult.params.ParamEyeLOpen, right: stepResult.params.ParamEyeROpen },
				this.debugIrisMask,
				{
					yawNorm: stepResult.params.ParamAngleX / 30,
					pitchNorm: stepResult.params.ParamAngleY / 30,
				},
			);
			this.renderer.recordFrameTimestamp(frameNowMs);
			this.camera.markFirstFrameRendered();
		}

		if (stepResult.uiChanged) {
			this.reconcileUiState();
		}
	}

	private renderCurrentStaticFrame(): void {
		if (!this.templates || !this.camera || !this.mixer || this.renderer.isContextLost()) return;
		this.renderer.syncCanvasSize();
		const { width, height } = this.renderer.getViewportCssSize();
		const cameraTransform = this.camera.computeTransform(width, height);
		const frame = this.ensureEvaluatedFrame();
		if (!frame) return;
		const params = this.mixer.getCurrentParams();
		this.renderer.renderFrame(
			frame,
			cameraTransform,
			{ left: params.ParamEyeLOpen, right: params.ParamEyeROpen },
			this.debugIrisMask,
			{
				yawNorm: params.ParamAngleX / 30,
				pitchNorm: params.ParamAngleY / 30,
			},
		);
	}

	private sampleIrisMaskSync(): IrisMaskSampleResult {
		if (!this.templates || !this.camera || !this.mixer || this.renderer.isContextLost()) {
			return { magentaInside: 0, magentaOutside: 0, width: 0, height: 0 };
		}
		this.renderer.syncCanvasSize();
		const { width, height } = this.renderer.getViewportCssSize();
		this.camera.step(nowMs());
		const cameraTransform = this.camera.computeTransform(width, height);
		const frame = this.ensureEvaluatedFrame();
		if (!frame) {
			return { magentaInside: 0, magentaOutside: 0, width: 0, height: 0 };
		}
		const params = this.mixer.getCurrentParams();
		const eyeOpen = { left: params.ParamEyeLOpen, right: params.ParamEyeROpen };
		const headAngles = {
			yawNorm: params.ParamAngleX / 30,
			pitchNorm: params.ParamAngleY / 30,
		};
		const result = this.renderer.sampleIrisMask(frame, cameraTransform, eyeOpen);
		this.renderer.renderFrame(frame, cameraTransform, eyeOpen, this.debugIrisMask, headAngles);
		return result;
	}

	private resolveHitAreaClientPoint(id: string): ClientPoint | null {
		if (!this.canvas || !this.camera || !this.manifest) return null;
		const frame = this.lastEvaluatedFrame ?? this.ensureEvaluatedFrame();
		if (!frame) return null;
		const center = getHitAreaCenter(frame, this.manifest.hitAreas, id);
		if (!center) return null;
		this.renderer.syncCanvasSize();
		const { width, height } = this.renderer.getViewportCssSize();
		const [sx, sy] = this.camera.logicalToScreen(center[0], center[1], width, height);
		const rect = this.canvas.getBoundingClientRect();
		return { x: rect.left + sx, y: rect.top + sy };
	}

	private applyPreLoadPreferences(mixer: ParamsMixer): void {
		if (this.pendingPointerTarget) {
			mixer.setPointerTarget(this.pendingPointerTarget[0], this.pendingPointerTarget[1]);
		}
		mixer.setPhysicsScale(this.preLoadPhysicsScale);
		if (this.preLoadExpression !== 'calm_truth') {
			mixer.setExpression(this.preLoadExpression);
		}
		if (this.preLoadGlasses) {
			mixer.setGlasses(true);
		}
		for (const [id, val] of this.preLoadLocked.entries()) {
			mixer.setParam(id, val);
		}
		if (this.preLoadInputMode === 'camera') {
			if (this.preLoadPreCameraMode !== 'pointer') {
				mixer.setInputMode(this.preLoadPreCameraMode);
			}
			mixer.enterCameraMode();
		} else if (this.preLoadInputMode !== 'pointer') {
			mixer.setInputMode(this.preLoadInputMode);
		}
		mixer.consumePendingImpulses();
		mixer.consumeUiDirty();
	}

	private startLoad(): Promise<void> {
		if (this.destroyed || !this.canvas || this.loadState.status === 'unsupported_webgl2') {
			return Promise.resolve();
		}
		const generation = ++this.loadGeneration;
		this.loadState = { status: 'loading' };
		this.reconcileUiState();

		const task = this.renderer
			.loadAssets(this.rigUrl)
			.then((loaded) => {
				if (this.destroyed || generation !== this.loadGeneration) return;
				this.manifest = loaded.manifest;
				this.templates = loaded.templates;

				const camera = new CameraController(loaded.manifest.cameras);
				const t0 = nowMs();
				camera.setViewportInset(this.pendingInset, t0);
				if (this.pendingCameraPreset !== 'bust') {
					camera.setPreset(this.pendingCameraPreset, t0);
					camera.step(t0 + 1000);
				}
				this.camera = camera;

				this.physics = createPhysicsState(loaded.manifest);
				const mixer = new ParamsMixer(loaded.manifest, createSeededRng(this.resolvedSeed));
				this.applyPreLoadPreferences(mixer);
				this.mixer = mixer;

				this.stepAndRender(t0, 0);
				this.loadState = { status: 'ready' };
				this.reconcileUiState();
				this.lastFrameMs = t0;
				this.scheduleNextFrame();
			})
			.catch((err: unknown) => {
				if (this.destroyed || generation !== this.loadGeneration) return;
				const message = err instanceof Error ? err.message : String(err);
				this.loadState = { status: 'error', message, retryable: true };
				this.reconcileUiState();
			})
			.finally(() => {
				if (this.inFlightLoad === task) {
					this.inFlightLoad = null;
				}
			});

		this.inFlightLoad = task;
		return task;
	}

	attach(canvas: HTMLCanvasElement): void {
		if (this.destroyed) return;
		this.unbindDomListeners();
		this.stopLoop();
		this.loadGeneration += 1;
		this.inFlightLoad = null;
		this.canvas = canvas;

		const supported = this.renderer.attach(canvas);
		if (!supported) {
			this.loadState = { status: 'unsupported_webgl2' };
			this.reconcileUiState();
			return;
		}

		this.bindDomListeners(canvas);
		this.renderer.setOnContextRestored(() => {
			if (!this.destroyed) {
				this.renderCurrentStaticFrame();
			}
		});

		void this.startLoad();
	}

	retryLoad(): Promise<void> {
		if (this.destroyed || !this.canvas || this.loadState.status === 'unsupported_webgl2') {
			return Promise.resolve();
		}
		if (this.inFlightLoad) {
			return this.inFlightLoad;
		}
		return this.startLoad();
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.loadGeneration += 1;
		this.cameraToggleSeq += 1;

		this.stopLoop();
		this.unbindDomListeners();
		this.cameraTracking.stop();
		this.renderer.destroy();

		this.listeners.clear();
		this.canvas = null;
		this.manifest = null;
		this.templates = null;
		this.camera = null;
		this.physics = null;
		this.mixer = null;
		this.lastEvaluatedFrame = null;

		if (activePrimaryInstance === this) {
			activePrimaryInstance = null;
		}
	}

	subscribe(listener: () => void): () => void {
		if (this.destroyed) {
			return () => {};
		}
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	getState(): EngineUiState {
		return this.uiState;
	}

	readParams(out: Float32Array): void {
		const count = Math.min(out.length, LIVE_PARAM_ORDER.length);
		if (this.mixer && count === LIVE_PARAM_ORDER.length) {
			this.mixer.readControllableParams(out);
			return;
		}
		const source = this.mixer ? this.mixer.getCurrentParams() : this.fallbackParams;
		for (let i = 0; i < count; i += 1) {
			const id = LIVE_PARAM_ORDER[i]!;
			out[i] = source[id];
		}
	}

	get stats(): EngineStats {
		return {
			fps: this.renderer.getFps(),
			textureBytes: this.renderer.getTextureBytes(),
			glObjectCount: this.renderer.getGlObjectCount(),
			cameraZoom: this.camera?.getZoom() ?? 1,
		};
	}

	setParam(id: ControllableParamId, value: number): void {
		if (this.destroyed || !Number.isFinite(value)) return;
		if (this.mixer) {
			this.mixer.setParam(id, value);
			this.reconcileUiState();
			return;
		}
		const range = MODEL_PARAM_RANGES[id];
		const clamped = clamp(value, range.min, range.max);
		if (this.preLoadInputMode === 'showcase') {
			this.preLoadInputMode = 'pointer';
		}
		this.preLoadLocked.set(id, clamped);
		this.fallbackParams[id] = clamped;
		this.reconcileUiState();
	}

	unlockParam(id: ControllableParamId): void {
		if (this.destroyed) return;
		if (this.mixer) {
			this.mixer.unlockParam(id);
			this.reconcileUiState();
			return;
		}
		if (this.preLoadLocked.delete(id)) {
			this.fallbackParams[id] = MODEL_PARAM_RANGES[id].defaultValue;
			this.reconcileUiState();
		}
	}

	resetParams(): void {
		if (this.destroyed) return;
		if (this.mixer) {
			this.mixer.resetParams();
			this.reconcileUiState();
			return;
		}
		for (const id of this.preLoadLocked.keys()) {
			this.fallbackParams[id] = MODEL_PARAM_RANGES[id].defaultValue;
		}
		this.preLoadLocked.clear();
		this.preLoadPhysicsScale = 1.0;
		this.reconcileUiState();
	}

	setInputMode(mode: Exclude<InputMode, 'camera'>): void {
		if (this.destroyed) return;
		this.cameraTracking.clearDegraded();
		const phase = this.cameraTracking.getState().phase;
		if (phase === 'initializing' || phase === 'active') {
			this.cameraToggleSeq += 1;
			this.cameraTracking.stop();
		}
		if (this.mixer) {
			this.mixer.setInputMode(mode);
			this.flushMixerImpulses();
		} else {
			this.preLoadInputMode = mode;
			if (mode === 'showcase') {
				this.preLoadLocked.clear();
			}
		}
		this.reconcileUiState();
	}

	async toggleCameraTracking(enabled: boolean): Promise<void> {
		if (this.destroyed) return;
		const seq = ++this.cameraToggleSeq;

		if (!enabled) {
			this.cameraTracking.stop();
			if (this.mixer) {
				this.mixer.exitCameraModeToManual();
			} else if (this.preLoadInputMode === 'camera') {
				this.preLoadInputMode = 'manual';
			}
			this.reconcileUiState();
			return;
		}

		this.cameraTracking.clearDegraded();
		if (this.mixer) {
			this.mixer.enterCameraMode();
		} else if (this.preLoadInputMode !== 'camera') {
			this.preLoadPreCameraMode = this.preLoadInputMode;
			this.preLoadInputMode = 'camera';
		}

		try {
			await this.cameraTracking.start();
		} catch {}

		if (this.destroyed || seq !== this.cameraToggleSeq) return;

		if (this.cameraTracking.getState().phase !== 'active') {
			if (this.mixer) {
				this.mixer.exitCameraModeToPrevious();
			} else if (this.preLoadInputMode === 'camera') {
				this.preLoadInputMode = this.preLoadPreCameraMode;
			}
		}
		this.reconcileUiState();
	}

	dismissCameraTrackingError(): void {
		if (this.destroyed) return;
		this.cameraTracking.clearDegraded();
		this.reconcileUiState();
	}

	setExpression(expression: ExpressionId): void {
		if (this.destroyed) return;
		if (this.mixer) {
			this.mixer.setExpression(expression);
			this.flushMixerImpulses();
		} else if (this.preLoadInputMode !== 'camera') {
			if (this.preLoadInputMode === 'showcase') {
				this.preLoadInputMode = 'pointer';
			}
			this.preLoadExpression = expression;
		}
		this.reconcileUiState();
	}

	setGlasses(visible: boolean): void {
		if (this.destroyed) return;
		if (this.mixer) {
			this.mixer.setGlasses(visible);
		} else {
			if (this.preLoadInputMode === 'showcase') {
				this.preLoadInputMode = 'pointer';
			}
			this.preLoadGlasses = visible;
		}
		this.reconcileUiState();
	}

	setCameraPreset(preset: CameraPreset): void {
		if (this.destroyed) return;
		this.pendingCameraPreset = preset;
		this.camera?.setPreset(preset, nowMs());
		this.reconcileUiState();
	}

	resetCamera(): void {
		if (this.destroyed) return;
		this.camera?.resetCamera(nowMs());
	}

	setPhysicsScale(scale: number): void {
		if (this.destroyed || !Number.isFinite(scale)) return;
		if (this.mixer) {
			this.mixer.setPhysicsScale(scale);
		} else {
			this.preLoadPhysicsScale = clamp(scale, 0, 2);
		}
		this.reconcileUiState();
	}

	setViewportInset(inset: ViewportInset): void {
		if (this.destroyed) return;
		this.pendingInset = { ...inset };
		this.camera?.setViewportInset(inset, nowMs());
		if (this.lastPointerClient) {
			this.updatePointerFromClient(this.lastPointerClient[0], this.lastPointerClient[1]);
		}
	}

	setDebugIrisMask(enabled: boolean): void {
		if (this.destroyed || this.debugIrisMask === enabled) return;
		this.debugIrisMask = enabled;
		this.reconcileUiState();
		if (this.loadState.status === 'ready') {
			this.renderCurrentStaticFrame();
		}
	}
}

export function createLive2DEngine(options?: CreateEngineOptions): Live2DEngine {
	const impl = new Live2DEngineImpl(options);
	if (typeof window !== 'undefined' && activePrimaryInstance === null) {
		activePrimaryInstance = impl;
		window.__KUON_SHIN_ENGINE__ = {
			engine: impl,
			createLive2DEngine,
			debug: impl.debugBridge,
		};
	}
	return impl;
}
