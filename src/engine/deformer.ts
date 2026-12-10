import {
	createFaceContourSurface4x4,
	createHairBackWaveSurface4x4,
	createTorsoBreathSurface4x4,
	evalBezierPath1D,
	evalBezierSurface4x4,
	evalBrowCurve1D,
	evalClosedSmileArc1D,
	evalMouthCurve1D,
	evalUpperLashArc1D,
} from './bezier-warp.ts';
import { MODEL_PARAM_IDS, MODEL_PARAM_RANGES, VIRTUAL_NODES } from './constants.ts';
import type { EyeJellyOffsets, PhysicsFrameSnapshot } from './physics.ts';
import type {
	ModelParamId,
	Point2D,
	RigDeformer,
	RigManifest,
	RigPart,
	RigPivot,
} from './types.ts';

const DEG_TO_RAD = Math.PI / 180;
const PARALLAX_GAIN_X = 1.45;
const PARALLAX_GAIN_Y = 1.25;
const CYLINDER_ASYM_X = 0.32;
const CYLINDER_ASYM_Y = 0.16;
const PHYSICS_ARC_COMP = 0.11;

const EYE_FADE_LOW = 0.08;
const EYE_FADE_HIGH = 0.18;
const EYE_CLOSED_FADE_HIGH = 0.18;
const LOWER_LASH_FADE_LOW = 0.12;
const LOWER_LASH_FADE_HIGH = 0.28;
const GLASSES_MAX_DEPTH_X = 0.38;
const GLASSES_DEPTH_Y = 0.25;
const GLASSES_DOWN_PITCH_LIFT_PX = 1.9;
const NOSE_DEPTH_X = 0.36;
const NOSE_DEPTH_Y = 0.25;
const EAR_NEAR_DEPTH_X = -0.106;
const EAR_FAR_DEPTH_X = -0.215;
const EAR_DEPTH_Y = -0.165;
const EAR_NEAR_OUTER_SCALE_X = 0.06;
const EAR_NEAR_INNER_TAB_SCALE_X = 0.08;
const EAR_FAR_SQUASH_X = 0.44;
const EAR_FAR_SQUASH_Y = 0.055;
const EAR_PITCH_SQUASH_Y = 0.045;
const EAR_PITCH_TILT_DEG = 3.2;
const EAR_YAW_TILT_DEG = 1.6;
const EAR_PITCH_OUTER_SHEAR_PX = 1.8;
const HAIR_CROWN_SHARED_DEPTH_X = 0.18;
const HAIR_CROWN_SHARED_DEPTH_Y = 0.16;
const HAIR_BACK_CROWN_DEPTH_X = 0.05;
const HAIR_BACK_DOWN_CROWN_DEPTH_Y = 0.24;
const HAIR_BACK_DOWN_TIP_DEPTH_Y = -0.10;
const HAIR_BACK_UP_CROWN_DEPTH_Y = -0.04;
const HEAD_ROLL_PIVOT_DROP_Y = 30;

export interface EvaluateRigOptions {
	readonly breezeTimeSec?: number;
	readonly physicsScale?: number;
}

export interface RigidTransform2D {
	readonly tx: number;
	readonly ty: number;
	readonly angleRad: number;
}

export interface PartMeshTemplate {
	readonly part: RigPart;
	readonly orderedDeformers: readonly RigDeformer[];
	readonly cols: number;
	readonly rows: number;
	readonly vertexCount: number;
	readonly restPositions: Float32Array;
	readonly uvs: Float32Array;
	readonly indices: Uint16Array;
}

export interface RigMeshTemplates {
	readonly manifest: RigManifest;
	readonly orderedParts: readonly PartMeshTemplate[];
	readonly byId: ReadonlyMap<string, PartMeshTemplate>;
	readonly headAxis: RigPivot;
	readonly bodyAxis: RigPivot;
	readonly headRadius: number;
	readonly bodyRadius: number;
	readonly maxAngleDegByChain: ReadonlyMap<string, number>;
	readonly mouthAnchor: RigPivot;
}

export interface EvaluatedPartMesh {
	readonly part: RigPart;
	readonly positions: Float32Array;
	readonly uvs: Float32Array;
	readonly indices: Uint16Array;
	readonly opacity: number;
	readonly visible: boolean;
	readonly worldRigid: RigidTransform2D;
}

export interface EvaluatedRigFrame {
	readonly parts: readonly EvaluatedPartMesh[];
	readonly byId: ReadonlyMap<string, EvaluatedPartMesh>;
	readonly liveHeadPivot: RigPivot;
}

const IDENTITY_RIGID: RigidTransform2D = { tx: 0, ty: 0, angleRad: 0 };

const DEFORMER_STAGE_ORDER: Readonly<Record<RigDeformer['type'], number>> = {
	squashToCurve: 0,
	bendCurve: 1,
	scale: 2,
	translate: 3,
	physicsBend: 4,
	yawPitchParallax: 5,
	rotate: 6,
};

function clamp(value: number, min: number, max: number): number {
	return value < min ? min : value > max ? max : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
	if (edge0 === edge1) return x < edge0 ? 0 : 1;
	const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
	return t * t * (3 - 2 * t);
}

export function createDefaultParams(): Record<ModelParamId, number> {
	const out = {} as Record<ModelParamId, number>;
	for (const id of MODEL_PARAM_IDS) {
		out[id] = MODEL_PARAM_RANGES[id].defaultValue;
	}
	return out;
}

function makeRigidAroundPivot(
	px: number,
	py: number,
	angleRad: number,
	dx: number,
	dy: number,
): RigidTransform2D {
	const c = Math.cos(angleRad);
	const s = Math.sin(angleRad);
	return {
		tx: px - (px * c - py * s) + dx,
		ty: py - (px * s + py * c) + dy,
		angleRad,
	};
}

function composeRigid(parent: RigidTransform2D, child: RigidTransform2D): RigidTransform2D {
	const c = Math.cos(parent.angleRad);
	const s = Math.sin(parent.angleRad);
	return {
		tx: parent.tx + child.tx * c - child.ty * s,
		ty: parent.ty + child.tx * s + child.ty * c,
		angleRad: parent.angleRad + child.angleRad,
	};
}

function applyRigidToPositions(positions: Float32Array, rigid: RigidTransform2D): void {
	if (
		Math.abs(rigid.tx) <= 1e-7 &&
		Math.abs(rigid.ty) <= 1e-7 &&
		Math.abs(rigid.angleRad) <= 1e-7
	) {
		return;
	}
	const c = Math.cos(rigid.angleRad);
	const s = Math.sin(rigid.angleRad);
	for (let i = 0; i < positions.length; i += 2) {
		const x = positions[i] ?? 0;
		const y = positions[i + 1] ?? 0;
		positions[i] = x * c - y * s + rigid.tx;
		positions[i + 1] = x * s + y * c + rigid.ty;
	}
}

export function sampleCurveY(curve: readonly Point2D[], x: number): number {
	const len = curve.length;
	if (len === 0) return 0;
	const first = curve[0]!;
	if (len === 1 || x <= first[0]) return first[1];
	const last = curve[len - 1]!;
	if (x >= last[0]) return last[1];

	for (let i = 0; i < len - 1; i += 1) {
		const a = curve[i]!;
		const b = curve[i + 1]!;
		if (x >= a[0] && x <= b[0]) {
			const span = b[0] - a[0];
			if (Math.abs(span) <= 1e-7) return a[1];
			const t = (x - a[0]) / span;
			return a[1] + (b[1] - a[1]) * t;
		}
	}
	return last[1];
}

function sampleGridPoint(
	positions: Float32Array,
	cols: number,
	rows: number,
	u: number,
	v: number,
): [number, number] {
	const fu = clamp(u, 0, 1) * cols;
	const fv = clamp(v, 0, 1) * rows;
	const c0 = Math.min(cols - 1, Math.floor(fu));
	const r0 = Math.min(rows - 1, Math.floor(fv));
	const c1 = c0 + 1;
	const r1 = r0 + 1;
	const tu = fu - c0;
	const tv = fv - r0;
	const stride = cols + 1;

	const i00 = (r0 * stride + c0) * 2;
	const i10 = (r0 * stride + c1) * 2;
	const i01 = (r1 * stride + c0) * 2;
	const i11 = (r1 * stride + c1) * 2;

	const w00 = (1 - tu) * (1 - tv);
	const w10 = tu * (1 - tv);
	const w01 = (1 - tu) * tv;
	const w11 = tu * tv;

	const x =
		(positions[i00] ?? 0) * w00 +
		(positions[i10] ?? 0) * w10 +
		(positions[i01] ?? 0) * w01 +
		(positions[i11] ?? 0) * w11;
	const y =
		(positions[i00 + 1] ?? 0) * w00 +
		(positions[i10 + 1] ?? 0) * w10 +
		(positions[i01 + 1] ?? 0) * w01 +
		(positions[i11 + 1] ?? 0) * w11;
	return [x, y];
}

function sampleGridTangentU(
	positions: Float32Array,
	cols: number,
	rows: number,
	u: number,
	v: number,
): [number, number] {
	const eps = 1 / Math.max(cols * 2, 4);
	const pA = sampleGridPoint(positions, cols, rows, clamp(u - eps, 0, 1), v);
	const pB = sampleGridPoint(positions, cols, rows, clamp(u + eps, 0, 1), v);
	return [pB[0] - pA[0], pB[1] - pA[1]];
}

function buildPartTemplate(part: RigPart): PartMeshTemplate {
	const cols = part.meshGrid.cols;
	const rows = part.meshGrid.rows;
	const vertexCount = (cols + 1) * (rows + 1);
	const restPositions = new Float32Array(vertexCount * 2);
	const uvs = new Float32Array(vertexCount * 2);

	let ptr = 0;
	for (let r = 0; r <= rows; r += 1) {
		const v = r / rows;
		const y = part.bounds.y + v * part.bounds.height;
		for (let c = 0; c <= cols; c += 1) {
			const u = c / cols;
			const x = part.bounds.x + u * part.bounds.width;
			restPositions[ptr] = x;
			restPositions[ptr + 1] = y;
			uvs[ptr] = u;
			uvs[ptr + 1] = v;
			ptr += 2;
		}
	}

	const indices = new Uint16Array(cols * rows * 6);
	let iPtr = 0;
	const stride = cols + 1;
	for (let r = 0; r < rows; r += 1) {
		for (let c = 0; c < cols; c += 1) {
			const a = r * stride + c;
			const b = a + 1;
			const d = (r + 1) * stride + c;
			const e = d + 1;
			indices[iPtr++] = a;
			indices[iPtr++] = d;
			indices[iPtr++] = b;
			indices[iPtr++] = b;
			indices[iPtr++] = d;
			indices[iPtr++] = e;
		}
	}

	const orderedDeformers = [...part.deformers].sort(
		(a, b) => DEFORMER_STAGE_ORDER[a.type] - DEFORMER_STAGE_ORDER[b.type],
	);

	return { part, orderedDeformers, cols, rows, vertexCount, restPositions, uvs, indices };
}

function sortTopologically(manifest: RigManifest): readonly RigPart[] {
	const byId = new Map<string, RigPart>();
	for (const part of manifest.parts) {
		byId.set(part.id, part);
	}
	const visited = new Set<string>();
	const ordered: RigPart[] = [];

	function visit(part: RigPart): void {
		if (visited.has(part.id)) return;
		visited.add(part.id);
		const parentId = part.parentId;
		if (parentId === 'head_root') {
			const torso = byId.get('torso');
			if (torso) visit(torso);
			const neck = byId.get('neck');
			if (neck) visit(neck);
		} else {
			const parent = byId.get(parentId);
			if (parent) visit(parent);
		}
		ordered.push(part);
	}

	const sortedByZ = [...manifest.parts].sort((a, b) => a.zIndex - b.zIndex);
	for (const part of sortedByZ) {
		visit(part);
	}
	return ordered;
}

export function createRigMeshTemplates(manifest: RigManifest): RigMeshTemplates {
	const topoParts = sortTopologically(manifest);
	const orderedParts = topoParts.map(buildPartTemplate);
	const byId = new Map<string, PartMeshTemplate>();
	for (const tpl of orderedParts) {
		byId.set(tpl.part.id, tpl);
	}

	const faceBase = byId.get(VIRTUAL_NODES.head_root.cylinderAxisPartId)?.part;
	const torso = byId.get(VIRTUAL_NODES.root.cylinderAxisPartId)?.part;
	if (!faceBase || !torso) {
		throw new Error('RigManifest must include face_base and torso for virtual node axes');
	}

	const mouthCavity = byId.get('mouth_cavity')?.part ?? byId.get('mouth_closed')?.part;
	const mouthAnchor: RigPivot = mouthCavity
		? {
				x: mouthCavity.bounds.x + mouthCavity.bounds.width * 0.5,
				y: mouthCavity.bounds.y + mouthCavity.bounds.height * 0.36,
		  }
		: { x: faceBase.pivot.x, y: faceBase.bounds.y + faceBase.bounds.height * 0.85 };

	const maxAngleDegByChain = new Map<string, number>();
	for (const chain of manifest.physicsChains) {
		maxAngleDegByChain.set(chain.id, chain.maxAngleDeg);
	}

	return {
		manifest,
		orderedParts,
		byId,
		headAxis: faceBase.pivot,
		bodyAxis: torso.pivot,
		headRadius: faceBase.bounds.width * 0.5,
		bodyRadius: torso.bounds.width * 0.5,
		maxAngleDegByChain,
		mouthAnchor,
	};
}

function getPartCurve(part: RigPart, curveRef?: string): readonly Point2D[] | undefined {
	if (!curveRef || curveRef === 'eyeCloseCurve') return part.eyeCloseCurve;
	if (curveRef === 'closeCurve') return part.closeCurve;
	return undefined;
}

function computeMultiSegmentPhysicsShift(
	deformer: Extract<RigDeformer, { readonly type: 'physicsBend' }>,
	u: number,
	v: number,
	templates: RigMeshTemplates,
	physicsAngles: Readonly<Record<string, number>>,
	segmentMap?: Readonly<Record<string, readonly [number, number, number]>>,
): [number, number] {
	const maxAngle = templates.maxAngleDegByChain.get(deformer.chainId) ?? 20;
	if (maxAngle <= 0) return [0, 0];
	const coord = deformer.uvAxis === 'u' ? u : v;
	const rawT = clamp(deformer.invertUv ? 1 - coord : coord, 0, 1);
	// 刘海发顶 (v <= 0.14) 稳固锚定不露秃额，中下段 (v = 0.35..0.96) 饱满释放柔性弧形摆动
	const isBangs = deformer.chainId === 'hair_bangs';
	const t = isBangs ? smoothstep(0.14, 0.94, rawT) : rawT;
	if (t <= 1e-6) return [0, 0];

	const segs = segmentMap?.[deformer.chainId];
	if (segs) {
		const r0 = clamp(segs[0] / maxAngle, -1, 1);
		const r1 = clamp(segs[1] / maxAngle, -1, 1);
		const r2 = clamp(segs[2] / maxAngle, -1, 1);
		if (Math.abs(r0) <= 1e-6 && Math.abs(r1) <= 1e-6 && Math.abs(r2) <= 1e-6) {
			return [0, 0];
		}
		const shiftRatio = isBangs
			? evalBezierPath1D(t, 0, r0 * 0.48, r1 * 0.86, r2)
			: evalBezierPath1D(t, 0, r0 * 0.34, r1 * 0.72, r2);
		const arcSign = deformer.invertUv ? 1 : -1;
		return [
			shiftRatio * deformer.maxShiftPx,
			arcSign * Math.abs(shiftRatio) * Math.abs(deformer.maxShiftPx) * PHYSICS_ARC_COMP,
		];
	}
	const angleDeg = physicsAngles[deformer.chainId] ?? 0;
	if (Math.abs(angleDeg) <= 1e-6) return [0, 0];
	const ratio = clamp(angleDeg / maxAngle, -1, 1);
	const w = isBangs ? Math.pow(t, 1.35) : t * t;
	const arcSign = deformer.invertUv ? 1 : -1;
	return [
		ratio * deformer.maxShiftPx * w,
		arcSign * Math.abs(ratio) * Math.abs(deformer.maxShiftPx) * PHYSICS_ARC_COMP * w,
	];
}

function computeMouthWeights(params: Readonly<Record<ModelParamId, number>>): {
	readonly closedAlpha: number;
	readonly openSuiteAlpha: number;
	readonly poutAlpha: number;
	readonly openY: number;
	readonly form: number;
} {
	const openY = clamp(params.ParamMouthOpenY, 0, 1);
	const form = clamp(params.ParamMouthForm, -1, 1);
	const openBlend = smoothstep(0.08, 0.18, openY);
	const poutForm = smoothstep(-0.30, -0.46, form);
	const poutAlpha = openBlend * poutForm;
	const closedAlpha = 1 - openBlend;
	const openSuiteAlpha = openBlend * (1 - poutForm);
	return { closedAlpha, openSuiteAlpha, poutAlpha, openY, form };
}

function resolveOpacity(part: RigPart, params: Readonly<Record<ModelParamId, number>>): number {
	if (part.opacityParam) {
		return clamp(params[part.opacityParam], 0, 1);
	}
	const id = part.id;
	if (id === 'eye_L_sclera' || id === 'eye_L_lashes_upper') {
		const open = clamp(params.ParamEyeROpen, 0, 1);
		return smoothstep(EYE_FADE_LOW, EYE_FADE_HIGH, open);
	}
	if (id === 'eye_R_sclera' || id === 'eye_R_lashes_upper') {
		const open = clamp(params.ParamEyeLOpen, 0, 1);
		return smoothstep(EYE_FADE_LOW, EYE_FADE_HIGH, open);
	}
	if (id === 'eye_L_lashes_lower') {
		const open = clamp(params.ParamEyeROpen, 0, 1);
		return smoothstep(LOWER_LASH_FADE_LOW, LOWER_LASH_FADE_HIGH, open);
	}
	if (id === 'eye_R_lashes_lower') {
		const open = clamp(params.ParamEyeLOpen, 0, 1);
		return smoothstep(LOWER_LASH_FADE_LOW, LOWER_LASH_FADE_HIGH, open);
	}
	if (id === 'eye_L_iris' || id === 'eye_L_highlights') {
		const open = clamp(params.ParamEyeROpen, 0, 1);
		return open <= EYE_FADE_LOW ? 0 : 1;
	}
	if (id === 'eye_R_iris' || id === 'eye_R_highlights') {
		const open = clamp(params.ParamEyeLOpen, 0, 1);
		return open <= EYE_FADE_LOW ? 0 : 1;
	}
	if (id === 'eye_L_closed') {
		const open = clamp(params.ParamEyeROpen, 0, 1);
		return 1 - smoothstep(EYE_FADE_LOW, EYE_CLOSED_FADE_HIGH, open);
	}
	if (id === 'eye_R_closed') {
		const open = clamp(params.ParamEyeLOpen, 0, 1);
		return 1 - smoothstep(EYE_FADE_LOW, EYE_CLOSED_FADE_HIGH, open);
	}

	if (
		id === 'mouth_closed' ||
		id === 'mouth_cavity' ||
		id === 'mouth_tongue' ||
		id === 'mouth_teeth' ||
		id === 'mouth_lip_open' ||
		id === 'mouth_pout'
	) {
		const m = computeMouthWeights(params);
		if (id === 'mouth_closed') return m.closedAlpha;
		if (id === 'mouth_pout') return m.poutAlpha;
		return m.openSuiteAlpha;
	}

	return part.defaultVisible ? 1 : 0;
}

function applySpecializedPreParallaxWarp(
	positions: Float32Array,
	uvs: Float32Array,
	part: RigPart,
	templates: RigMeshTemplates,
	params: Readonly<Record<ModelParamId, number>>,
	physicsAngles: Readonly<Record<string, number>>,
	segmentMap: Readonly<Record<string, readonly [number, number, number]>> | undefined,
	eyeJelly: EyeJellyOffsets | undefined,
): void {
	const id = part.id;
	const yawNorm = clamp(params.ParamAngleX / 30, -1, 1);
	const pitchNorm = clamp(params.ParamAngleY / 30, -1, 1);
	const bodyYawNorm = clamp(params.ParamBodyAngleX / 10, -1, 1);
	const bodyPitchNorm = clamp(params.ParamBodyAngleY / 10, -1, 1);
	const breath = clamp(params.ParamBreath, 0, 1);

	if (id === 'torso') {
		const grid = createTorsoBreathSurface4x4(
			bodyYawNorm,
			bodyPitchNorm,
			breath,
			part.bounds.width,
			part.bounds.height,
		);
		for (let i = 0; i < positions.length; i += 2) {
			const [ox, oy] = evalBezierSurface4x4(uvs[i] ?? 0.5, uvs[i + 1] ?? 0.5, grid.ctrlX, grid.ctrlY);
			positions[i] = (positions[i] ?? 0) + ox;
			positions[i + 1] = (positions[i + 1] ?? 0) + oy;
		}
		return;
	}

	if (id === 'neck') {
		const rollRad = (params.ParamAngleZ / 30) * 5.2 * DEG_TO_RAD;
		const headBendX = yawNorm * 5.0 + bodyYawNorm * 2.2;
		const headBendY = -pitchNorm * 2.4;
		for (let i = 0; i < positions.length; i += 2) {
			const v = clamp(uvs[i + 1] ?? 0.5, 0, 1);
			const topWeight = (1 - v) * (1 - v);
			const x = positions[i] ?? 0;
			const y = positions[i + 1] ?? 0;
			const rx = x - part.pivot.x;
			const ry = y - part.pivot.y;
			const a = rollRad * topWeight;
			const c = Math.cos(a);
			const s = Math.sin(a);
			positions[i] = part.pivot.x + rx * c - ry * s + headBendX * topWeight;
			positions[i + 1] = part.pivot.y + rx * s + ry * c + headBendY * topWeight;
		}
		return;
	}

	if (id === 'face_base') {
		if (Math.abs(yawNorm) <= 1e-5 && Math.abs(pitchNorm) <= 1e-5) return;
		const grid = createFaceContourSurface4x4(yawNorm, pitchNorm, part.bounds.width, part.bounds.height);
		for (let i = 0; i < positions.length; i += 2) {
			const [ox, oy] = evalBezierSurface4x4(uvs[i] ?? 0.5, uvs[i + 1] ?? 0.5, grid.ctrlX, grid.ctrlY);
			positions[i] = (positions[i] ?? 0) + ox;
			positions[i + 1] = (positions[i + 1] ?? 0) + oy;
		}
		return;
	}

	if (id === 'hair_back') {
		const segs = segmentMap?.hair_back;
		if (!segs) return;
		const maxAngle = templates.maxAngleDegByChain.get('hair_back') ?? 20;
		const grid = createHairBackWaveSurface4x4(segs, 4.5, maxAngle);
		for (let i = 0; i < positions.length; i += 2) {
			const [ox, oy] = evalBezierSurface4x4(uvs[i] ?? 0.5, uvs[i + 1] ?? 0.5, grid.ctrlX, grid.ctrlY);
			positions[i] = (positions[i] ?? 0) + ox;
			positions[i + 1] = (positions[i + 1] ?? 0) + oy;
		}
		return;
	}

	if (id === 'glasses') {
		// BUG-04: 低头俯视时温和上抬镜框并略展上缘，避免上框压进上眼眶与睫毛带
		if (pitchNorm >= 0) return;
		const downT = -pitchNorm;
		const yawBoost = 1 + 0.16 * Math.abs(yawNorm);
		for (let i = 0; i < positions.length; i += 2) {
			const v = clamp(uvs[i + 1] ?? 0.5, 0, 1);
			const topEase = 1 - v;
			const liftY = -downT * (GLASSES_DOWN_PITCH_LIFT_PX * yawBoost + 2.8 * topEase);
			positions[i + 1] = (positions[i + 1] ?? 0) + liftY;
		}
		return;
	}

	if (id === 'eye_L_sclera' || id === 'eye_R_sclera') {
		// BUG-01: 笑眼时仅对下眼白边缘 (v -> 1) 柔和月牙上抬，保持上缘贴牢上睫毛不裂出上眼白
		const isScreenLeft = id === 'eye_L_sclera';
		const open = clamp(isScreenLeft ? params.ParamEyeROpen : params.ParamEyeLOpen, 0, 1);
		const smile = clamp(isScreenLeft ? params.ParamEyeRSmile : params.ParamEyeLSmile, 0, 1);
		if (smile <= 1e-4 || open <= 1e-4) return;
		for (let i = 0; i < positions.length; i += 2) {
			const u = clamp(uvs[i] ?? 0.5, 0, 1);
			const v = clamp(uvs[i + 1] ?? 0.5, 0, 1);
			const t = 2 * u - 1;
			const arch = 1 - t * t;
			const lowerWeight = v * v;
			const upperWeight = (1 - v) * (1 - v);
			const lowerLift = -smile * open * lowerWeight * (2.6 + 4.4 * arch);
			const upperEase = -smile * open * upperWeight * 0.7 * arch;
			positions[i + 1] = (positions[i + 1] ?? 0) + lowerLift + upperEase;
		}
		return;
	}

	if (id === 'eye_L_lashes_lower' || id === 'eye_R_lashes_lower') {
		// BUG-01: 下睫毛与眼白下缘严格同步形成温柔笑眼月牙底弧，杜绝发白毛边
		const isScreenLeft = id === 'eye_L_lashes_lower';
		const open = clamp(isScreenLeft ? params.ParamEyeROpen : params.ParamEyeLOpen, 0, 1);
		const smile = clamp(isScreenLeft ? params.ParamEyeRSmile : params.ParamEyeLSmile, 0, 1);
		if (smile <= 1e-4 || open <= 1e-4) return;
		for (let i = 0; i < positions.length; i += 2) {
			const u = clamp(uvs[i] ?? 0.5, 0, 1);
			const t = 2 * u - 1;
			const arch = 1 - t * t;
			const liftY = -smile * open * (2.2 + 3.8 * arch);
			positions[i + 1] = (positions[i + 1] ?? 0) + liftY;
		}
		return;
	}

	if (id === 'eye_L_closed' || id === 'eye_R_closed') {
		const isScreenLeft = id === 'eye_L_closed';
		const smile = clamp(isScreenLeft ? params.ParamEyeRSmile : params.ParamEyeLSmile, 0, 1);
		if (smile <= 1e-4) return;
		const liftY = -1.8 * smile;
		for (let i = 0; i < positions.length; i += 2) {
			const u = uvs[i] ?? 0.5;
			const arcY = evalClosedSmileArc1D(u, isScreenLeft, smile);
			positions[i + 1] = (positions[i + 1] ?? 0) + liftY + arcY;
		}
		return;
	}

	if (id === 'brow_L' || id === 'brow_R') {
		const isScreenLeft = id === 'brow_L';
		const browY = isScreenLeft ? params.ParamBrowRY : params.ParamBrowLY;
		const browAngle = isScreenLeft ? params.ParamBrowRAngle : params.ParamBrowLAngle;
		if (Math.abs(browY) <= 1e-5 && Math.abs(browAngle) <= 1e-5) return;
		for (let i = 0; i < positions.length; i += 2) {
			const dy = evalBrowCurve1D(uvs[i] ?? 0.5, isScreenLeft, browY, browAngle);
			positions[i + 1] = (positions[i + 1] ?? 0) + dy;
		}
		return;
	}

	if (id === 'eye_L_lashes_upper' || id === 'eye_R_lashes_upper') {
		const isScreenLeft = id === 'eye_L_lashes_upper';
		const open = clamp(isScreenLeft ? params.ParamEyeROpen : params.ParamEyeLOpen, 0, 1);
		const smile = clamp(isScreenLeft ? params.ParamEyeRSmile : params.ParamEyeLSmile, 0, 1);
		const jelly = isScreenLeft ? eyeJelly?.screenLeft : eyeJelly?.screenRight;
		const wingLag = (jelly?.[1] ?? 0) * 0.85;
		for (let i = 0; i < positions.length; i += 2) {
			const dy = evalUpperLashArc1D(uvs[i] ?? 0.5, isScreenLeft, open, smile, wingLag);
			positions[i + 1] = (positions[i + 1] ?? 0) + dy;
		}
		return;
	}

	if (id === 'eye_L_crease' || id === 'eye_R_crease') {
		const open = clamp(id === 'eye_L_crease' ? params.ParamEyeROpen : params.ParamEyeLOpen, 0, 1);
		const drop = (1 - open) * 3.6;
		if (Math.abs(drop) <= 1e-5) return;
		for (let i = 0; i < positions.length; i += 2) {
			positions[i + 1] = (positions[i + 1] ?? 0) + drop;
		}
		return;
	}

	if (id === 'eye_L_iris' || id === 'eye_R_iris') {
		const isScreenLeft = id === 'eye_L_iris';
		const open = clamp(isScreenLeft ? params.ParamEyeROpen : params.ParamEyeLOpen, 0, 1);
		const smile = clamp(isScreenLeft ? params.ParamEyeRSmile : params.ParamEyeLSmile, 0, 1);
		const jelly = isScreenLeft ? eyeJelly?.screenLeft : eyeJelly?.screenRight;
		const ox = jelly ? jelly[0] * 0.3 : 0;
		const oy = (jelly ? jelly[1] * 0.3 : 0) - smile * open * 1.1;
		if (Math.abs(ox) <= 1e-6 && Math.abs(oy) <= 1e-6) return;
		for (let i = 0; i < positions.length; i += 2) {
			positions[i] = (positions[i] ?? 0) + ox;
			positions[i + 1] = (positions[i + 1] ?? 0) + oy;
		}
		return;
	}

	if (id === 'eye_L_highlights' || id === 'eye_R_highlights') {
		const isScreenLeft = id === 'eye_L_highlights';
		const open = clamp(isScreenLeft ? params.ParamEyeROpen : params.ParamEyeLOpen, 0, 1);
		const smile = clamp(isScreenLeft ? params.ParamEyeRSmile : params.ParamEyeLSmile, 0, 1);
		const jelly = isScreenLeft ? eyeJelly?.screenLeft : eyeJelly?.screenRight;
		const ox = jelly ? jelly[0] : 0;
		const oy = (jelly ? jelly[1] : 0) - smile * open * 1.1;
		if (Math.abs(ox) <= 1e-6 && Math.abs(oy) <= 1e-6) return;
		for (let i = 0; i < positions.length; i += 2) {
			positions[i] = (positions[i] ?? 0) + ox;
			positions[i + 1] = (positions[i + 1] ?? 0) + oy;
		}
		return;
	}

	if (id === 'mouth_closed') {
		const form = clamp(params.ParamMouthForm, -1, 1);
		if (Math.abs(form) <= 1e-5) return;
		// BUG-05: 单源柔和微笑曲线 + 微笑横向舒展，杜绝双叠加缩成窄尖 V 勾
		const sx = form >= 0 ? 1 + 0.16 * form : 1 + 0.08 * form;
		const px = part.pivot.x;
		for (let i = 0; i < positions.length; i += 2) {
			positions[i] = px + ((positions[i] ?? 0) - px) * sx;
			positions[i + 1] = (positions[i + 1] ?? 0) + evalMouthCurve1D(uvs[i] ?? 0.5, form, 0);
		}
		return;
	}

	if (id === 'mouth_pout') {
		const openY = clamp(params.ParamMouthOpenY, 0, 1);
		const sx = 0.65 + 0.40 * openY;
		const sy = 0.55 + 0.50 * openY;
		const { x: px, y: py } = templates.mouthAnchor;
		for (let i = 0; i < positions.length; i += 2) {
			positions[i] = px + ((positions[i] ?? 0) - px) * sx;
			positions[i + 1] = py + ((positions[i + 1] ?? 0) - py) * sy;
		}
		return;
	}

	if (
		id === 'mouth_cavity' ||
		id === 'mouth_tongue' ||
		id === 'mouth_teeth' ||
		id === 'mouth_lip_open'
	) {
		const openY = clamp(params.ParamMouthOpenY, 0, 1);
		const form = clamp(params.ParamMouthForm, -1, 1);
		const { x: ax, y: ay } = templates.mouthAnchor;
		const sx = 0.78 + 0.26 * ((form + 1) * 0.5);
		const sy = 0.22 + 0.88 * openY;
		const tongueExtraY = id === 'mouth_tongue' ? (1 - openY) * 1.4 : 0;
		const teethExtraY = id === 'mouth_teeth' ? -0.6 * (1 - openY) : 0;
		const extraY = tongueExtraY + teethExtraY;

		for (let i = 0; i < positions.length; i += 2) {
			const u = uvs[i] ?? 0.5;
			const x = positions[i] ?? 0;
			const y = positions[i + 1] ?? 0;
			const curveY = evalMouthCurve1D(u, form, openY) * 0.65;
			positions[i] = ax + (x - ax) * sx;
			positions[i + 1] = ay + (y - ay) * sy + curveY + extraY;
		}
		return;
	}

	void physicsAngles;
}

function applyDeformerToVertices(
	positions: Float32Array,
	uvs: Float32Array,
	part: RigPart,
	deformer: RigDeformer,
	templates: RigMeshTemplates,
	params: Readonly<Record<ModelParamId, number>>,
	physicsAngles: Readonly<Record<string, number>>,
	segmentMap: Readonly<Record<string, readonly [number, number, number]>> | undefined,
	rigidOut: { dx: number; dy: number; angleRad: number },
): void {
	switch (deformer.type) {
		case 'squashToCurve': {
			const curve = getPartCurve(part, deformer.curveRef);
			if (!curve) return;
			const raw = clamp(params[deformer.param], 0, 1);
			const squash = deformer.invert ? 1 - raw : raw;
			if (squash <= 1e-6) return;
			const minT = deformer.minThickness ?? 0;
			const keep = 1 - squash * (1 - minT);
			const midY = part.bounds.y + part.bounds.height * 0.5;
			for (let i = 0; i < positions.length; i += 2) {
				const x = positions[i] ?? 0;
				const y = positions[i + 1] ?? 0;
				const curveY = sampleCurveY(curve, x);
				const centerY = midY + squash * (curveY - midY);
				positions[i + 1] = centerY + (y - midY) * keep;
			}
			return;
		}
		case 'bendCurve': {
			const val = params[deformer.param];
			if (Math.abs(val) <= 1e-6) return;
			const bendEnds = deformer.param === 'ParamMouthForm';
			for (let i = 0; i < positions.length; i += 2) {
				const u = uvs[i] ?? 0.5;
				const t = 2 * u - 1;
				const factor = bendEnds ? t * t : 1 - t * t;
				positions[i + 1] = (positions[i + 1] ?? 0) + deformer.amplitudePx * val * factor;
			}
			return;
		}
		case 'scale': {
			const delta = params[deformer.param] - (deformer.base ?? 0);
			if (Math.abs(delta) <= 1e-6) return;
			const sx = 1 + delta * deformer.x;
			const sy = 1 + delta * deformer.y;
			const { x: px, y: py } = part.pivot;
			for (let i = 0; i < positions.length; i += 2) {
				positions[i] = px + ((positions[i] ?? 0) - px) * sx;
				positions[i + 1] = py + ((positions[i + 1] ?? 0) - py) * sy;
			}
			return;
		}
		case 'translate': {
			const val = params[deformer.param];
			const dx = val * deformer.x;
			const dy = val * deformer.y;
			if (Math.abs(dx) <= 1e-6 && Math.abs(dy) <= 1e-6) return;
			rigidOut.dx += dx;
			rigidOut.dy += dy;
			for (let i = 0; i < positions.length; i += 2) {
				positions[i] = (positions[i] ?? 0) + dx;
				positions[i + 1] = (positions[i + 1] ?? 0) + dy;
			}
			return;
		}
		case 'physicsBend': {
			for (let i = 0; i < positions.length; i += 2) {
				const [dx, dy] = computeMultiSegmentPhysicsShift(
					deformer,
					uvs[i] ?? 0,
					uvs[i + 1] ?? 0,
					templates,
					physicsAngles,
					segmentMap,
				);
				positions[i] = (positions[i] ?? 0) + dx;
				positions[i + 1] = (positions[i + 1] ?? 0) + dy;
			}
			return;
		}
		case 'yawPitchParallax': {
			if (part.rigidFollowParent) return;
			const isBody = deformer.source === 'body';
			const { meta } = templates.manifest;
			const normX = clamp(
				(isBody ? params.ParamBodyAngleX : params.ParamAngleX) / (isBody ? 10 : 30),
				-1,
				1,
			);
			const normY = clamp(
				(isBody ? params.ParamBodyAngleY : params.ParamAngleY) / (isBody ? 10 : 30),
				-1,
				1,
			);
			if (Math.abs(normX) <= 1e-6 && Math.abs(normY) <= 1e-6) return;

			const yawRad = normX * (isBody ? meta.bodyMaxYawDeg : meta.maxYawDeg) * DEG_TO_RAD;
			const pitchRad = normY * (isBody ? meta.bodyMaxPitchDeg : meta.maxPitchDeg) * DEG_TO_RAD;
			const axis = isBody ? templates.bodyAxis : templates.headAxis;
			const radius = isBody ? templates.bodyRadius : templates.headRadius;

			const sinYaw = Math.sin(yawRad);
			const cosYaw = Math.cos(yawRad);
			const sinPitch = Math.sin(pitchRad);
			const cosPitch = Math.cos(pitchRad);

			const isGlasses = part.id === 'glasses';
			const isNose = part.id === 'nose';
			const isEar = part.id === 'ear_L' || part.id === 'ear_R';
			const isBackHair = !isBody && deformer.depth < 0 && part.id === 'hair_back';
			const isSideHair = !isBody && (part.id === 'hair_side_L' || part.id === 'hair_side_R');
			const isBangs = !isBody && part.id === 'hair_bangs';

			if (isEar) {
				// 真正的 2.5D 头侧耳朵透视跟随：
				// 1) 俯仰反向 3D 视差（耳在转轴后方，抬头下沉、低头上抬）+ 绕耳根轻倾转与纵向透视压缩
				// 2) 转头左右镜像非对称：近侧耳紧咬脸颊内延舌片并外廓微展饱满，远侧耳绕耳根大幅水平压扁并顺滑收隐入脸后
				const sideSign = part.id === 'ear_L' ? -1 : 1;
				const turnFactor = sideSign * normX;
				const nearT = Math.max(0, -turnFactor);
				const farT = Math.max(0, turnFactor);

				const earDepthX = EAR_NEAR_DEPTH_X * nearT + EAR_FAR_DEPTH_X * farT;
				const headSquashX = 1 - 0.05 * (1 - cosYaw);
				const headSquashY = 1 - 0.06 * (1 - cosPitch);
				const dxP = part.pivot.x - axis.x;
				const dyP = part.pivot.y - axis.y;
				const newPivotX =
					axis.x + dxP * headSquashX + earDepthX * sinYaw * radius * PARALLAX_GAIN_X;
				const newPivotY =
					axis.y + dyP * headSquashY - EAR_DEPTH_Y * sinPitch * radius * PARALLAX_GAIN_Y;

				const outerScaleX = 1 + EAR_NEAR_OUTER_SCALE_X * nearT - EAR_FAR_SQUASH_X * farT;
				const innerScaleX = 1 + EAR_NEAR_INNER_TAB_SCALE_X * nearT - EAR_FAR_SQUASH_X * farT;
				const scaleY = 1 - EAR_FAR_SQUASH_Y * farT - EAR_PITCH_SQUASH_Y * Math.abs(normY);

				const tiltRad =
					(sideSign * normY * EAR_PITCH_TILT_DEG - sideSign * normX * EAR_YAW_TILT_DEG) *
					DEG_TO_RAD;
				const cosT = Math.cos(tiltRad);
				const sinT = Math.sin(tiltRad);
				const outerSpanRef = Math.max(part.bounds.width * 0.5, 20);

				for (let i = 0; i < positions.length; i += 2) {
					const lx = (positions[i] ?? 0) - part.pivot.x;
					const ly = (positions[i + 1] ?? 0) - part.pivot.y;
					const isOuterSide = lx * sideSign >= 0;
					const sx = isOuterSide ? outerScaleX : innerScaleX;
					const sxLx = lx * sx;
					const outerFrac = clamp((lx * sideSign) / outerSpanRef, 0, 1);
					const syLy = ly * scaleY + normY * EAR_PITCH_OUTER_SHEAR_PX * outerFrac;

					positions[i] = newPivotX + sxLx * cosT - syLy * sinT;
					positions[i + 1] = newPivotY + sxLx * sinT + syLy * cosT;
				}
				return;
			}

			let baseDepthX = deformer.depth;
			let baseDepthY = deformer.depth;
			if (isGlasses) {
				baseDepthX = Math.min(deformer.depth, GLASSES_MAX_DEPTH_X);
				baseDepthY = GLASSES_DEPTH_Y;
			} else if (isNose) {
				baseDepthX = NOSE_DEPTH_X;
				baseDepthY = NOSE_DEPTH_Y;
			}

			const scaleCosX = 1 - deformer.cylinderSquash * (1 - cosYaw);
			const scaleCosY = 1 - deformer.cylinderSquash * (1 - cosPitch);

			for (let i = 0; i < positions.length; i += 2) {
				const x = positions[i] ?? 0;
				const y = positions[i + 1] ?? 0;
				const dx = x - axis.x;
				const dy = y - axis.y;
				const rx = clamp(dx / radius, -1.5, 1.5);
				const ry = clamp(dy / radius, -1.5, 1.5);

				let depthX = baseDepthX;
				let depthY = baseDepthY;
				if (isBangs) {
					// 发顶根部 (v=0..0.28) 与侧发收敛至同一公共发顶深度，消除发顶双层台阶；额中至发梢自然展开立体前景深度
					const v = clamp(uvs[i + 1] ?? 0.5, 0, 1);
					const crownBlend = smoothstep(0.0, 0.28, v);
					depthX = HAIR_CROWN_SHARED_DEPTH_X + (baseDepthX - HAIR_CROWN_SHARED_DEPTH_X) * crownBlend;
					depthY = HAIR_CROWN_SHARED_DEPTH_Y + (baseDepthY - HAIR_CROWN_SHARED_DEPTH_Y) * crownBlend;
				} else if (isSideHair) {
					const v = clamp(uvs[i + 1] ?? 0.5, 0, 1);
					const crownBlend = smoothstep(0.0, 0.24, v);
					depthX = HAIR_CROWN_SHARED_DEPTH_X + (baseDepthX - HAIR_CROWN_SHARED_DEPTH_X) * crownBlend;
					depthY = HAIR_CROWN_SHARED_DEPTH_Y + (baseDepthY - HAIR_CROWN_SHARED_DEPTH_Y) * crownBlend;
				} else if (isBackHair) {
					const v = clamp(uvs[i + 1] ?? 0.5, 0, 1);
					const tX = smoothstep(0.12, 0.56, v);
					depthX = HAIR_BACK_CROWN_DEPTH_X + (deformer.depth - HAIR_BACK_CROWN_DEPTH_X) * tX;
					if (sinPitch < 0) {
						const tDown = smoothstep(0.05, 0.78, v);
						depthY =
							HAIR_BACK_DOWN_CROWN_DEPTH_Y +
							(HAIR_BACK_DOWN_TIP_DEPTH_Y - HAIR_BACK_DOWN_CROWN_DEPTH_Y) * tDown;
					} else {
						const tUp = smoothstep(0.0, 0.5, v);
						depthY =
							HAIR_BACK_UP_CROWN_DEPTH_Y +
							(deformer.depth - HAIR_BACK_UP_CROWN_DEPTH_Y) * tUp;
					}
				}

				const dxParallax = depthX * sinYaw * radius * PARALLAX_GAIN_X;
				const dyParallax = -depthY * sinPitch * radius * PARALLAX_GAIN_Y;
				let factorX = scaleCosX - CYLINDER_ASYM_X * deformer.cylinderSquash * sinYaw * rx;
				// BUG-02: 后发与侧发绝不因不对称圆柱缩放把背侧发丝向外膨胀扯成硬三角翼
				if (isBackHair || isSideHair) {
					factorX = Math.min(1.0, factorX);
				}
				const factorY = scaleCosY + CYLINDER_ASYM_Y * deformer.cylinderSquash * sinPitch * ry;

				positions[i] = axis.x + dx * factorX + dxParallax;
				positions[i + 1] = axis.y + dy * factorY + dyParallax;
			}
			return;
		}
		case 'rotate': {
			const angleRad = params[deformer.param] * deformer.degPerUnit * DEG_TO_RAD;
			if (Math.abs(angleRad) <= 1e-6) return;
			rigidOut.angleRad += angleRad;
			const { x: px, y: py } = part.pivot;
			const c = Math.cos(angleRad);
			const s = Math.sin(angleRad);
			for (let i = 0; i < positions.length; i += 2) {
				const rx = (positions[i] ?? 0) - px;
				const ry = (positions[i + 1] ?? 0) - py;
				positions[i] = px + rx * c - ry * s;
				positions[i + 1] = py + rx * s + ry * c;
			}
			return;
		}
	}
}

function sampleParentPhysicsOffset(
	parentPart: RigPart | undefined,
	childPivot: RigPivot,
	templates: RigMeshTemplates,
	physicsAngles: Readonly<Record<string, number>>,
	segmentMap: Readonly<Record<string, readonly [number, number, number]>> | undefined,
): [number, number] {
	if (!parentPart) return [0, 0];
	let dxTotal = 0;
	let dyTotal = 0;
	const u = clamp((childPivot.x - parentPart.bounds.x) / parentPart.bounds.width, 0, 1);
	const v = clamp((childPivot.y - parentPart.bounds.y) / parentPart.bounds.height, 0, 1);
	for (const deformer of parentPart.deformers) {
		if (deformer.type !== 'physicsBend') continue;
		const [dx, dy] = computeMultiSegmentPhysicsShift(
			deformer,
			u,
			v,
			templates,
			physicsAngles,
			segmentMap,
		);
		dxTotal += dx;
		dyTotal += dy;
	}
	return [dxTotal, dyTotal];
}

function evalIdleBreezeWave(timeSec: number, breath: number, phaseOffset: number): number {
	return (
		0.52 * Math.sin(timeSec * 1.35 + phaseOffset) +
		0.31 * Math.sin(timeSec * 2.17 + phaseOffset * 1.7 + 0.8) +
		0.17 * Math.cos(timeSec * 0.78 + phaseOffset * 0.6) +
		0.22 * (breath - 0.5)
	);
}

function applyHairIdleBreeze(
	positions: Float32Array,
	uvs: Float32Array,
	part: RigPart,
	breath: number,
	breezeTimeSec: number,
	physicsScale: number,
): void {
	if (physicsScale <= 1e-5 || !Number.isFinite(breezeTimeSec)) return;
	const id = part.id;
	let ampX = 0;
	let phase = 0;
	let invertV = false;
	let startV = 0.16;

	if (id === 'hair_bangs') {
		ampX = 3.6;
		phase = 0.0;
		startV = 0.16;
	} else if (id === 'hair_side_L') {
		ampX = 3.8;
		phase = 0.55;
		startV = 0.16;
	} else if (id === 'hair_side_R') {
		ampX = 3.8;
		phase = 0.85;
		startV = 0.16;
	} else if (id === 'hair_back') {
		ampX = 3.2;
		phase = 1.25;
		startV = 0.20;
	} else if (id === 'ahoge') {
		ampX = 4.6;
		phase = -0.35;
		invertV = true;
		startV = 0.12;
	} else {
		return;
	}

	const scale = clamp(physicsScale, 0, 2);
	const baseWave = evalIdleBreezeWave(breezeTimeSec, breath, phase) * ampX * scale;
	const secondaryWave =
		Math.sin(breezeTimeSec * 1.9 + phase + 1.3) * ampX * 0.28 * scale;

	for (let i = 0; i < positions.length; i += 2) {
		const u = clamp(uvs[i] ?? 0.5, 0, 1);
		const rawV = clamp(uvs[i + 1] ?? 0, 0, 1);
		const coord = invertV ? 1 - rawV : rawV;
		const w = smoothstep(startV, 0.96, coord);
		if (w <= 1e-5) continue;
		// 细微水平相位差让每簇发梢错落微拂，而非整片僵硬左右平移
		const strandShift = baseWave + secondaryWave * Math.sin((u - 0.5) * Math.PI);
		const dx = strandShift * w;
		const dy = (invertV ? 1 : -1) * Math.abs(dx) * 0.12;
		positions[i] = (positions[i] ?? 0) + dx;
		positions[i + 1] = (positions[i + 1] ?? 0) + dy;
	}
}

function applyHairGravityCounterDroop(
	positions: Float32Array,
	uvs: Float32Array,
	part: RigPart,
	headAngleRad: number,
): void {
	if (Math.abs(headAngleRad) <= 1e-4) return;
	const id = part.id;

	// 刘海歪头重力侧偏：发根紧咬发顶，中下段发梢顺重力平滑滑偏至低侧额角
	if (id === 'hair_bangs') {
		const sinA = Math.sin(headAngleRad);
		const absSin = Math.abs(sinA);
		const rootX = part.pivot.x;
		const rootY = part.pivot.y;
		for (let i = 0; i < positions.length; i += 2) {
			const v = clamp(uvs[i + 1] ?? 0, 0, 1);
			const w = smoothstep(0.18, 0.96, v);
			if (w <= 1e-5) continue;
			const counterAngle = -headAngleRad * 0.18 * w;
			const c = Math.cos(counterAngle);
			const s = Math.sin(counterAngle);
			const rx = (positions[i] ?? 0) - rootX;
			const ry = (positions[i + 1] ?? 0) - rootY;
			const sideDriftX = sinA * 12.5 * w;
			const dropY = absSin * 2.4 * w;
			positions[i] = rootX + rx * c - ry * s + sideDriftX;
			positions[i + 1] = rootY + rx * s + ry * c + dropY;
		}
		return;
	}

	if (id !== 'hair_back' && id !== 'hair_side_L' && id !== 'hair_side_R') return;

	// BUG-02: 歪头时对中下部发丝施加重力反旋垂落补偿，高侧悬空发尾垂落更强，发根紧咬头皮
	const isBack = id === 'hair_back';
	const isHighSide =
		(id === 'hair_side_R' && headAngleRad < 0) || (id === 'hair_side_L' && headAngleRad > 0);
	const droopGain = isBack ? 0.62 : isHighSide ? 0.64 : 0.44;
	const rootX = part.pivot.x;
	const rootY = isBack ? part.bounds.y + part.bounds.height * 0.22 : part.pivot.y;
	const absAngle = Math.abs(headAngleRad);

	for (let i = 0; i < positions.length; i += 2) {
		const v = clamp(uvs[i + 1] ?? 0, 0, 1);
		const w = smoothstep(0.16, 0.96, v);
		if (w <= 1e-5) continue;
		const counterAngle = -headAngleRad * droopGain * w;
		const c = Math.cos(counterAngle);
		const s = Math.sin(counterAngle);
		const rx = (positions[i] ?? 0) - rootX;
		const ry = (positions[i + 1] ?? 0) - rootY;
		// 轻微重力下沉补偿让发尾自然贴肩垂坠
		const gravityDropY = absAngle * (isBack ? 10 : 7) * w;
		positions[i] = rootX + rx * c - ry * s;
		positions[i + 1] = rootY + rx * s + ry * c + gravityDropY;
	}
}

export function evaluateRigMeshes(
	templates: RigMeshTemplates,
	params: Readonly<Record<ModelParamId, number>>,
	physicsAngles: Readonly<Record<string, number>> = {},
	physicsSnapshot?: PhysicsFrameSnapshot,
	options?: EvaluateRigOptions,
): EvaluatedRigFrame {
	const effectiveAngles = physicsSnapshot?.angles ?? physicsAngles;
	const segmentMap = physicsSnapshot?.segments;
	const eyeJelly = physicsSnapshot?.eyeJelly;
	const breezeTimeSec = options?.breezeTimeSec ?? 0;
	const breezePhysicsScale = options?.physicsScale ?? 0;
	const breathValue = clamp(params.ParamBreath, 0, 1);

	const nodeRigid = new Map<string, RigidTransform2D>();
	nodeRigid.set('root', IDENTITY_RIGID);

	const evaluatedById = new Map<string, EvaluatedPartMesh>();
	const evaluatedList: EvaluatedPartMesh[] = [];

	const headSpec = VIRTUAL_NODES.head_root;
	const headAngleRad =
		headSpec.rotateParam !== null
			? params[headSpec.rotateParam] * headSpec.rotateDegPerUnit * DEG_TO_RAD
			: 0;

	let liveHeadPivot: RigPivot = templates.headAxis;

	function ensureHeadRootRigid(): RigidTransform2D {
		const cached = nodeRigid.get('head_root');
		if (cached) return cached;

		const torsoRigid = nodeRigid.get('torso') ?? IDENTITY_RIGID;
		const neckEval = evaluatedById.get('neck');
		const neckTpl = templates.byId.get('neck');

		let fkDx = 0;
		let fkDy = 0;
		// BUG-02: 歪头时将有效旋转轴平滑下移至接近寰枕关节 (headAxis.y + HEAD_ROLL_PIVOT_DROP_Y)，
		// 消除下巴相对颈柱甩移偏滑，同时保持 head_root 纯旋转角严格等于 ParamAngleZ
		const rollCompDx = Math.sin(headAngleRad) * HEAD_ROLL_PIVOT_DROP_Y;
		const rollCompDy = (1 - Math.cos(headAngleRad)) * HEAD_ROLL_PIVOT_DROP_Y;

		if (neckEval && neckTpl) {
			const restTop = sampleGridPoint(neckTpl.restPositions, neckTpl.cols, neckTpl.rows, 0.5, 0.14);
			const liveTop = sampleGridPoint(neckEval.positions, neckTpl.cols, neckTpl.rows, 0.5, 0.14);
			const torsoRestTopX =
				restTop[0] * Math.cos(torsoRigid.angleRad) -
				restTop[1] * Math.sin(torsoRigid.angleRad) +
				torsoRigid.tx;
			const torsoRestTopY =
				restTop[0] * Math.sin(torsoRigid.angleRad) +
				restTop[1] * Math.cos(torsoRigid.angleRad) +
				torsoRigid.ty;
			fkDx = (liveTop[0] - torsoRestTopX) * 0.65 + rollCompDx;
			fkDy = (liveTop[1] - torsoRestTopY) * 0.65 + rollCompDy;
			liveHeadPivot = {
				x: templates.headAxis.x + (liveTop[0] - restTop[0]) * 0.65 + rollCompDx,
				y: templates.headAxis.y + (liveTop[1] - restTop[1]) * 0.65 + rollCompDy,
			};
		} else {
			fkDx = rollCompDx;
			fkDy = rollCompDy;
			liveHeadPivot = {
				x: templates.headAxis.x + rollCompDx,
				y: templates.headAxis.y + rollCompDy,
			};
		}

		const headLocalRigid = makeRigidAroundPivot(
			templates.headAxis.x,
			templates.headAxis.y,
			headAngleRad,
			fkDx,
			fkDy,
		);
		const combined = composeRigid(torsoRigid, headLocalRigid);
		nodeRigid.set('head_root', combined);
		return combined;
	}

	for (const tpl of templates.orderedParts) {
		const { part } = tpl;
		const positions = new Float32Array(tpl.restPositions);
		const opacity = resolveOpacity(part, params);
		const visible = opacity > 1e-4;

		if (part.rigidFollowParent) {
			const parentEval = evaluatedById.get(part.parentId);
			const parentTpl = templates.byId.get(part.parentId);
			if (parentEval && parentTpl) {
				const anchor = part.anchorUv ?? [0.5, 0.5];
				const p0 = sampleGridPoint(
					parentTpl.restPositions,
					parentTpl.cols,
					parentTpl.rows,
					anchor[0],
					anchor[1],
				);
				const p1 = sampleGridPoint(
					parentEval.positions,
					parentTpl.cols,
					parentTpl.rows,
					anchor[0],
					anchor[1],
				);
				const t0 = sampleGridTangentU(
					parentTpl.restPositions,
					parentTpl.cols,
					parentTpl.rows,
					anchor[0],
					anchor[1],
				);
				const t1 = sampleGridTangentU(
					parentEval.positions,
					parentTpl.cols,
					parentTpl.rows,
					anchor[0],
					anchor[1],
				);
				const dTheta = Math.atan2(t1[1], t1[0]) - Math.atan2(t0[1], t0[0]);
				const followRigid = makeRigidAroundPivot(
					p0[0],
					p0[1],
					dTheta,
					p1[0] - p0[0],
					p1[1] - p0[1],
				);
				applyRigidToPositions(positions, followRigid);
				nodeRigid.set(part.id, followRigid);
				const evaluated: EvaluatedPartMesh = {
					part,
					positions,
					uvs: tpl.uvs,
					indices: tpl.indices,
					opacity,
					visible,
					worldRigid: followRigid,
				};
				evaluatedById.set(part.id, evaluated);
				evaluatedList.push(evaluated);
				continue;
			}
		}

		const baseParentRigid =
			part.parentId === 'head_root'
				? ensureHeadRootRigid()
				: (nodeRigid.get(part.parentId) ?? IDENTITY_RIGID);

		const parentPart = templates.byId.get(part.parentId)?.part;
		const [physDx, physDy] = sampleParentPhysicsOffset(
			parentPart,
			part.pivot,
			templates,
			effectiveAngles,
			segmentMap,
		);
		const parentRigid =
			physDx !== 0 || physDy !== 0
				? composeRigid(baseParentRigid, { tx: physDx, ty: physDy, angleRad: 0 })
				: baseParentRigid;

		const localRigidAcc = { dx: 0, dy: 0, angleRad: 0 };
		let preWarpApplied = false;
		for (const deformer of tpl.orderedDeformers) {
			if (!preWarpApplied && deformer.type === 'yawPitchParallax') {
				applySpecializedPreParallaxWarp(
					positions,
					tpl.uvs,
					part,
					templates,
					params,
					effectiveAngles,
					segmentMap,
					eyeJelly,
				);
				preWarpApplied = true;
			}
			applyDeformerToVertices(
				positions,
				tpl.uvs,
				part,
				deformer,
				templates,
				params,
				effectiveAngles,
				segmentMap,
				localRigidAcc,
			);
		}
		if (!preWarpApplied) {
			applySpecializedPreParallaxWarp(
				positions,
				tpl.uvs,
				part,
				templates,
				params,
				effectiveAngles,
				segmentMap,
				eyeJelly,
			);
		}

		if (part.parentId === 'head_root') {
			applyHairIdleBreeze(
				positions,
				tpl.uvs,
				part,
				breathValue,
				breezeTimeSec,
				breezePhysicsScale,
			);
			applyHairGravityCounterDroop(positions, tpl.uvs, part, headAngleRad);
		}
		applyRigidToPositions(positions, parentRigid);

		const localRigid = makeRigidAroundPivot(
			part.pivot.x,
			part.pivot.y,
			localRigidAcc.angleRad,
			localRigidAcc.dx,
			localRigidAcc.dy,
		);
		const worldRigid = composeRigid(parentRigid, localRigid);
		nodeRigid.set(part.id, worldRigid);

		const evaluated: EvaluatedPartMesh = {
			part,
			positions,
			uvs: tpl.uvs,
			indices: tpl.indices,
			opacity,
			visible,
			worldRigid,
		};
		evaluatedById.set(part.id, evaluated);
		evaluatedList.push(evaluated);
	}

	evaluatedList.sort((a, b) => a.part.zIndex - b.part.zIndex);
	return { parts: evaluatedList, byId: evaluatedById, liveHeadPivot };
}
