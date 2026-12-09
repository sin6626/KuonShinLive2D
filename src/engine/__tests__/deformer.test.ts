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

describe('deformer (2.5D procedural mesh evaluator)', () => {
	const manifest = loadRealRig();
	const templates = createRigMeshTemplates(manifest);

	it('produces AC-06 depth parallax ordering, opposite hair_back shift, and far-side narrowing at ParamAngleX=30', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const yawParams = { ...createDefaultParams(), ParamAngleX: 30 };
		const yawFrame = evaluateRigMeshes(templates, yawParams);

		const shiftOf = (id: string): number => {
			const r = restFrame.byId.get(id);
			const d = yawFrame.byId.get(id);
			if (!r || !d) throw new Error(`Missing part ${id}`);
			return meanX(d.positions) - meanX(r.positions);
		};

		const bangsShift = shiftOf('hair_bangs');
		const faceShift = shiftOf('face_base');
		const backShift = shiftOf('hair_back');

		expect(bangsShift).toBeGreaterThan(faceShift);
		expect(faceShift).toBeGreaterThan(0);
		expect(backShift).toBeLessThan(0);
		expect(Math.sign(backShift)).toBe(-Math.sign(bangsShift));

		const faceAxisX = templates.headAxis.x;
		const restFace = restFrame.byId.get('face_base')!;
		const yawFace = yawFrame.byId.get('face_base')!;
		const restRightHalfWidth = getBBox(restFace.positions).maxX - faceAxisX;
		const yawRightHalfWidth = getBBox(yawFace.positions).maxX - (faceAxisX + faceShift);
		expect(yawRightHalfWidth).toBeLessThan(restRightHalfWidth);

		const restLeftEye = restFrame.byId.get('eye_left_sclera')!;
		const yawLeftEye = yawFrame.byId.get('eye_left_sclera')!;
		const restEyeWidth = getBBox(restLeftEye.positions).maxX - getBBox(restLeftEye.positions).minX;
		const yawEyeWidth = getBBox(yawLeftEye.positions).maxX - getBBox(yawLeftEye.positions).minX;
		expect(yawEyeWidth).toBeLessThan(restEyeWidth);
	});

	it('rotates head hierarchy by 30 deg (+/-0.5) and neck by ~5.4 deg at ParamAngleZ=30', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const rollParams = { ...createDefaultParams(), ParamAngleZ: 30 };
		const rollFrame = evaluateRigMeshes(templates, rollParams);

		const headPivot = templates.headAxis;
		expect(headPivot.x).toBeCloseTo(545.878, 3);
		expect(headPivot.y).toBeCloseTo(338.253, 3);

		for (const id of ['face_base', 'hair_bangs', 'eye_left_iris']) {
			const restPart = restFrame.byId.get(id)!;
			const rollPart = rollFrame.byId.get(id)!;
			const angleDeg = measureRotationDegAroundPivot(
				restPart.positions,
				rollPart.positions,
				headPivot.x,
				headPivot.y,
			);
			expect(Math.abs(angleDeg - 30)).toBeLessThanOrEqual(0.5);
		}

		const restNeck = restFrame.byId.get('neck')!;
		const rollNeck = rollFrame.byId.get('neck')!;
		const neckPivot = restNeck.part.pivot;
		const neckAngleDeg = measureRotationDegAroundPivot(
			restNeck.positions,
			rollNeck.positions,
			neckPivot.x,
			neckPivot.y,
		);
		expect(Math.abs(neckAngleDeg - 5.4)).toBeLessThanOrEqual(0.2);
	});

	it('squashes default mouth to closeCurve within <= 2.0 logical px and collapses eyes at eyeOpen=0', () => {
		const defaultFrame = evaluateRigMeshes(templates, createDefaultParams());
		const mouthEval = defaultFrame.byId.get('mouth')!;
		const closeCurve = mouthEval.part.closeCurve!;
		expect(closeCurve.length).toBeGreaterThanOrEqual(2);

		let maxCenterDev = 0;
		let maxVertDev = 0;
		const cols = mouthEval.part.meshGrid.cols;
		const rows = mouthEval.part.meshGrid.rows;
		const stride = cols + 1;
		for (let c = 0; c <= cols; c += 1) {
			const topIdx = c * 2;
			const botIdx = (rows * stride + c) * 2;
			const x = mouthEval.positions[topIdx] ?? 0;
			const yTop = mouthEval.positions[topIdx + 1] ?? 0;
			const yBot = mouthEval.positions[botIdx + 1] ?? 0;
			const midY = (yTop + yBot) * 0.5;
			const curveY = sampleCurveY(closeCurve, x);
			maxCenterDev = Math.max(maxCenterDev, Math.abs(midY - curveY));
			maxVertDev = Math.max(maxVertDev, Math.abs(yTop - curveY), Math.abs(yBot - curveY));
		}
		expect(maxCenterDev).toBeLessThanOrEqual(0.05);
		expect(maxVertDev).toBeLessThanOrEqual(2.0);

		const closedEyeFrame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamEyeLOpen: 0,
			ParamEyeROpen: 0,
		});
		for (const scleraId of ['eye_left_sclera', 'eye_right_sclera'] as const) {
			const sclera = closedEyeFrame.byId.get(scleraId)!;
			const eyeCurve = sclera.part.eyeCloseCurve!;
			expect(sclera.opacity).toBe(0);
			for (let i = 0; i < sclera.positions.length; i += 2) {
				const x = sclera.positions[i] ?? 0;
				const y = sclera.positions[i + 1] ?? 0;
				expect(Math.abs(y - sampleCurveY(eyeCurve, x))).toBeLessThan(1e-4);
			}
		}
		for (const lidId of ['eye_left_lid', 'eye_right_lid'] as const) {
			const lid = closedEyeFrame.byId.get(lidId)!;
			const box = getBBox(lid.positions);
			expect(box.maxY - box.minY).toBeGreaterThan(2.0);
			expect(lid.opacity).toBe(1);
		}

		const smileClosedFrame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamEyeLOpen: 0,
			ParamEyeROpen: 0,
			ParamEyeLSmile: 1,
			ParamEyeRSmile: 1,
		});
		for (const lidId of ['eye_left_lid', 'eye_right_lid'] as const) {
			const box = getBBox(smileClosedFrame.byId.get(lidId)!.positions);
			expect(box.maxY - box.minY).toBeGreaterThan(2.0);
		}

		const halfOpenFrame = evaluateRigMeshes(templates, {
			...createDefaultParams(),
			ParamEyeLOpen: 0.4,
			ParamEyeROpen: 0.4,
		});
		expect(halfOpenFrame.byId.get('eye_left_sclera')!.opacity).toBe(1);
		expect(halfOpenFrame.byId.get('eye_right_sclera')!.opacity).toBe(1);
	});

	it('anchors hair_back crown on extreme downward diagonals and keeps glasses pitch-aligned with eyes', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());

		for (const yaw of [-30, 0, 30]) {
			const downFrame = evaluateRigMeshes(templates, {
				...createDefaultParams(),
				ParamAngleX: yaw,
				ParamAngleY: -30,
			});
			const backMinY = getBBox(downFrame.byId.get('hair_back')!.positions).minY;
			const sideMinY = Math.min(
				getBBox(downFrame.byId.get('hair_side_left')!.positions).minY,
				getBBox(downFrame.byId.get('hair_side_right')!.positions).minY,
			);
			expect(backMinY).toBeGreaterThanOrEqual(sideMinY - 4);
		}

		const restEyeY =
			(getBBox(restFrame.byId.get('eye_left_sclera')!.positions).minY +
				getBBox(restFrame.byId.get('eye_left_sclera')!.positions).maxY) *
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
			const eyeBox = getBBox(poseFrame.byId.get('eye_left_sclera')!.positions);
			const glassesBox = getBBox(poseFrame.byId.get('glasses')!.positions);
			const eyeShiftY = (eyeBox.minY + eyeBox.maxY) * 0.5 - restEyeY;
			const glassesShiftY = (glassesBox.minY + glassesBox.maxY) * 0.5 - restGlassesY;
			expect(Math.abs(glassesShiftY - eyeShiftY)).toBeLessThan(3.0);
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
			meanX(yaw30Frame.byId.get('eye_left_sclera')!.positions) -
			meanX(restFrame.byId.get('eye_left_sclera')!.positions);
		expect(glassesShiftX).toBeGreaterThan(eyeShiftX);
	});

	it('keeps hairclip_moon strictly rigid while tracking deformed hair_bangs', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const deformedFrame = evaluateRigMeshes(
			templates,
			{ ...createDefaultParams(), ParamAngleX: 30, ParamAngleY: -25, ParamAngleZ: 20 },
			{ hair_bangs: 14 },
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
		expect(Math.hypot((defClip.positions[0] ?? 0) - (restClip.positions[0] ?? 0), (defClip.positions[1] ?? 1) - (restClip.positions[1] ?? 1))).toBeGreaterThan(5);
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

	it('inherits only parent rigid translate+rotate (not parent scale or parallax) and extends curves past endpoints', () => {
		const restFrame = evaluateRigMeshes(templates, createDefaultParams());
		const breathFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamBreath: 1 });

		const restFace = getBBox(restFrame.byId.get('face_base')!.positions);
		const breathFace = getBBox(breathFrame.byId.get('face_base')!.positions);
		expect(breathFace.minY - restFace.minY).toBeCloseTo(-3.2, 4);
		expect(breathFace.maxX - breathFace.minX).toBeCloseTo(restFace.maxX - restFace.minX, 4);
		expect(breathFace.maxY - breathFace.minY).toBeCloseTo(restFace.maxY - restFace.minY, 4);

		const bodyYawFrame = evaluateRigMeshes(templates, { ...createDefaultParams(), ParamBodyAngleX: 10 });
		const bodyYawFace = getBBox(bodyYawFrame.byId.get('face_base')!.positions);
		expect(bodyYawFace.minX).toBeCloseTo(restFace.minX, 4);
		expect(bodyYawFace.maxX).toBeCloseTo(restFace.maxX, 4);

		const mouthCurve = restFrame.byId.get('mouth')!.part.closeCurve!;
		expect(sampleCurveY(mouthCurve, mouthCurve[0]![0] - 50)).toBe(mouthCurve[0]![1]);
		expect(sampleCurveY(mouthCurve, mouthCurve[mouthCurve.length - 1]![0] + 50)).toBe(
			mouthCurve[mouthCurve.length - 1]![1],
		);
	});

	it('keeps all AC-03 extreme poses finite with neck overlapping face_base', () => {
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
			expect(frame.parts).toHaveLength(25);
			assertAllFinite(frame.parts);

			const neckBox = getBBox(frame.byId.get('neck')!.positions);
			const faceBox = getBBox(frame.byId.get('face_base')!.positions);
			const xOverlap = Math.min(neckBox.maxX, faceBox.maxX) - Math.max(neckBox.minX, faceBox.minX);
			const yOverlap = Math.min(neckBox.maxY, faceBox.maxY) - Math.max(neckBox.minY, faceBox.minY);
			expect(xOverlap).toBeGreaterThan(15);
			expect(yOverlap).toBeGreaterThan(10);
		}
	});
});
