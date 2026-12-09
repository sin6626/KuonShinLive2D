import { MODEL_PARAM_IDS, MODEL_PARAM_RANGES, VIRTUAL_NODES } from './constants.ts';
import type {
	ModelParamId,
	Point2D,
	RigDeformer,
	RigManifest,
	RigPart,
	RigPivot,
} from './types.ts';

const DEG_TO_RAD = Math.PI / 180;
const PARALLAX_GAIN_X = 1.6;
const PARALLAX_GAIN_Y = 1.4;
const CYLINDER_ASYM_X = 0.35;
const CYLINDER_ASYM_Y = 0.18;
const PHYSICS_ARC_COMP = 0.12;
const EYE_LID_DEFAULT_MIN_THICKNESS = 0.14;
const SCLERA_FADE_END_OPEN = 0.02;
const SCLERA_FADE_START_OPEN = 0.12;
const GLASSES_MAX_DEPTH_X = 0.44;
const GLASSES_DEPTH_Y = 0.27;
const HAIR_BACK_CROWN_DEPTH_X = 0.22;
const HAIR_BACK_DOWN_CROWN_DEPTH_Y = 0.30;
const HAIR_BACK_DOWN_TIP_DEPTH_Y = -0.18;
const HAIR_BACK_UP_CROWN_DEPTH_Y = -0.04;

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
	const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
	return t * t * (3 - 2 * t);
}

function isEyeLidPart(partId: string): boolean {
	return partId === 'eye_left_lid' || partId === 'eye_right_lid';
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

function composeRigid(parent: RigidTransform2D, local: RigidTransform2D): RigidTransform2D {
	const c = Math.cos(parent.angleRad);
	const s = Math.sin(parent.angleRad);
	return {
		tx: local.tx * c - local.ty * s + parent.tx,
		ty: local.tx * s + local.ty * c + parent.ty,
		angleRad: parent.angleRad + local.angleRad,
	};
}

function applyRigidToPositions(positions: Float32Array, transform: RigidTransform2D): void {
	if (transform.angleRad === 0 && transform.tx === 0 && transform.ty === 0) return;
	const c = Math.cos(transform.angleRad);
	const s = Math.sin(transform.angleRad);
	const { tx, ty } = transform;
	for (let i = 0; i < positions.length; i += 2) {
		const x = positions[i] ?? 0;
		const y = positions[i + 1] ?? 0;
		positions[i] = x * c - y * s + tx;
		positions[i + 1] = x * s + y * c + ty;
	}
}

export function sampleCurveY(curve: readonly Point2D[], x: number): number {
	const first = curve[0];
	const last = curve[curve.length - 1];
	if (!first || !last) return 0;
	if (x <= first[0]) return first[1];
	if (x >= last[0]) return last[1];
	for (let i = 0; i < curve.length - 1; i += 1) {
		const a = curve[i];
		const b = curve[i + 1];
		if (!a || !b) continue;
		if (x >= a[0] && x <= b[0]) {
			const span = b[0] - a[0];
			if (span <= 1e-6) return a[1];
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
	const cu = clamp(u, 0, 1) * cols;
	const cv = clamp(v, 0, 1) * rows;
	const c0 = Math.min(cols - 1, Math.floor(cu));
	const r0 = Math.min(rows - 1, Math.floor(cv));
	const fu = cu - c0;
	const fv = cv - r0;
	const stride = cols + 1;

	const i00 = (r0 * stride + c0) * 2;
	const i10 = (r0 * stride + c0 + 1) * 2;
	const i01 = ((r0 + 1) * stride + c0) * 2;
	const i11 = ((r0 + 1) * stride + c0 + 1) * 2;

	const x0 = (positions[i00] ?? 0) * (1 - fu) + (positions[i10] ?? 0) * fu;
	const x1 = (positions[i01] ?? 0) * (1 - fu) + (positions[i11] ?? 0) * fu;
	const y0 = (positions[i00 + 1] ?? 0) * (1 - fu) + (positions[i10 + 1] ?? 0) * fu;
	const y1 = (positions[i01 + 1] ?? 0) * (1 - fu) + (positions[i11 + 1] ?? 0) * fu;

	return [x0 * (1 - fv) + x1 * fv, y0 * (1 - fv) + y1 * fv];
}

function sampleGridTangentU(
	positions: Float32Array,
	cols: number,
	rows: number,
	u: number,
	v: number,
): [number, number] {
	const eps = 1 / Math.max(cols * 2, 4);
	const uA = clamp(u - eps, 0, 1);
	const uB = clamp(u + eps, 0, 1);
	const a = sampleGridPoint(positions, cols, rows, uA, v);
	const b = sampleGridPoint(positions, cols, rows, uB, v);
	return [b[0] - a[0], b[1] - a[1]];
}

function buildPartTemplate(part: RigPart): PartMeshTemplate {
	const { cols, rows } = part.meshGrid;
	const vertexCount = (cols + 1) * (rows + 1);
	const restPositions = new Float32Array(vertexCount * 2);
	const uvs = new Float32Array(vertexCount * 2);
	const indices = new Uint16Array(cols * rows * 6);

	let vIdx = 0;
	for (let r = 0; r <= rows; r += 1) {
		const v = r / rows;
		const y = part.bounds.y + v * part.bounds.height;
		for (let c = 0; c <= cols; c += 1) {
			const u = c / cols;
			const x = part.bounds.x + u * part.bounds.width;
			restPositions[vIdx] = x;
			restPositions[vIdx + 1] = y;
			uvs[vIdx] = u;
			uvs[vIdx + 1] = v;
			vIdx += 2;
		}
	}

	const stride = cols + 1;
	let iIdx = 0;
	for (let r = 0; r < rows; r += 1) {
		for (let c = 0; c < cols; c += 1) {
			const tl = r * stride + c;
			const tr = tl + 1;
			const bl = (r + 1) * stride + c;
			const br = bl + 1;
			indices[iIdx++] = tl;
			indices[iIdx++] = bl;
			indices[iIdx++] = tr;
			indices[iIdx++] = tr;
			indices[iIdx++] = bl;
			indices[iIdx++] = br;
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
			const headParentId = VIRTUAL_NODES.head_root.parentId;
			if (headParentId) {
				const torso = byId.get(headParentId);
				if (torso) visit(torso);
			}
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
	};
}

function getPartCurve(part: RigPart, curveRef?: string): readonly Point2D[] | undefined {
	if (!curveRef || curveRef === 'eyeCloseCurve') return part.eyeCloseCurve;
	if (curveRef === 'closeCurve') return part.closeCurve;
	return undefined;
}

function computePhysicsShiftAtUv(
	deformer: Extract<RigDeformer, { readonly type: 'physicsBend' }>,
	u: number,
	v: number,
	templates: RigMeshTemplates,
	physicsAngles: Readonly<Record<string, number>>,
): [number, number] {
	const angleDeg = physicsAngles[deformer.chainId] ?? 0;
	const maxAngle = templates.maxAngleDegByChain.get(deformer.chainId) ?? 20;
	if (Math.abs(angleDeg) <= 1e-6 || maxAngle <= 0) return [0, 0];
	const ratio = clamp(angleDeg / maxAngle, -1, 1);
	const coord = deformer.uvAxis === 'u' ? u : v;
	const t = deformer.invertUv ? 1 - coord : coord;
	const w = t * t;
	const arcSign = deformer.invertUv ? 1 : -1;
	return [
		ratio * deformer.maxShiftPx * w,
		arcSign * Math.abs(ratio) * Math.abs(deformer.maxShiftPx) * PHYSICS_ARC_COMP * w,
	];
}

function applyDeformerToVertices(
	positions: Float32Array,
	uvs: Float32Array,
	part: RigPart,
	deformer: RigDeformer,
	templates: RigMeshTemplates,
	params: Readonly<Record<ModelParamId, number>>,
	physicsAngles: Readonly<Record<string, number>>,
	rigidOut: { dx: number; dy: number; angleRad: number },
): void {
	switch (deformer.type) {
		case 'squashToCurve': {
			const curve = getPartCurve(part, deformer.curveRef);
			if (!curve) return;
			const raw = clamp(params[deformer.param], 0, 1);
			const squash = deformer.invert ? 1 - raw : raw;
			if (squash <= 1e-6) return;
			const minT =
				deformer.minThickness ?? (isEyeLidPart(part.id) ? EYE_LID_DEFAULT_MIN_THICKNESS : 0);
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
			const angleDeg = physicsAngles[deformer.chainId] ?? 0;
			const maxAngle = templates.maxAngleDegByChain.get(deformer.chainId) ?? 20;
			if (Math.abs(angleDeg) <= 1e-6 || maxAngle <= 0) return;
			for (let i = 0; i < positions.length; i += 2) {
				const [dx, dy] = computePhysicsShiftAtUv(
					deformer,
					uvs[i] ?? 0,
					uvs[i + 1] ?? 0,
					templates,
					physicsAngles,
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
			const normX = clamp((isBody ? params.ParamBodyAngleX : params.ParamAngleX) / (isBody ? 10 : 30), -1, 1);
			const normY = clamp((isBody ? params.ParamBodyAngleY : params.ParamAngleY) / (isBody ? 10 : 30), -1, 1);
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
			const isBackHair = !isBody && deformer.depth < 0 && part.id === 'hair_back';
			const baseDepthX = isGlasses ? Math.min(deformer.depth, GLASSES_MAX_DEPTH_X) : deformer.depth;
			const baseDepthY = isGlasses ? GLASSES_DEPTH_Y : deformer.depth;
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
				if (isBackHair) {
					const v = clamp(uvs[i + 1] ?? 0.5, 0, 1);
					const tX = smoothstep(0.0, 0.55, v);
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
				const factorX = scaleCosX - CYLINDER_ASYM_X * deformer.cylinderSquash * sinYaw * rx;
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

function resolveOpacity(part: RigPart, params: Readonly<Record<ModelParamId, number>>): number {
	if (part.opacityParam) {
		return clamp(params[part.opacityParam], 0, 1);
	}
	if (!part.defaultVisible) return 0;
	if (part.id === 'eye_left_sclera' || part.id === 'eye_right_sclera') {
		const open =
			part.id === 'eye_left_sclera' ? params.ParamEyeLOpen : params.ParamEyeROpen;
		return clamp(
			(open - SCLERA_FADE_END_OPEN) / (SCLERA_FADE_START_OPEN - SCLERA_FADE_END_OPEN),
			0,
			1,
		);
	}
	return 1;
}

function sampleParentPhysicsOffset(
	parentPart: RigPart | undefined,
	childPivot: RigPivot,
	templates: RigMeshTemplates,
	physicsAngles: Readonly<Record<string, number>>,
): [number, number] {
	if (!parentPart) return [0, 0];
	let dxTotal = 0;
	let dyTotal = 0;
	const u = clamp((childPivot.x - parentPart.bounds.x) / parentPart.bounds.width, 0, 1);
	const v = clamp((childPivot.y - parentPart.bounds.y) / parentPart.bounds.height, 0, 1);
	for (const deformer of parentPart.deformers) {
		if (deformer.type !== 'physicsBend') continue;
		const [dx, dy] = computePhysicsShiftAtUv(deformer, u, v, templates, physicsAngles);
		dxTotal += dx;
		dyTotal += dy;
	}
	return [dxTotal, dyTotal];
}

export function evaluateRigMeshes(
	templates: RigMeshTemplates,
	params: Readonly<Record<ModelParamId, number>>,
	physicsAngles: Readonly<Record<string, number>> = {},
): EvaluatedRigFrame {
	const nodeRigid = new Map<string, RigidTransform2D>();
	nodeRigid.set('root', IDENTITY_RIGID);

	const evaluatedById = new Map<string, EvaluatedPartMesh>();
	const evaluatedList: EvaluatedPartMesh[] = [];

	const headSpec = VIRTUAL_NODES.head_root;
	const headAngleRad =
		headSpec.rotateParam !== null ? params[headSpec.rotateParam] * headSpec.rotateDegPerUnit * DEG_TO_RAD : 0;
	const headLocalRigid = makeRigidAroundPivot(
		templates.headAxis.x,
		templates.headAxis.y,
		headAngleRad,
		0,
		0,
	);

	function ensureHeadRootRigid(): RigidTransform2D {
		const cached = nodeRigid.get('head_root');
		if (cached) return cached;
		const torsoRigid = nodeRigid.get('torso') ?? IDENTITY_RIGID;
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
				const p0 = sampleGridPoint(parentTpl.restPositions, parentTpl.cols, parentTpl.rows, anchor[0], anchor[1]);
				const p1 = sampleGridPoint(parentEval.positions, parentTpl.cols, parentTpl.rows, anchor[0], anchor[1]);
				const t0 = sampleGridTangentU(parentTpl.restPositions, parentTpl.cols, parentTpl.rows, anchor[0], anchor[1]);
				const t1 = sampleGridTangentU(parentEval.positions, parentTpl.cols, parentTpl.rows, anchor[0], anchor[1]);
				const dTheta = Math.atan2(t1[1], t1[0]) - Math.atan2(t0[1], t0[0]);
				const followRigid = makeRigidAroundPivot(p0[0], p0[1], dTheta, p1[0] - p0[0], p1[1] - p0[1]);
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
		const [physDx, physDy] = sampleParentPhysicsOffset(parentPart, part.pivot, templates, physicsAngles);
		const parentRigid =
			physDx !== 0 || physDy !== 0
				? composeRigid(baseParentRigid, { tx: physDx, ty: physDy, angleRad: 0 })
				: baseParentRigid;

		const localRigidAcc = { dx: 0, dy: 0, angleRad: 0 };
		for (const deformer of tpl.orderedDeformers) {
			applyDeformerToVertices(
				positions,
				tpl.uvs,
				part,
				deformer,
				templates,
				params,
				physicsAngles,
				localRigidAcc,
			);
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
	return { parts: evaluatedList, byId: evaluatedById };
}
