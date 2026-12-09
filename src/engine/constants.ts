import type {
	ControllableParamId,
	DeformerType,
	ExpressionId,
	EyeOpenParamId,
	ModelParamId,
	ParamMetadata,
	ParamRange,
} from './types.ts';

export const MODEL_PARAM_IDS = [
	'ParamAngleX',
	'ParamAngleY',
	'ParamAngleZ',
	'ParamEyeLOpen',
	'ParamEyeROpen',
	'ParamEyeLSmile',
	'ParamEyeRSmile',
	'ParamEyeBallX',
	'ParamEyeBallY',
	'ParamEyeStarScale',
	'ParamBrowLY',
	'ParamBrowRY',
	'ParamBrowLAngle',
	'ParamBrowRAngle',
	'ParamMouthOpenY',
	'ParamMouthForm',
	'ParamBodyAngleX',
	'ParamBodyAngleY',
	'ParamBodyAngleZ',
	'ParamBreath',
	'ParamGlassesVisible',
] as const satisfies readonly ModelParamId[];

export const MODEL_PARAM_ID_SET: ReadonlySet<string> = new Set(MODEL_PARAM_IDS);

export const LIVE_PARAM_ORDER = [
	'ParamAngleX',
	'ParamAngleY',
	'ParamAngleZ',
	'ParamEyeLOpen',
	'ParamEyeROpen',
	'ParamEyeLSmile',
	'ParamEyeRSmile',
	'ParamEyeBallX',
	'ParamEyeBallY',
	'ParamMouthOpenY',
	'ParamMouthForm',
	'ParamBrowLY',
	'ParamBrowRY',
	'ParamBodyAngleX',
	'ParamBodyAngleY',
	'ParamBodyAngleZ',
	'ParamBreath',
] as const satisfies readonly ControllableParamId[];

export const PARAM_METADATA: Readonly<Record<ControllableParamId, ParamMetadata>> = {
	ParamAngleX: { id: 'ParamAngleX', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.1, unit: 'deg' },
	ParamAngleY: { id: 'ParamAngleY', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.1, unit: 'deg' },
	ParamAngleZ: { id: 'ParamAngleZ', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.1, unit: 'deg' },
	ParamEyeLOpen: { id: 'ParamEyeLOpen', group: 'eyes', min: 0, max: 1, defaultValue: 1, step: 0.01, unit: 'ratio' },
	ParamEyeROpen: { id: 'ParamEyeROpen', group: 'eyes', min: 0, max: 1, defaultValue: 1, step: 0.01, unit: 'ratio' },
	ParamEyeLSmile: { id: 'ParamEyeLSmile', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01, unit: 'ratio' },
	ParamEyeRSmile: { id: 'ParamEyeRSmile', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01, unit: 'ratio' },
	ParamEyeBallX: { id: 'ParamEyeBallX', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01, unit: 'unit' },
	ParamEyeBallY: { id: 'ParamEyeBallY', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01, unit: 'unit' },
	ParamMouthOpenY: { id: 'ParamMouthOpenY', group: 'browsMouth', min: 0, max: 1, defaultValue: 0, step: 0.01, unit: 'ratio' },
	ParamMouthForm: { id: 'ParamMouthForm', group: 'browsMouth', min: -1, max: 1, defaultValue: 0, step: 0.01, unit: 'unit' },
	ParamBrowLY: { id: 'ParamBrowLY', group: 'browsMouth', min: -1, max: 1, defaultValue: 0, step: 0.01, unit: 'unit' },
	ParamBrowRY: { id: 'ParamBrowRY', group: 'browsMouth', min: -1, max: 1, defaultValue: 0, step: 0.01, unit: 'unit' },
	ParamBodyAngleX: { id: 'ParamBodyAngleX', group: 'body', min: -10, max: 10, defaultValue: 0, step: 0.1, unit: 'deg' },
	ParamBodyAngleY: { id: 'ParamBodyAngleY', group: 'body', min: -10, max: 10, defaultValue: 0, step: 0.1, unit: 'deg' },
	ParamBodyAngleZ: { id: 'ParamBodyAngleZ', group: 'body', min: -10, max: 10, defaultValue: 0, step: 0.1, unit: 'deg' },
	ParamBreath: { id: 'ParamBreath', group: 'body', min: 0, max: 1, defaultValue: 0, step: 0.01, unit: 'ratio' },
};

export const MODEL_PARAM_RANGES: Readonly<Record<ModelParamId, ParamRange>> = {
	ParamAngleX: { min: -30, max: 30, defaultValue: 0 },
	ParamAngleY: { min: -30, max: 30, defaultValue: 0 },
	ParamAngleZ: { min: -30, max: 30, defaultValue: 0 },
	ParamEyeLOpen: { min: 0, max: 1, defaultValue: 1 },
	ParamEyeROpen: { min: 0, max: 1, defaultValue: 1 },
	ParamEyeLSmile: { min: 0, max: 1, defaultValue: 0 },
	ParamEyeRSmile: { min: 0, max: 1, defaultValue: 0 },
	ParamEyeBallX: { min: -1, max: 1, defaultValue: 0 },
	ParamEyeBallY: { min: -1, max: 1, defaultValue: 0 },
	ParamEyeStarScale: { min: 0.8, max: 1.5, defaultValue: 1 },
	ParamBrowLY: { min: -1, max: 1, defaultValue: 0 },
	ParamBrowRY: { min: -1, max: 1, defaultValue: 0 },
	ParamBrowLAngle: { min: -1, max: 1, defaultValue: 0 },
	ParamBrowRAngle: { min: -1, max: 1, defaultValue: 0 },
	ParamMouthOpenY: { min: 0, max: 1, defaultValue: 0 },
	ParamMouthForm: { min: -1, max: 1, defaultValue: 0 },
	ParamBodyAngleX: { min: -10, max: 10, defaultValue: 0 },
	ParamBodyAngleY: { min: -10, max: 10, defaultValue: 0 },
	ParamBodyAngleZ: { min: -10, max: 10, defaultValue: 0 },
	ParamBreath: { min: 0, max: 1, defaultValue: 0 },
	ParamGlassesVisible: { min: 0, max: 1, defaultValue: 0 },
};

export const EXPRESSION_IDS = [
	'calm_truth',
	'curious',
	'focused',
	'startled',
	'sleepy',
] as const satisfies readonly ExpressionId[];

export const EXPRESSION_ID_SET: ReadonlySet<string> = new Set(EXPRESSION_IDS);

export const EYE_OPEN_PARAM_IDS = [
	'ParamEyeLOpen',
	'ParamEyeROpen',
] as const satisfies readonly EyeOpenParamId[];

export const EYE_OPEN_PARAM_SET: ReadonlySet<string> = new Set(EYE_OPEN_PARAM_IDS);

export const DEFORMER_TYPES = [
	'translate',
	'rotate',
	'scale',
	'yawPitchParallax',
	'squashToCurve',
	'bendCurve',
	'physicsBend',
] as const satisfies readonly DeformerType[];

export const VIRTUAL_ROOT_IDS: ReadonlySet<string> = new Set(['root', 'head_root']);

export type VirtualNodeId = 'root' | 'head_root';

export interface VirtualNodeSpec {
	readonly id: VirtualNodeId;
	readonly parentId: string | null;
	readonly pivotPartId: string | null;
	readonly cylinderAxisPartId: string;
	readonly rotateParam: ModelParamId | null;
	readonly rotateDegPerUnit: number;
}

export const VIRTUAL_NODES: Readonly<Record<VirtualNodeId, VirtualNodeSpec>> = {
	root: {
		id: 'root',
		parentId: null,
		pivotPartId: null,
		cylinderAxisPartId: 'torso',
		rotateParam: null,
		rotateDegPerUnit: 0,
	},
	head_root: {
		id: 'head_root',
		parentId: 'torso',
		pivotPartId: 'face_base',
		cylinderAxisPartId: 'face_base',
		rotateParam: 'ParamAngleZ',
		rotateDegPerUnit: 1,
	},
};

export const RIG_MIN_PARTS = 20;
export const RIG_MAX_PARTS = 26;
export const EXPRESSION_MIN_TRANSITION_MS = 250;
export const EXPRESSION_MAX_TRANSITION_MS = 350;

export const REQUIRED_INDEPENDENT_PART_IDS: readonly string[] = [
	'eye_left_sclera',
	'eye_left_iris',
	'eye_right_sclera',
	'eye_right_iris',
	'glasses',
	'ahoge',
	'hair_side_left',
	'hair_side_right',
	'badge_star',
	'skirt',
	'arm_left',
	'arm_right',
	'neck',
	'face_base',
	'torso',
	'neck_headphones',
];
