import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
	createDefaultParams,
	createRigMeshTemplates,
	evaluateRigMeshes,
	sampleCurveY,
	type EvaluatedPartMesh,
} from '../deformer.ts';
import { validateRigManifest } from '../rig-validator.ts';
import type { ModelParamId, RigManifest } from '../types.ts';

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

function getBBox(positions: Float32Array): { minX: number; maxX: number; minY: number; maxY: number } {
	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	for (let i = 0; i < positions.length; i += 2) {
		const x = positions[i] ?? 0;
		const y = positions[i + 1] ?? 0;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	}
	return { minX, maxX, minY, maxY };
}

function meanX(positions: Float32Array): number {
	let sum = 0;
	const count = positions.length / 2;
	for (let i = 0; i < positions.length; i += 2) {
		sum += positions[i] ?? 0;
	}
	return sum / count;
}

function measureRotationDegAroundPivot(
	rest: Float32Array,
	deformed: Float32Array,
	px: number,
	py: number,
): number {
	let sinSum = 0;
	let cosSum = 0;
	for (let i = 0; i < rest.length; i += 2) {
		const rx = (rest[i] ?? 0) - px;
		const ry = (rest[i + 1] ?? 0) - py;
		const dx = (deformed[i] ?? 0) - px;
		const dy = (deformed[i + 1] ?? 0) - py;
		const rLen = Math.hypot(rx, ry);
		const dLen = Math.hypot(dx, dy);
		if (rLen < 5 || dLen < 5) continue;
		const cross = (rx * dy - ry * dx) / (rLen * dLen);
		const dot = (rx * dx + ry * dy) / (rLen * dLen);
		sinSum += cross;
		cosSum += dot;
	}
	return (Math.atan2(sinSum, cosSum) * 180) / Math.PI;
}

function distance(positions: Float32Array, idxA: number, idxB: number): number {
	const ax = positions[idxA * 2] ?? 0;
	const ay = positions[idxA * 2 + 1] ?? 0;
	const bx = positions[idxB * 2] ?? 0;
	const by = positions[idxB * 2 + 1] ?? 0;
	return Math.hypot(bx - ax, by - ay);
}

function assertAllFinite(parts: readonly EvaluatedPartMesh[]): void {
	for (const item of parts) {
		for (let i = 0; i < item.positions.length; i += 1) {
			expect(Number.isFinite(item.positions[i])).toBe(true);
		}
	}
}

describe('deformer (v2 42-part 2.5D Bezier + FK procedural mesh evaluator)', () => {
	const manifest = loadRealRig();
	const templates = createRigMeshTemplates(manifest);

	it('produces AC-06 depth parallax ordering, opposite ear/hair_back shift, nose foreground parallax, and far-side narrowing at ParamAngleX=30', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const yawParams = { ...createDefaultParams(), ParamAngleX: 30 };
		const yawFrame = evaluateRigMeshes(templates, yawParams);

		const shiftOf = (id: string): number => {
			const r = restFrame.byId.get(id);
			const d = yawFrame.byId.get(id);
			if (!r || !d) throw new Error(`Missing part ${id}`);
			return meanX(d.positions) - meanX(r.positions);
		};

		const noseShift = shiftOf('nose');
		const bangsShift = shiftOf('hair_bangs');
		const faceShift = shiftOf('face_base');
		const earLShift = shiftOf('ear_L');
		const earRShift = shiftOf('ear_R');
		const backShift = shiftOf('hair_back');

		expect(noseShift).toBeGreaterThan(faceShift);
		expect(bangsShift).toBeGreaterThan(faceShift);
		expect(faceShift).toBeGreaterThan(0);
		expect(earLShift).toBeLessThan(0);
		expect(earRShift).toBeLessThan(0);
		expect(backShift).toBeLessThan(0);
		expect(Math.sign(backShift)).toBe(-Math.sign(bangsShift));

		const faceAxisX = templates.headAxis.x;
		const restFace = restFrame.byId.get('face_base')!;
		const yawFace = yawFrame.byId.get('face_base')!;
		const restRightHalfWidth = getBBox(restFace.positions).maxX - faceAxisX;
		const yawRightHalfWidth = getBBox(yawFace.positions).maxX - (faceAxisX + faceShift);
		expect(yawRightHalfWidth).toBeLessThan(restRightHalfWidth);

		// ParamAngleX=+30 朝画面右转：画面右侧远侧眼为 eye_R_sclera
		const restFarEye = restFrame.byId.get('eye_R_sclera')!;
		const yawFarEye = yawFrame.byId.get('eye_R_sclera')!;
		const restEyeWidth = getBBox(restFarEye.positions).maxX - getBBox(restFarEye.positions).minX;
		const yawEyeWidth = getBBox(yawFarEye.positions).maxX - getBBox(yawFarEye.positions).minX;
		expect(yawEyeWidth).toBeLessThan(restEyeWidth);
	});

	it('rotates head hierarchy by 30 deg (+/-0.5) with neck FK translation and neck by ~5.4 deg at ParamAngleZ=30', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const rollParams = { ...createDefaultParams(), ParamAngleZ: 30 };
		const rollFrame = evaluateRigMeshes(templates, rollParams);

		// 头颈 FK: 歪头时 liveHeadPivot 随 neck 顶端平滑平移，避免头颈脱节
		const fkDx = rollFrame.liveHeadPivot.x - restFrame.liveHeadPivot.x;
		const fkDy = rollFrame.liveHeadPivot.y - restFrame.liveHeadPivot.y;
		expect(Math.hypot(fkDx, fkDy)).toBeGreaterThan(1.0);

		const headPivot = templates.headAxis;
		for (const id of ['face_base', 'eye_L_iris', 'eye_R_iris']) {
			const restPart = restFrame.byId.get(id)!;
			const rollPart = rollFrame.byId.get(id)!;
			expect(Math.abs((rollPart.worldRigid.angleRad * 180) / Math.PI - 30)).toBeLessThanOrEqual(
				0.1,
			);
			const deShifted = new Float32Array(rollPart.positions.length);
			for (let i = 0; i < rollPart.positions.length; i += 2) {
				deShifted[i] = (rollPart.positions[i] ?? 0) - fkDx;
				deShifted[i + 1] = (rollPart.positions[i + 1] ?? 0) - fkDy;
			}
			const angleDeg = measureRotationDegAroundPivot(
				restPart.positions,
				deShifted,
				headPivot.x,
				headPivot.y,
			);
			expect(Math.abs(angleDeg - 30)).toBeLessThanOrEqual(0.5);
		}

		const restNeck = restFrame.byId.get('neck')!;
		const rollNeck = rollFrame.byId.get('neck')!;
		const neckPivot = restNeck.part.pivot;
		expect(Math.abs((rollNeck.worldRigid.angleRad * 180) / Math.PI - 5.4)).toBeLessThanOrEqual(
			0.1,
		);
		const neckAngleDeg = measureRotationDegAroundPivot(
			restNeck.positions,
			rollNeck.positions,
			neckPivot.x,
			neckPivot.y,
		);
		expect(neckAngleDeg).toBeGreaterThanOrEqual(5.4);
		expect(neckAngleDeg).toBeLessThanOrEqual(8.5);
	});

	it('handles 7-layer jelly eye cross-fade (open / half / closed) and 5-layer AIUEO + pout mouth transitions', () => {
		const defaultFrame = evaluateRigMeshes(templates, createDefaultParams());
		// 静息态仅 mouth_closed 显影，其余口腔/嘟嘴隐藏
		expect(defaultFrame.byId.get('mouth_closed')!.opacity).toBe(1);
		expect(defaultFrame.byId.get('mouth_pout')!.opacity).toBe(0);
		expect(defaultFrame.byId.get('mouth_cavity')!.opacity).toBe(0);
		expect(defaultFrame.byId.get('mouth_tongue')!.opacity).toBe(0);
		expect(defaultFrame.byId.get('mouth_teeth')!.opacity).toBe(0);
		expect(defaultFrame.byId.get('mouth_lip_open')!.opacity).toBe(0);

		// O/U 嘟嘴小圆口：ParamMouthOpenY=0.45, ParamMouthForm=-0.75
		const poutFrame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamMouthOpenY: 0.45,
			ParamMouthForm: -0.75,
		});
		expect(poutFrame.byId.get('mouth_pout')!.opacity).toBeGreaterThan(0.95);
		expect(poutFrame.byId.get('mouth_closed')!.opacity).toBe(0);
		expect(poutFrame.byId.get('mouth_cavity')!.opacity).toBe(0);

		// 大张口：ParamMouthOpenY=0.85, ParamMouthForm=0.4 -> 口腔/舌头/上齿/唇框全显影
		const openMouthFrame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamMouthOpenY: 0.85,
			ParamMouthForm: 0.4,
		});
		expect(openMouthFrame.byId.get('mouth_closed')!.opacity).toBe(0);
		expect(openMouthFrame.byId.get('mouth_cavity')!.opacity).toBe(1);
		expect(openMouthFrame.byId.get('mouth_tongue')!.opacity).toBeGreaterThan(0.9);
		expect(openMouthFrame.byId.get('mouth_teeth')!.opacity).toBeGreaterThan(0.9);
		expect(openMouthFrame.byId.get('mouth_lip_open')!.opacity).toBe(1);

		// 闭眼：eye_L/R_sclera 透明度归 0 且压至闭眼曲线，eye_L/R_closed 交叉淡入为 1
		const closedEyeFrame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamEyeLOpen: 0,
			ParamEyeROpen: 0,
		});
		for (const scleraId of ['eye_L_sclera', 'eye_R_sclera'] as const) {
			const sclera = closedEyeFrame.byId.get(scleraId)!;
			const eyeCurve = sclera.part.eyeCloseCurve!;
			expect(sclera.opacity).toBe(0);
			for (let i = 0; i < sclera.positions.length; i += 2) {
				const x = sclera.positions[i] ?? 0;
				const y = sclera.positions[i + 1] ?? 0;
				expect(Math.abs(y - sampleCurveY(eyeCurve, x))).toBeLessThan(1e-4);
			}
		}
		for (const closedId of ['eye_L_closed', 'eye_R_closed'] as const) {
			const closed = closedEyeFrame.byId.get(closedId)!;
			expect(closed.visible).toBe(true);
			expect(closed.opacity).toBe(1);
		}

		// 半睁眼 open=0.4：sclera 全显影（AC-07 48/48 眼白遮罩成立），closed 隐藏
		const halfOpenFrame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamEyeLOpen: 0.4,
			ParamEyeROpen: 0.4,
		});
		expect(halfOpenFrame.byId.get('eye_L_sclera')!.opacity).toBe(1);
		expect(halfOpenFrame.byId.get('eye_R_sclera')!.opacity).toBe(1);
		expect(halfOpenFrame.byId.get('eye_L_closed')!.opacity).toBe(0);
		expect(halfOpenFrame.byId.get('eye_R_closed')!.opacity).toBe(0);
	});

	it('anchors hair_back crown on extreme downward diagonals and keeps glasses pitch-aligned with eyes', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());

		const restBackMinY = getBBox(restFrame.byId.get('hair_back')!.positions).minY;
		for (const yaw of [-30, 0, 30]) {
			const downFrame = evaluateRigMeshes(templates, {
				...createDefaultParams(),
				ParamAngleX: yaw,
				ParamAngleY: -30,
			});
			const backMinY = getBBox(downFrame.byId.get('hair_back')!.positions).minY;
			const bangsMinY = getBBox(downFrame.byId.get('hair_bangs')!.positions).minY;
			// 低头时后发头顶跟随头部下沉，绝不反向飘离额头
			expect(backMinY).toBeGreaterThan(restBackMinY + 5);
			expect(Math.abs(backMinY - bangsMinY)).toBeLessThan(35);
		}

		const restEyeY =
			(getBBox(restFrame.byId.get('eye_L_sclera')!.positions).minY +
				getBBox(restFrame.byId.get('eye_L_sclera')!.positions).maxY) *
			0.5;
		const restGlassesY =
			(getBBox(restFrame.byId.get('glasses')!.positions).minY +
				getBBox(restFrame.byId.get('glasses')!.positions).maxY) *
			0.5;

		for (const [yaw, pitch] of [
			[-30, -30],
			[30, 30],
		] as const) {
			const poseFrame = evaluateRigMeshes(templates, {
				...createDefaultParams(),
				ParamAngleX: yaw,
				ParamAngleY: pitch,
				ParamGlassesVisible: 1,
			});
			const eyeBox = getBBox(poseFrame.byId.get('eye_L_sclera')!.positions);
			const glassesBox = getBBox(poseFrame.byId.get('glasses')!.positions);
			const eyeShiftY = (eyeBox.minY + eyeBox.maxY) * 0.5 - restEyeY;
			const glassesShiftY = (glassesBox.minY + glassesBox.maxY) * 0.5 - restGlassesY;
			expect(Math.abs(glassesShiftY - eyeShiftY)).toBeLessThan(3.5);
		}

		const yaw30Frame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamAngleX: 30,
			ParamGlassesVisible: 1,
		});
		const glassesShiftX =
			meanX(yaw30Frame.byId.get('glasses')!.positions) -
			meanX(restFrame.byId.get('glasses')!.positions);
		const eyeShiftX =
			meanX(yaw30Frame.byId.get('eye_L_sclera')!.positions) -
			meanX(restFrame.byId.get('eye_L_sclera')!.positions);
		expect(glassesShiftX).toBeGreaterThan(eyeShiftX);
	});

	it('keeps hairclip_moon strictly rigid while tracking deformed hair_side_R', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const deformedFrame = evaluateRigMeshes(
			templates,
			{ ...createDefaultParams(), ParamAngleX: 30, ParamAngleY: -25, ParamAngleZ: 20 },
			{ hair_side_R: 14 },
		);

		const restClip = restFrame.byId.get('hairclip_moon')!;
		const defClip = deformedFrame.byId.get('hairclip_moon')!;
		const cols = restClip.part.meshGrid.cols;
		const rows = restClip.part.meshGrid.rows;
		const stride = cols + 1;
		const tl = 0;
		const tr = cols;
		const bl = rows * stride;
		const br = rows * stride + cols;

		const restW = distance(restClip.positions, tl, tr);
		const restH = distance(restClip.positions, tl, bl);
		const restDiag = distance(restClip.positions, tl, br);
		const defW = distance(defClip.positions, tl, tr);
		const defH = distance(defClip.positions, tl, bl);
		const defDiag = distance(defClip.positions, tl, br);

		expect(defW / restW).toBeCloseTo(1, 5);
		expect(defH / restH).toBeCloseTo(1, 5);
		expect(defDiag / restDiag).toBeCloseTo(1, 5);
		expect(
			Math.hypot(
				(defClip.positions[0] ?? 0) - (restClip.positions[0] ?? 0),
				(defClip.positions[1] ?? 1) - (restClip.positions[1] ?? 1),
			),
		).toBeGreaterThan(5);
	});

	it('uses deformer.depth instead of part.depth and moves positive Y upward', () => {
		const upFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleY: 30 });
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());

		const bangsYShift =
			getBBox(upFrame.byId.get('hair_bangs')!.positions).minY -
			getBBox(restFrame.byId.get('hair_bangs')!.positions).minY;
		const backYShift =
			getBBox(upFrame.byId.get('hair_back')!.positions).minY -
			getBBox(restFrame.byId.get('hair_back')!.positions).minY;
		expect(bangsYShift).toBeLessThan(0);
		expect(backYShift).toBeGreaterThan(0);

		const cloned: RigManifest = structuredClone(manifest);
		const mutTorso = cloned.parts.find((p) => p.id === 'torso') as { depth: number } | undefined;
		if (mutTorso) mutTorso.depth = 999;
		const altTemplates = createRigMeshTemplates(cloned);
		const bodyParams = { ...createDefaultParams(), ParamBodyAngleX: 10 };
		const baseTorso = evaluateRigMeshes(templates, bodyParams).byId.get('torso')!;
		const altTorso = evaluateRigMeshes(altTemplates, bodyParams).byId.get('torso')!;
		expect(meanX(altTorso.positions)).toBeCloseTo(meanX(baseTorso.positions), 5);
	});

	it('couples head smoothly to torso/neck via Body->Neck->Head FK and extends curves past endpoints', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const breathFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamBreath: 1 });

		const restFace = getBBox(restFrame.byId.get('face_base')!.positions);
		const breathFace = getBBox(breathFrame.byId.get('face_base')!.positions);
		expect(breathFace.minY - restFace.minY).toBeLessThan(-1.5);
		expect(breathFace.maxX - breathFace.minX).toBeCloseTo(restFace.maxX - restFace.minX, 3);
		expect(breathFace.maxY - breathFace.minY).toBeCloseTo(restFace.maxY - restFace.minY, 3);

		// 统一 Body->Neck->Head FK：身体转向时，liveHeadPivot 随 neck 顶端平滑平移，脸部无撕裂且保持刚体尺度
		const bodyYawFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamBodyAngleX: 10 });
		const bodyYawFace = getBBox(bodyYawFrame.byId.get('face_base')!.positions);
		expect(bodyYawFrame.liveHeadPivot.x).toBeGreaterThan(restFrame.liveHeadPivot.x);
		expect(bodyYawFace.maxX - bodyYawFace.minX).toBeCloseTo(restFace.maxX - restFace.minX, 3);

		const eyeCurve = restFrame.byId.get('eye_L_sclera')!.part.eyeCloseCurve!;
		expect(sampleCurveY(eyeCurve, eyeCurve[0]![0] - 50)).toBe(eyeCurve[0]![1]);
		expect(sampleCurveY(eyeCurve, eyeCurve[eyeCurve.length - 1]![0] + 50)).toBe(
			eyeCurve[eyeCurve.length - 1]![1],
		);
	});

	it('keeps all AC-03 extreme poses finite with all 42 parts and neck overlapping face_base', () => {
		const extremeCases: Partial<Record<ModelParamId, number>>[] = [
			{ ParamAngleX: -30 },
			{ ParamAngleX: 30 },
			{ ParamAngleY: -30 },
			{ ParamAngleY: 30 },
			{ ParamAngleZ: -30 },
			{ ParamAngleZ: 30 },
			{ ParamAngleX: -30, ParamAngleY: -30 },
			{ ParamAngleX: -30, ParamAngleY: 30 },
			{ ParamAngleX: 30, ParamAngleY: -30 },
			{ ParamAngleX: 30, ParamAngleY: 30 },
			{ ParamBodyAngleX: -10 },
			{ ParamBodyAngleX: 10 },
		];

		for (const overrides of extremeCases) {
			const frame = evaluateRigMeshes(templates, { ...createDefaultParams(), ...overrides });
			expect(frame.parts).toHaveLength(42);
			assertAllFinite(frame.parts);

			const neckBox = getBBox(frame.byId.get('neck')!.positions);
			const faceBox = getBBox(frame.byId.get('face_base')!.positions);
			const xOverlap = Math.min(neckBox.maxX, faceBox.maxX) - Math.max(neckBox.minX, faceBox.minX);
			const yOverlap = Math.min(neckBox.maxY, faceBox.maxY) - Math.max(neckBox.minY, faceBox.minY);
			expect(xOverlap).toBeGreaterThan(15);
			expect(yOverlap).toBeGreaterThan(10);
		}
	});

	it('BUG-01: keeps open/half smile eyes free of upper-sclera tear, fades lower lashes on close, and arches closed smile smoothly', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());

		// 睁眼拉满笑眼: 上睫毛微弧克制 (不掀出上眼白), 下眼白明显月牙上抬且上缘稳固
		const openSmileFrame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamEyeLOpen: 1.0,
			ParamEyeROpen: 1.0,
			ParamEyeLSmile: 1.0,
			ParamEyeRSmile: 1.0,
		});
		for (const side of ['L', 'R'] as const) {
			const restUpper = getBBox(restFrame.byId.get(`eye_${side}_lashes_upper`)!.positions);
			const smileUpper = getBBox(openSmileFrame.byId.get(`eye_${side}_lashes_upper`)!.positions);
			expect(Math.abs(smileUpper.minY - restUpper.minY)).toBeLessThanOrEqual(2.0);

			const restSclera = getBBox(restFrame.byId.get(`eye_${side}_sclera`)!.positions);
			const smileSclera = getBBox(openSmileFrame.byId.get(`eye_${side}_sclera`)!.positions);
			const upperLift = restSclera.minY - smileSclera.minY;
			const lowerLift = restSclera.maxY - smileSclera.maxY;
			expect(upperLift).toBeLessThanOrEqual(1.2);
			expect(lowerLift).toBeGreaterThan(2.5);
			expect(lowerLift).toBeGreaterThan(upperLift + 1.5);
		}

		// 闭眼及 eyeOpen <= 0.12 时下睫毛必须完全透明 (杜绝闭眼残影双线)
		for (const openVal of [0.0, 0.12]) {
			const closedFrame = evaluateRigMeshes(templates, {
				...createDefaultParams(),
				ParamEyeLOpen: openVal,
				ParamEyeROpen: openVal,
				ParamEyeLSmile: 1.0,
				ParamEyeRSmile: 1.0,
			});
			expect(closedFrame.byId.get('eye_L_lashes_lower')!.opacity).toBe(0);
			expect(closedFrame.byId.get('eye_R_lashes_lower')!.opacity).toBe(0);
			expect(closedFrame.byId.get('eye_L_lashes_lower')!.visible).toBe(false);
			expect(closedFrame.byId.get('eye_R_lashes_lower')!.visible).toBe(false);
		}

		// 闭眼笑眼 Open=0, Smile=1.0: eye_*_closed 中段圆润上拱、两端柔落成弯月 ^ ^
		const closedSmileFrame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamEyeLOpen: 0,
			ParamEyeROpen: 0,
			ParamEyeLSmile: 1,
			ParamEyeRSmile: 1,
		});
		for (const closedId of ['eye_L_closed', 'eye_R_closed'] as const) {
			const restClosed = restFrame.byId.get(closedId)!;
			const smileClosed = closedSmileFrame.byId.get(closedId)!;
			const cols = smileClosed.part.meshGrid.cols;
			const midCol = Math.floor(cols / 2);
			const leftDeltaY = (smileClosed.positions[1] ?? 0) - (restClosed.positions[1] ?? 0);
			const rightDeltaY =
				(smileClosed.positions[cols * 2 + 1] ?? 0) - (restClosed.positions[cols * 2 + 1] ?? 0);
			const midDeltaY =
				(smileClosed.positions[midCol * 2 + 1] ?? 0) - (restClosed.positions[midCol * 2 + 1] ?? 0);
			expect(leftDeltaY - midDeltaY).toBeGreaterThan(8.0);
			expect(rightDeltaY - midDeltaY).toBeGreaterThan(8.0);
		}
	});

	it('BUG-02: bounds hair_back lateral shift without wing expansion, applies gravity droop on AngleZ, and aligns chin with neck', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const yaw30Frame = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleX: 30 });

		const restBackBox = getBBox(restFrame.byId.get('hair_back')!.positions);
		const yawBackBox = getBBox(yaw30Frame.byId.get('hair_back')!.positions);
		const backShift =
			meanX(yaw30Frame.byId.get('hair_back')!.positions) -
			meanX(restFrame.byId.get('hair_back')!.positions);
		expect(backShift).toBeLessThan(0);
		expect(Math.abs(backShift)).toBeLessThanOrEqual(18);
		const restBackW = restBackBox.maxX - restBackBox.minX;
		const yawBackW = yawBackBox.maxX - yawBackBox.minX;
		// 每一横行宽度严禁向外膨胀拉伸，整体剪切包盒增量克制 <= 12px（彻底消除三角翼）
		const backPart = yaw30Frame.byId.get('hair_back')!;
		const bCols = backPart.part.meshGrid.cols;
		const bRows = backPart.part.meshGrid.rows;
		const bStride = bCols + 1;
		for (let r = 0; r <= bRows; r += 1) {
			const rowLeft = backPart.positions[r * bStride * 2] ?? 0;
			const rowRight = backPart.positions[(r * bStride + bCols) * 2] ?? 0;
			expect(rowRight - rowLeft).toBeLessThanOrEqual(restBackW + 0.1);
		}
		expect(yawBackW - restBackW).toBeLessThanOrEqual(12.0);

		// 歪头 -30° 时：高侧 hair_side_R 发尾重力反旋下垂，相对纯刚性旋转显著下垂且发根未断
		const rollNeg30 = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleZ: -30 });
		const sideR = rollNeg30.byId.get('hair_side_R')!;
		const restSideR = restFrame.byId.get('hair_side_R')!;
		const cols = sideR.part.meshGrid.cols;
		const rows = sideR.part.meshGrid.rows;
		const stride = cols + 1;
		const tipIdx = rows * stride + Math.floor(cols / 2);
		const rigid = sideR.worldRigid;
		const rx = restSideR.positions[tipIdx * 2] ?? 0;
		const ry = restSideR.positions[tipIdx * 2 + 1] ?? 0;
		const rigidTipY = rx * Math.sin(rigid.angleRad) + ry * Math.cos(rigid.angleRad) + rigid.ty;
		const actualTipY = sideR.positions[tipIdx * 2 + 1] ?? 0;
		expect(actualTipY).toBeGreaterThan(rigidTipY + 8);

		// 歪头 -30° 时下巴尖 (0.5, 1.0) 与颈柱顶部中心 (0.5, 0.25) 保持紧贴衔接 (< 6px)，杜绝偏滑
		const facePart = rollNeg30.byId.get('face_base')!;
		const neckPart = rollNeg30.byId.get('neck')!;
		const fCols = facePart.part.meshGrid.cols;
		const fRows = facePart.part.meshGrid.rows;
		const chinIdx = (fRows * (fCols + 1) + Math.floor(fCols / 2)) * 2;
		const nCols = neckPart.part.meshGrid.cols;
		const nRows = neckPart.part.meshGrid.rows;
		const neckTopIdx = (Math.round(nRows * 0.25) * (nCols + 1) + Math.floor(nCols / 2)) * 2;
		const chinX = facePart.positions[chinIdx] ?? 0;
		const neckTopX = neckPart.positions[neckTopIdx] ?? 0;
		expect(Math.abs(chinX - neckTopX)).toBeLessThan(6.0);
	});

	it('BUG-04 & BUG-05: lifts glasses slightly on downward pitch and keeps closed smile mouth wide and gentle', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());

		// BUG-04: 低头 -30° 眼镜略微高于眼白中心基准以保留上框呼吸间隙
		const downGlasses = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamAngleY: -30,
			ParamGlassesVisible: 1,
		});
		const restEyeY =
			(getBBox(restFrame.byId.get('eye_L_sclera')!.positions).minY +
				getBBox(restFrame.byId.get('eye_L_sclera')!.positions).maxY) *
			0.5;
		const restGlassesY =
			(getBBox(restFrame.byId.get('glasses')!.positions).minY +
				getBBox(restFrame.byId.get('glasses')!.positions).maxY) *
			0.5;
		const downEyeY =
			(getBBox(downGlasses.byId.get('eye_L_sclera')!.positions).minY +
				getBBox(downGlasses.byId.get('eye_L_sclera')!.positions).maxY) *
			0.5;
		const downGlassesY =
			(getBBox(downGlasses.byId.get('glasses')!.positions).minY +
				getBBox(downGlasses.byId.get('glasses')!.positions).maxY) *
			0.5;
		expect(downGlassesY - restGlassesY).toBeLessThan(downEyeY - restEyeY - 1.5);

		// BUG-05: 闭嘴极值微笑 (Open=0, Form=+1.0) 横向自然舒展且嘴角上扬克制不缩尖勾
		const smileMouthFrame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamMouthOpenY: 0,
			ParamMouthForm: 1.0,
		});
		const restMouth = restFrame.byId.get('mouth_closed')!;
		const smileMouth = smileMouthFrame.byId.get('mouth_closed')!;
		const restW = getBBox(restMouth.positions).maxX - getBBox(restMouth.positions).minX;
		const smileW = getBBox(smileMouth.positions).maxX - getBBox(smileMouth.positions).minX;
		expect(smileW).toBeGreaterThan(restW * 1.12);
		const cornerLift = (restMouth.positions[1] ?? 0) - (smileMouth.positions[1] ?? 0);
		expect(cornerLift).toBeGreaterThan(1.5);
		expect(cornerLift).toBeLessThanOrEqual(3.2);
	});

	it('Hair Seamless & Live Sway: shares crown depth across bangs/sides, gives generous tip sway + roll drift, and scales idle breeze with physicsScale', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const yaw30 = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleX: 30 });

		const sampleRowMeanX = (part: EvaluatedPartMesh, row: number): number => {
			const cols = part.part.meshGrid.cols;
			const stride = cols + 1;
			let s = 0;
			for (let c = 0; c <= cols; c += 1) {
				s += part.positions[(row * stride + c) * 2] ?? 0;
			}
			return s / (cols + 1);
		};

		const restBangs = restFrame.byId.get('hair_bangs')!;
		const yawBangs = yaw30.byId.get('hair_bangs')!;
		const restSideR = restFrame.byId.get('hair_side_R')!;
		const yawSideR = yaw30.byId.get('hair_side_R')!;

		// 1) 发顶同一太阳穴交界位置 (x≈612: hair_bangs u≈0.85 vs hair_side_R u≈0.20) 共享深度，消除发顶台阶差 (< 1.5px)
		const bJoinCol = Math.round(yawBangs.part.meshGrid.cols * 0.85);
		const sJoinCol = Math.round(yawSideR.part.meshGrid.cols * 0.20);
		const bangsJoinShift =
			(yawBangs.positions[bJoinCol * 2] ?? 0) - (restBangs.positions[bJoinCol * 2] ?? 0);
		const sideRJoinShift =
			(yawSideR.positions[sJoinCol * 2] ?? 0) - (restSideR.positions[sJoinCol * 2] ?? 0);
		expect(Math.abs(bangsJoinShift - sideRJoinShift)).toBeLessThan(1.5);

		const bangsTipShift =
			sampleRowMeanX(yawBangs, yawBangs.part.meshGrid.rows) -
			sampleRowMeanX(restBangs, restBangs.part.meshGrid.rows);
		const sideRTipShift =
			sampleRowMeanX(yawSideR, yawSideR.part.meshGrid.rows) -
			sampleRowMeanX(restSideR, restSideR.part.meshGrid.rows);
		expect(bangsTipShift).toBeGreaterThan(sideRTipShift + 4.0);

		// 2) 刘海物理摆动：发根稳固 (<0.1px)，发梢摆幅丰沛 (>= 14px @ 18 deg)
		const swayed = evaluateRigMeshes(templates, createDefaultParams(), { hair_bangs: 18 });
		const swayedBangs = swayed.byId.get('hair_bangs')!;
		const rootDelta = Math.abs(sampleRowMeanX(swayedBangs, 0) - sampleRowMeanX(restBangs, 0));
		const tipDelta = Math.abs(
			sampleRowMeanX(swayedBangs, swayedBangs.part.meshGrid.rows) -
				sampleRowMeanX(restBangs, restBangs.part.meshGrid.rows),
		);
		expect(rootDelta).toBeLessThan(0.1);
		expect(tipDelta).toBeGreaterThanOrEqual(14.0);

		// 3) 歪头 -20° 刘海重力侧偏：相对纯刚性旋转顺重力向低侧 (左) 滑偏 >= 4.0px
		const rollNeg20 = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleZ: -20 });
		const rollBangs = rollNeg20.byId.get('hair_bangs')!;
		const bCols = rollBangs.part.meshGrid.cols;
		const bRows = rollBangs.part.meshGrid.rows;
		const tipIdx = bRows * (bCols + 1) + Math.floor(bCols / 2);
		const rigid = rollBangs.worldRigid;
		const rpx = restBangs.positions[tipIdx * 2] ?? 0;
		const rpy = restBangs.positions[tipIdx * 2 + 1] ?? 0;
		const rigidTipX = rpx * Math.cos(rigid.angleRad) - rpy * Math.sin(rigid.angleRad) + rigid.tx;
		const actualTipX = rollBangs.positions[tipIdx * 2] ?? 0;
		// 歪头 -20° 左侧低，重力侧偏为负方向 (向左侧) 或发梢相对刚体向重力垂向偏离
		expect(Math.abs(actualTipX - rigidTipX)).toBeGreaterThanOrEqual(4.0);

		// 4) 待机微风：physicsScale=1.0 时发梢有明显微风峰峰值 (>= 2.5px)、发根 < 0.1px；physicsScale=0 时严格为 0
		let minTipX = Infinity;
		let maxTipX = -Infinity;
		let maxRootDelta = 0;
		for (let step = 0; step < 30; step += 1) {
			const tSec = step * 0.25;
			const breath = 0.5 + 0.5 * Math.sin(tSec * 1.5);
			const f = evaluateRigMeshes(
				templates,
				{ ...createDefaultParams(), ParamBreath: breath },
				{},
				undefined,
				{ breezeTimeSec: tSec, physicsScale: 1.0 },
			);
			const b = f.byId.get('hair_bangs')!;
			const tx = sampleRowMeanX(b, b.part.meshGrid.rows);
			const rx = sampleRowMeanX(b, 0);
			minTipX = Math.min(minTipX, tx);
			maxTipX = Math.max(maxTipX, tx);
			maxRootDelta = Math.max(maxRootDelta, Math.abs(rx - sampleRowMeanX(restBangs, 0)));
		}
		expect(maxTipX - minTipX).toBeGreaterThanOrEqual(2.5);
		expect(maxRootDelta).toBeLessThan(0.1);

		const zeroBreeze = evaluateRigMeshes(
			templates,
			createDefaultParams(),
			{},
			undefined,
			{ breezeTimeSec: 1.75, physicsScale: 0 },
		);
		for (const hairId of ['hair_bangs', 'hair_side_L', 'hair_side_R', 'hair_back', 'ahoge']) {
			const a = restFrame.byId.get(hairId)!.positions;
			const b = zeroBreeze.byId.get(hairId)!.positions;
			for (let i = 0; i < a.length; i += 1) {
				expect(b[i]).toBeCloseTo(a[i]!, 5);
			}
		}
	});

	it('produces true 3D opposite pitch parallax on both ears (sink on pitch-up, lift on pitch-down)', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const upFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleY: 30 });
		const downFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleY: -30 });

		const meanY = (positions: Float32Array): number => {
			let sum = 0;
			const count = positions.length / 2;
			for (let i = 1; i < positions.length; i += 2) sum += positions[i] ?? 0;
			return sum / count;
		};

		const restFaceY = meanY(restFrame.byId.get('face_base')!.positions);
		const restEarLY = meanY(restFrame.byId.get('ear_L')!.positions);
		const restEarRY = meanY(restFrame.byId.get('ear_R')!.positions);

		// 抬头 (ParamAngleY=+30)：脸部上抬 (-y)，双耳位于转轴后方明确下沉 (+y)
		const upFaceY = meanY(upFrame.byId.get('face_base')!.positions);
		const upEarLY = meanY(upFrame.byId.get('ear_L')!.positions);
		const upEarRY = meanY(upFrame.byId.get('ear_R')!.positions);
		expect(upFaceY).toBeLessThan(restFaceY - 2.0);
		expect(upEarLY).toBeGreaterThan(restEarLY + 4.0);
		expect(upEarRY).toBeGreaterThan(restEarRY + 4.0);
		expect((upEarLY - restEarLY) - (upFaceY - restFaceY)).toBeGreaterThanOrEqual(10.0);

		// 低头 (ParamAngleY=-30)：脸部下沉 (+y)，双耳明确上抬 (-y)
		const downFaceY = meanY(downFrame.byId.get('face_base')!.positions);
		const downEarLY = meanY(downFrame.byId.get('ear_L')!.positions);
		const downEarRY = meanY(downFrame.byId.get('ear_R')!.positions);
		expect(downFaceY).toBeGreaterThan(restFaceY + 4.0);
		expect(downEarLY).toBeLessThan(restEarLY - 4.0);
		expect(downEarRY).toBeLessThan(restEarRY - 4.0);
		expect((downFaceY - restFaceY) - (downEarLY - restEarLY)).toBeGreaterThanOrEqual(10.0);
	});

	it('symmetrically squashes far ear and keeps near ear full on Yaw +/-30', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const yawPos = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleX: 30 });
		const yawNeg = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleX: -30 });

		const widthOf = (frame: ReturnType<typeof evaluateRigMeshes>, id: string): number => {
			const box = getBBox(frame.byId.get(id)!.positions);
			return box.maxX - box.minX;
		};

		const restL = widthOf(restFrame, 'ear_L');
		const restR = widthOf(restFrame, 'ear_R');

		// ParamAngleX=+30: ear_R 为远侧耳大幅透视压扁 (<=0.68x)，ear_L 为近侧耳饱满微展 (>=0.98x)
		expect(widthOf(yawPos, 'ear_R')).toBeLessThanOrEqual(restR * 0.68);
		expect(widthOf(yawPos, 'ear_L')).toBeGreaterThanOrEqual(restL * 0.98);

		// ParamAngleX=-30: 完全左右镜像对称
		expect(widthOf(yawNeg, 'ear_L')).toBeLessThanOrEqual(restL * 0.68);
		expect(widthOf(yawNeg, 'ear_R')).toBeGreaterThanOrEqual(restR * 0.98);
	});

	it('keeps near ear root strictly tucked inside deformed face_base cheek across extreme yaw and diagonal poses', () => {
		const sampleMeshUv = (
			frame: ReturnType<typeof evaluateRigMeshes>,
			partId: string,
			u: number,
			v: number,
		): readonly [number, number] => {
			const evaluated = frame.byId.get(partId)!;
			const cols = evaluated.part.meshGrid.cols;
			const rows = evaluated.part.meshGrid.rows;
			const fu = Math.max(0, Math.min(1, u)) * cols;
			const fv = Math.max(0, Math.min(1, v)) * rows;
			const c0 = Math.min(cols - 1, Math.floor(fu));
			const r0 = Math.min(rows - 1, Math.floor(fv));
			const tu = fu - c0;
			const tv = fv - r0;
			const stride = cols + 1;
			const p = evaluated.positions;
			const at = (c: number, r: number): readonly [number, number] => [
				p[(r * stride + c) * 2] ?? 0,
				p[(r * stride + c) * 2 + 1] ?? 0,
			];
			const p00 = at(c0, r0);
			const p10 = at(c0 + 1, r0);
			const p01 = at(c0, r0 + 1);
			const p11 = at(c0 + 1, r0 + 1);
			return [
				p00[0] * (1 - tu) * (1 - tv) +
					p10[0] * tu * (1 - tv) +
					p01[0] * (1 - tu) * tv +
					p11[0] * tu * tv,
				p00[1] * (1 - tu) * (1 - tv) +
					p10[1] * tu * (1 - tv) +
					p01[1] * (1 - tu) * tv +
					p11[1] * tu * tv,
			];
		};

		const cases: ReadonlyArray<{
			readonly label: string;
			readonly nearEar: 'ear_L' | 'ear_R';
			readonly params: Partial<Record<ModelParamId, number>>;
		}> = [
			{ label: 'Yaw +30', nearEar: 'ear_L', params: { ParamAngleX: 30 } },
			{ label: 'Yaw -30', nearEar: 'ear_R', params: { ParamAngleX: -30 } },
			{
				label: 'Diag +30/+30/+15',
				nearEar: 'ear_L',
				params: { ParamAngleX: 30, ParamAngleY: 30, ParamAngleZ: 15 },
			},
			{
				label: 'Diag -30/-30/-15',
				nearEar: 'ear_R',
				params: { ParamAngleX: -30, ParamAngleY: -30, ParamAngleZ: -15 },
			},
		];

		for (const item of cases) {
			const frame = evaluateRigMeshes(templates, { ...createDefaultParams(), ...item.params });
			const headAngle = frame.byId.get('face_base')!.worldRigid.angleRad;
			const cosA = Math.cos(-headAngle);
			const sinA = Math.sin(-headAngle);

			// 分别检查耳根中线对应的 face_base 脸颊真实轮廓与近侧耳不透明舌片内边界（u=0.80 / 0.20）
			const cheekPt =
				item.nearEar === 'ear_L'
					? sampleMeshUv(frame, 'face_base', 0.112, 0.709)
					: sampleMeshUv(frame, 'face_base', 0.888, 0.709);
			const earTabInnerPt =
				item.nearEar === 'ear_L'
					? sampleMeshUv(frame, 'ear_L', 0.80, 0.50)
					: sampleMeshUv(frame, 'ear_R', 0.20, 0.50);

			// 投影回头部局部横轴：正值表示近侧耳不透明舌片严格深入脸颊背后（零缝隙）
			const localDx =
				item.nearEar === 'ear_L'
					? (earTabInnerPt[0] - cheekPt[0]) * cosA - (earTabInnerPt[1] - cheekPt[1]) * sinA
					: (cheekPt[0] - earTabInnerPt[0]) * cosA - (cheekPt[1] - earTabInnerPt[1]) * sinA;
			expect(localDx, `${item.label} near ear opaque tab overlap`).toBeGreaterThan(1.0);
		}
	});

	it('keeps deduplicated hair_back tucked strictly inside hair_side_L/R + hair_bangs envelope at Rest and Yaw +/-30', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const yawPos = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleX: 30 });
		const yawNeg = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamAngleX: -30 });

		// AC-06 异号纵深保持成立
		const backShiftPos =
			meanX(yawPos.byId.get('hair_back')!.positions) -
			meanX(restFrame.byId.get('hair_back')!.positions);
		const bangsShiftPos =
			meanX(yawPos.byId.get('hair_bangs')!.positions) -
			meanX(restFrame.byId.get('hair_bangs')!.positions);
		expect(backShiftPos).toBeLessThan(0);
		expect(Math.sign(backShiftPos)).toBe(-Math.sign(bangsShiftPos));

		// Rest 与 Yaw +/-30 下：hair_back 顶部低于 hair_bangs 发顶（无双头皮、无呆毛残根），
		// 左右外轮廓严格收束在 hair_side_L / hair_side_R 外轮廓以内（杜绝双套卷发梢与外圈细丝重影）
		for (const [label, frame] of [
			['Rest', restFrame],
			['Yaw+30', yawPos],
			['Yaw-30', yawNeg],
		] as const) {
			const backBox = getBBox(frame.byId.get('hair_back')!.positions);
			const bangsBox = getBBox(frame.byId.get('hair_bangs')!.positions);
			const sideLBox = getBBox(frame.byId.get('hair_side_L')!.positions);
			const sideRBox = getBBox(frame.byId.get('hair_side_R')!.positions);

			expect(backBox.minY, `${label} hair_back crown below bangs`).toBeGreaterThan(bangsBox.minY + 6.0);
			expect(backBox.minX, `${label} hair_back left inside side_L outer`).toBeGreaterThan(
				sideLBox.minX + 25.0,
			);
			expect(backBox.maxX, `${label} hair_back right inside side_R outer`).toBeLessThan(
				sideRBox.maxX - 25.0,
			);
		}
	});

	it('maintains >=8px solid purple temple overlap between hair_bangs and hair_side_L/R under t=3.30s strong bangs sway and mirror', () => {
		const sampleMeshUv = (
			frame: ReturnType<typeof evaluateRigMeshes>,
			partId: string,
			u: number,
			v: number,
		): readonly [number, number] => {
			const evaluated = frame.byId.get(partId)!;
			const cols = evaluated.part.meshGrid.cols;
			const rows = evaluated.part.meshGrid.rows;
			const fu = Math.max(0, Math.min(1, u)) * cols;
			const fv = Math.max(0, Math.min(1, v)) * rows;
			const c0 = Math.min(cols - 1, Math.floor(fu));
			const r0 = Math.min(rows - 1, Math.floor(fv));
			const tu = fu - c0;
			const tv = fv - r0;
			const stride = cols + 1;
			const p = evaluated.positions;
			const at = (c: number, r: number): readonly [number, number] => [
				p[(r * stride + c) * 2] ?? 0,
				p[(r * stride + c) * 2 + 1] ?? 0,
			];
			const p00 = at(c0, r0);
			const p10 = at(c0 + 1, r0);
			const p01 = at(c0, r0 + 1);
			const p11 = at(c0 + 1, r0 + 1);
			return [
				p00[0] * (1 - tu) * (1 - tv) +
					p10[0] * tu * (1 - tv) +
					p01[0] * (1 - tu) * tv +
					p11[0] * tu * tv,
				p00[1] * (1 - tu) * (1 - tv) +
					p10[1] * tu * (1 - tv) +
					p01[1] * (1 - tu) * tv +
					p11[1] * tu * tv,
			];
		};

		const bangsBounds = templates.byId.get('hair_bangs')!.part.bounds;
		const sideLBounds = templates.byId.get('hair_side_L')!.part.bounds;
		const sideRBounds = templates.byId.get('hair_side_R')!.part.bounds;

		// 实测 alpha>=180 实心紫发边界锚点（y=220, 240, 260, 265 额角段）
		const templeChecks: ReadonlyArray<{
			readonly ly: number;
			readonly bangsSolidL: number;
			readonly bangsSolidR: number;
			readonly sideLSolidInner: number;
			readonly sideRSolidInner: number;
		}> = [
			{ ly: 220, bangsSolidL: 460.1, bangsSolidR: 630.1, sideLSolidInner: 500.0, sideRSolidInner: 591.6 },
			{ ly: 240, bangsSolidL: 460.5, bangsSolidR: 629.3, sideLSolidInner: 497.9, sideRSolidInner: 594.2 },
			{ ly: 260, bangsSolidL: 461.7, bangsSolidR: 628.2, sideLSolidInner: 491.0, sideRSolidInner: 601.5 },
			{ ly: 265, bangsSolidL: 462.8, bangsSolidR: 627.4, sideLSolidInner: 487.6, sideRSolidInner: 604.0 },
		];

		// 工况 1: 复现 Sin 录屏 t=3.30s（Yaw -15°, Pitch +8°, 刘海强左摆 -14°）-> 右额角 (月牙发夹正下方) 零秃缝
		const leftSwayFrame = evaluateRigMeshes(
			templates,
			{ ...createDefaultParams(), ParamAngleX: -15, ParamAngleY: 8 },
			{ hair_bangs: -14 },
		);
		// 工况 2: 左右镜像（Yaw +15°, Pitch +8°, 刘海强右摆 +14°）-> 左额角零秃缝
		const rightSwayFrame = evaluateRigMeshes(
			templates,
			{ ...createDefaultParams(), ParamAngleX: 15, ParamAngleY: 8 },
			{ hair_bangs: 14 },
		);

		for (const row of templeChecks) {
			const vBangs = (row.ly - bangsBounds.y) / bangsBounds.height;
			const vSideR = (row.ly - sideRBounds.y) / sideRBounds.height;
			const vSideL = (row.ly - sideLBounds.y) / sideLBounds.height;

			const uBangsR = (row.bangsSolidR - bangsBounds.x) / bangsBounds.width;
			const uSideRInner = (row.sideRSolidInner - sideRBounds.x) / sideRBounds.width;
			const rightBangsEdge = sampleMeshUv(leftSwayFrame, 'hair_bangs', uBangsR, vBangs);
			const rightSideInner = sampleMeshUv(leftSwayFrame, 'hair_side_R', uSideRInner, vSideR);
			expect(
				rightBangsEdge[0] - rightSideInner[0],
				`t=3.30s left sway right-temple overlap at y=${row.ly}`,
			).toBeGreaterThanOrEqual(8.0);

			const uBangsL = (row.bangsSolidL - bangsBounds.x) / bangsBounds.width;
			const uSideLInner = (row.sideLSolidInner - sideLBounds.x) / sideLBounds.width;
			const leftBangsEdge = sampleMeshUv(rightSwayFrame, 'hair_bangs', uBangsL, vBangs);
			const leftSideInner = sampleMeshUv(rightSwayFrame, 'hair_side_L', uSideLInner, vSideL);
			expect(
				leftSideInner[0] - leftBangsEdge[0],
				`mirror right sway left-temple overlap at y=${row.ly}`,
			).toBeGreaterThanOrEqual(8.0);
		}
	});

	it('keeps eye_L_crease and eye_R_crease hidden across rest and full brow range when overlapping brow_L/R', () => {
		const boxesOverlap = (
			a: { x: number; y: number; width: number; height: number },
			b: { x: number; y: number; width: number; height: number },
		): boolean =>
			a.x < b.x + b.width &&
			a.x + a.width > b.x &&
			a.y < b.y + b.height &&
			a.y + a.height > b.y;

		const pairs = [
			['eye_L_crease', 'brow_L'],
			['eye_R_crease', 'brow_R'],
		] as const;

		const samples = [-1, -0.5, 0, 0.5, 1];
		for (const browY of samples) {
			const frame = evaluateRigMeshes(templates, {
				...createDefaultParams(),
				ParamBrowLY: browY,
				ParamBrowRY: browY,
			});
			for (const [creaseId, browId] of pairs) {
				const crease = frame.byId.get(creaseId)!;
				const brow = frame.byId.get(browId)!;
				if (boxesOverlap(crease.part.bounds, brow.part.bounds)) {
					expect(crease.opacity, `${creaseId} opacity at browY=${browY}`).toBe(0);
					expect(crease.visible, `${creaseId} visible at browY=${browY}`).toBe(false);
				}
			}
		}
	});
});
