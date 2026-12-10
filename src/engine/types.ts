export type ModelParamId =
	| 'ParamAngleX'
	| 'ParamAngleY'
	| 'ParamAngleZ'
	| 'ParamEyeLOpen'
	| 'ParamEyeROpen'
	| 'ParamEyeLSmile'
	| 'ParamEyeRSmile'
	| 'ParamEyeBallX'
	| 'ParamEyeBallY'
	| 'ParamEyeStarScale'
	| 'ParamBrowLY'
	| 'ParamBrowRY'
	| 'ParamBrowLAngle'
	| 'ParamBrowRAngle'
	| 'ParamMouthOpenY'
	| 'ParamMouthForm'
	| 'ParamBodyAngleX'
	| 'ParamBodyAngleY'
	| 'ParamBodyAngleZ'
	| 'ParamBreath'
	| 'ParamGlassesVisible';

export type ControllableParamId = Exclude<
	ModelParamId,
	'ParamGlassesVisible' | 'ParamEyeStarScale' | 'ParamBrowLAngle' | 'ParamBrowRAngle'
>;

export type ParamGroupId = 'head' | 'eyes' | 'browsMouth' | 'body';

export interface ParamMetadata {
	readonly id: ControllableParamId;
	readonly group: ParamGroupId;
	readonly min: number;
	readonly max: number;
	readonly defaultValue: number;
	readonly step: number;
	readonly unit: 'deg' | 'ratio' | 'unit';
}

export interface ParamRange {
	readonly min: number;
	readonly max: number;
	readonly defaultValue: number;
}

export type InputMode = 'pointer' | 'showcase' | 'camera' | 'manual';

export type ExpressionId =
	| 'calm_truth'
	| 'curious'
	| 'focused'
	| 'startled'
	| 'sleepy';

export type CameraPreset = 'bust' | 'full';

export type CameraTrackingErrorCode =
	| 'NO_CAMERA'
	| 'PERMISSION_DENIED'
	| 'DEVICE_BUSY'
	| 'INSECURE_CONTEXT'
	| 'MODEL_LOAD_FAILED';

export type EngineLoadState =
	| { readonly status: 'loading' }
	| { readonly status: 'ready' }
	| { readonly status: 'unsupported_webgl2' }
	| { readonly status: 'error'; readonly message: string; readonly retryable: boolean };

export type CameraTrackingState =
	| { readonly phase: 'off' }
	| { readonly phase: 'initializing' }
	| {
			readonly phase: 'active';
			readonly faceDetected: boolean;
	  }
	| { readonly phase: 'degraded'; readonly errorCode: CameraTrackingErrorCode };

export interface EngineUiState {
	readonly load: EngineLoadState;
	readonly inputMode: InputMode;
	readonly expression: ExpressionId;
	readonly glassesVisible: boolean;
	readonly cameraPreset: CameraPreset;
	readonly physicsScale: number;
	readonly lockedParams: ReadonlySet<ControllableParamId>;
	readonly cameraTracking: CameraTrackingState;
	readonly debugIrisMask: boolean;
}

export interface EngineStats {
	readonly fps: number;
	readonly textureBytes: number;
	readonly glObjectCount: number;
	readonly cameraZoom: number;
}

export interface ViewportInset {
	readonly top?: number;
	readonly right?: number;
	readonly bottom?: number;
	readonly left?: number;
}

export interface FaceFrameResult {
	readonly blendshapes: Readonly<Record<string, number>>;
	readonly headTransformMatrix?: Float32Array;
}

export interface FaceLandmarkerSource {
	detectForVideo(video: HTMLVideoElement, timestampMs: number): FaceFrameResult | null;
	close(): void;
}

export interface FaceSourceInitOptions {
	readonly wasmRoot: string;
	readonly modelUrl: string;
	readonly signal: AbortSignal;
}

export interface CameraTrackingDeps {
	readonly getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
	readonly enumerateDevices?: () => Promise<readonly Pick<MediaDeviceInfo, 'kind' | 'deviceId'>[]>;
	readonly createFaceSource?: (options: FaceSourceInitOptions) => Promise<FaceLandmarkerSource>;
}

export interface CreateEngineOptions {
	readonly rigUrl?: string;
	readonly seed?: string;
	readonly mediapipeWasmRoot?: string;
	readonly mediapipeModelUrl?: string;
	readonly mediapipeTimeoutMs?: number;
	readonly cameraDeps?: CameraTrackingDeps;
}

export interface Live2DEngine {
	attach(canvas: HTMLCanvasElement): void;
	retryLoad(): Promise<void>;
	destroy(): void;
	subscribe(listener: () => void): () => void;
	getState(): EngineUiState;
	readParams(out: Float32Array): void;
	readonly stats: EngineStats;
	setParam(id: ControllableParamId, value: number): void;
	unlockParam(id: ControllableParamId): void;
	resetParams(): void;
	setInputMode(mode: Exclude<InputMode, 'camera'>): void;
	toggleCameraTracking(enabled: boolean): Promise<void>;
	dismissCameraTrackingError(): void;
	setExpression(expression: ExpressionId): void;
	setGlasses(visible: boolean): void;
	setCameraPreset(preset: CameraPreset): void;
	resetCamera(): void;
	setPhysicsScale(scale: number): void;
	setViewportInset(inset: ViewportInset): void;
	setDebugIrisMask(enabled: boolean): void;
}

export type Point2D = readonly [number, number];

export interface RigBounds {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface RigPivot {
	readonly x: number;
	readonly y: number;
}

export interface RigMeshGrid {
	readonly cols: number;
	readonly rows: number;
}

export interface RigCameraPreset {
	readonly centerX: number;
	readonly centerY: number;
	readonly visibleHeight: number;
}

export interface RigMeta {
	readonly id: string;
	readonly version: number;
	readonly canvasWidth: number;
	readonly canvasHeight: number;
	readonly maxYawDeg: number;
	readonly maxPitchDeg: number;
	readonly bodyMaxYawDeg: number;
	readonly bodyMaxPitchDeg: number;
	readonly registrationRef?: string;
}

export type RigDeformer =
	| {
			readonly type: 'translate';
			readonly param: ModelParamId;
			readonly x: number;
			readonly y: number;
	  }
	| {
			readonly type: 'rotate';
			readonly param: ModelParamId;
			readonly degPerUnit: number;
	  }
	| {
			readonly type: 'scale';
			readonly param: ModelParamId;
			readonly x: number;
			readonly y: number;
			readonly base?: number;
	  }
	| {
			readonly type: 'yawPitchParallax';
			readonly depth: number;
			readonly cylinderSquash: number;
			readonly source?: 'head' | 'body';
	  }
	| {
			readonly type: 'squashToCurve';
			readonly param: ModelParamId;
			readonly invert?: boolean;
			readonly curveRef?: string;
			readonly minThickness?: number;
	  }
	| {
			readonly type: 'bendCurve';
			readonly param: ModelParamId;
			readonly amplitudePx: number;
	  }
	| {
			readonly type: 'physicsBend';
			readonly chainId: string;
			readonly uvAxis: 'u' | 'v';
			readonly invertUv?: boolean;
			readonly maxShiftPx: number;
	  };

export type DeformerType = RigDeformer['type'];

export interface RigPart {
	readonly id: string;
	readonly texture: string;
	readonly zIndex: number;
	readonly parentId: string;
	readonly bounds: RigBounds;
	readonly textureScale: number;
	readonly pivot: RigPivot;
	readonly meshGrid: RigMeshGrid;
	readonly depth: number;
	readonly defaultVisible: boolean;
	readonly isDiffPart?: boolean;
	readonly deformers: readonly RigDeformer[];
	readonly clipMaskBy?: string;
	readonly eyeCloseCurve?: readonly Point2D[];
	readonly closeCurve?: readonly Point2D[];
	readonly maxOpenHeightToWidthRatio?: number;
	readonly rigidFollowParent?: boolean;
	readonly anchorUv?: Point2D;
	readonly opacityParam?: ModelParamId;
	readonly stencilRef?: number;
	readonly overBangsAlpha?: number;
	readonly castBangShadow?: boolean;
}

export interface RigPhysicsChain {
	readonly id: string;
	readonly targetPartId: string;
	readonly segments?: number;
	readonly mode?: 'pendulum' | 'eyeJelly';
	readonly inputWeights: Readonly<Partial<Record<ModelParamId, number>>>;
	readonly stiffness: number;
	readonly damping: number;
	readonly gravity: number;
	readonly maxAngleDeg: number;
}

export interface RigHitArea {
	readonly id: string;
	readonly priority: number;
	readonly partIds: readonly string[];
}

export interface RigExpressionImpulse {
	readonly chainId: string;
	readonly impulseDegPerSec: number;
}

export type EyeOpenParamId = 'ParamEyeLOpen' | 'ParamEyeROpen';

export interface RigExpression {
	readonly id: ExpressionId;
	readonly label: string;
	readonly transitionMs: number;
	readonly blinkIntervalScale: number;
	readonly paramDeltas: Readonly<Partial<Record<ModelParamId, number>>>;
	readonly eyeOpenScale: Readonly<Partial<Record<EyeOpenParamId, number>>>;
	readonly paramOverrides: Readonly<Partial<Record<ModelParamId, number>>>;
	readonly onEnterImpulse: readonly RigExpressionImpulse[];
}

export interface RigManifest {
	readonly meta: RigMeta;
	readonly cameras: Readonly<Record<CameraPreset, RigCameraPreset>>;
	readonly parts: readonly RigPart[];
	readonly physicsChains: readonly RigPhysicsChain[];
	readonly hitAreas: readonly RigHitArea[];
	readonly expressions: readonly RigExpression[];
}

export type RigValidationResult =
	| { readonly ok: true; readonly manifest: RigManifest }
	| { readonly ok: false; readonly errors: readonly string[] };
