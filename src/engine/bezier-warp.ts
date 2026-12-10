function clamp01(t: number): number {
	return t < 0 ? 0 : t > 1 ? 1 : t;
}

export function bernstein3(t: number): readonly [number, number, number, number] {
	const u = clamp01(t);
	const inv = 1 - u;
	const inv2 = inv * inv;
	const u2 = u * u;
	return [inv2 * inv, 3 * inv2 * u, 3 * inv * u2, u2 * u];
}

export function evalBezierPath1D(
	u: number,
	p0: number,
	p1: number,
	p2: number,
	p3: number,
): number {
	const [b0, b1, b2, b3] = bernstein3(u);
	return b0 * p0 + b1 * p1 + b2 * p2 + b3 * p3;
}

export function evalBezierSurface4x4(
	u: number,
	v: number,
	ctrlX: Float32Array,
	ctrlY: Float32Array,
): readonly [number, number] {
	const bu = bernstein3(u);
	const bv = bernstein3(v);
	let ox = 0;
	let oy = 0;
	for (let row = 0; row < 4; row += 1) {
		const wv = bv[row]!;
		const base = row * 4;
		for (let col = 0; col < 4; col += 1) {
			const w = wv * bu[col]!;
			ox += (ctrlX[base + col] ?? 0) * w;
			oy += (ctrlY[base + col] ?? 0) * w;
		}
	}
	return [ox, oy];
}

export interface BezierSurface4x4Grid {
	readonly ctrlX: Float32Array;
	readonly ctrlY: Float32Array;
}

export function createFaceContourSurface4x4(
	yawNorm: number,
	pitchNorm: number,
	width: number,
	height: number,
): BezierSurface4x4Grid {
	const ctrlX = new Float32Array(16);
	const ctrlY = new Float32Array(16);

	for (let r = 0; r < 4; r += 1) {
		const v = r / 3;
		const jawWeight = v * v;
		const cheekBell = Math.sin(Math.PI * Math.min(1, v * 1.15));
		for (let c = 0; c < 4; c += 1) {
			const u = c / 3;
			const s = 2 * u - 1;
			const farSide = s * yawNorm > 0 ? 1 : 0;
			const cheekInward = -yawNorm * Math.abs(s) * (farSide ? 0.052 : 0.018) * cheekBell * width;
			const chinShiftX = yawNorm * 0.032 * jawWeight * width;
			const contourY =
				-pitchNorm * (0.014 * (1 - v) - 0.028 * jawWeight) * height +
				Math.abs(yawNorm) * 0.008 * jawWeight * (1 - Math.abs(s)) * height;

			const idx = r * 4 + c;
			ctrlX[idx] = cheekInward + chinShiftX;
			ctrlY[idx] = contourY;
		}
	}

	return { ctrlX, ctrlY };
}

export function createHairBackWaveSurface4x4(
	segAnglesDeg: readonly [number, number, number],
	maxShiftPx: number,
	maxAngleDeg: number,
): BezierSurface4x4Grid {
	const ctrlX = new Float32Array(16);
	const ctrlY = new Float32Array(16);
	const safeMax = maxAngleDeg > 0 ? maxAngleDeg : 20;
	const r0 = Math.max(-1, Math.min(1, segAnglesDeg[0] / safeMax));
	const r1 = Math.max(-1, Math.min(1, segAnglesDeg[1] / safeMax));
	const r2 = Math.max(-1, Math.min(1, segAnglesDeg[2] / safeMax));
	const rowShiftX = [0, r0 * maxShiftPx * 0.28, r1 * maxShiftPx * 0.68, r2 * maxShiftPx];
	const rowArcY = [
		0,
		-Math.abs(r0) * maxShiftPx * 0.04,
		-Math.abs(r1) * maxShiftPx * 0.08,
		-Math.abs(r2) * maxShiftPx * 0.13,
	];

	for (let r = 0; r < 4; r += 1) {
		const sx = rowShiftX[r]!;
		const sy = rowArcY[r]!;
		for (let c = 0; c < 4; c += 1) {
			const edgeFlair = 1 + 0.16 * Math.abs(2 * (c / 3) - 1);
			const idx = r * 4 + c;
			ctrlX[idx] = sx * edgeFlair;
			ctrlY[idx] = sy;
		}
	}

	return { ctrlX, ctrlY };
}

export function createTorsoBreathSurface4x4(
	bodyYawNorm: number,
	bodyPitchNorm: number,
	breath: number,
	width: number,
	height: number,
): BezierSurface4x4Grid {
	const ctrlX = new Float32Array(16);
	const ctrlY = new Float32Array(16);

	for (let r = 0; r < 4; r += 1) {
		const v = r / 3;
		const chestBell = Math.sin(Math.PI * Math.min(1, v * 1.35));
		const upperWeight = 1 - v;
		for (let c = 0; c < 4; c += 1) {
			const u = c / 3;
			const s = 2 * u - 1;
			const chestExpandX = s * breath * 0.011 * chestBell * width;
			const twistX = bodyYawNorm * upperWeight * 0.024 * width;
			const liftY =
				-breath * 0.008 * upperWeight * height -
				bodyPitchNorm * 0.016 * upperWeight * height;
			const idx = r * 4 + c;
			ctrlX[idx] = chestExpandX + twistX;
			ctrlY[idx] = liftY;
		}
	}

	return { ctrlX, ctrlY };
}

export function evalUpperLashArc1D(
	u: number,
	isScreenLeft: boolean,
	open: number,
	smile: number,
	wingLagPx: number,
): number {
	const closeT = 1 - clamp01(open);
	const outerU = isScreenLeft ? 1 - clamp01(u) : clamp01(u);
	const archSmile = -smile * 4.6;
	const flattenClose = closeT * 2.2;
	const baseY = evalBezierPath1D(
		u,
		flattenClose * 0.3,
		archSmile + flattenClose,
		archSmile + flattenClose,
		flattenClose * 0.3,
	);
	const wingFlutter = outerU * outerU * wingLagPx;
	return baseY + wingFlutter;
}

export function evalBrowCurve1D(
	u: number,
	isScreenLeft: boolean,
	browY: number,
	browAngle: number,
): number {
	const innerToOuter = isScreenLeft ? 1 - clamp01(u) : clamp01(u);
	const lift = -browY * 2.2;
	const innerShift = browAngle * 3.2;
	const outerShift = -browAngle * 2.8;
	const midArch = -Math.abs(browY) * 1.4 - browAngle * 1.0;
	return evalBezierPath1D(
		innerToOuter,
		lift + innerShift,
		lift + midArch,
		lift + midArch * 0.7,
		lift + outerShift,
	);
}

export function evalMouthCurve1D(
	u: number,
	mouthForm: number,
	openY: number,
): number {
	const cornerLift = -mouthForm * (3.6 + openY * 1.8);
	const centerDrop = mouthForm * (0.9 + openY * 0.6);
	return evalBezierPath1D(u, cornerLift, centerDrop, centerDrop, cornerLift);
}
