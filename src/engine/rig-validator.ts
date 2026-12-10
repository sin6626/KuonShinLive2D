import {
	EXPRESSION_IDS,
	EXPRESSION_ID_SET,
	EXPRESSION_MAX_TRANSITION_MS,
	EXPRESSION_MIN_TRANSITION_MS,
	EYE_OPEN_PARAM_SET,
	MODEL_PARAM_ID_SET,
	REQUIRED_INDEPENDENT_PART_IDS,
	RIG_MAX_PARTS,
	RIG_MIN_PARTS,
	VIRTUAL_ROOT_IDS,
} from './constants.ts';
import type {
	CameraPreset,
	ExpressionId,
	EyeOpenParamId,
	ModelParamId,
	Point2D,
	RigBounds,
	RigCameraPreset,
	RigDeformer,
	RigExpression,
	RigExpressionImpulse,
	RigHitArea,
	RigManifest,
	RigMeshGrid,
	RigPart,
	RigPhysicsChain,
	RigPivot,
	RigValidationResult,
} from './types.ts';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveNumber(value: unknown): value is number {
	return isFiniteNumber(value) && value > 0;
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function isModelParamId(value: unknown): value is ModelParamId {
	return typeof value === 'string' && MODEL_PARAM_ID_SET.has(value);
}

function isEyeOpenParamId(value: unknown): value is EyeOpenParamId {
	return typeof value === 'string' && EYE_OPEN_PARAM_SET.has(value);
}

function isExpressionId(value: unknown): value is ExpressionId {
	return typeof value === 'string' && EXPRESSION_ID_SET.has(value);
}

function parsePoint2D(value: unknown): Point2D | null {
	if (!Array.isArray(value) || value.length !== 2) return null;
	const x: unknown = value[0];
	const y: unknown = value[1];
	if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
	return [x, y];
}

function parseCurve(value: unknown): readonly Point2D[] | null {
	if (!Array.isArray(value) || value.length < 2) return null;
	const points: Point2D[] = [];
	for (const item of value) {
		const pt = parsePoint2D(item);
		if (!pt) return null;
		points.push(pt);
	}
	return points;
}

function parseCameraPreset(
	raw: unknown,
	name: CameraPreset,
	errors: string[],
): RigCameraPreset | null {
	if (!isRecord(raw)) {
		errors.push(`cameras.${name} must be an object`);
		return null;
	}
	const { centerX, centerY, visibleHeight } = raw;
	if (!isFiniteNumber(centerX) || !isFiniteNumber(centerY) || !isPositiveNumber(visibleHeight)) {
		errors.push(`cameras.${name} requires finite centerX/centerY and visibleHeight > 0`);
		return null;
	}
	return { centerX, centerY, visibleHeight };
}

function parseMeta(raw: unknown, errors: string[]): RigManifest['meta'] | null {
	if (!isRecord(raw)) {
		errors.push('meta must be an object');
		return null;
	}
	const {
		id,
		version,
		canvasWidth,
		canvasHeight,
		maxYawDeg,
		maxPitchDeg,
		bodyMaxYawDeg,
		bodyMaxPitchDeg,
		registrationRef,
	} = raw;

	if (!isNonEmptyString(id)) errors.push('meta.id must be a non-empty string');
	if (!isPositiveInteger(version)) errors.push('meta.version must be a positive integer');
	if (!isPositiveNumber(canvasWidth)) errors.push('meta.canvasWidth must be > 0');
	if (!isPositiveNumber(canvasHeight)) errors.push('meta.canvasHeight must be > 0');
	if (!isPositiveNumber(maxYawDeg)) errors.push('meta.maxYawDeg must be > 0');
	if (!isPositiveNumber(maxPitchDeg)) errors.push('meta.maxPitchDeg must be > 0');
	if (!isPositiveNumber(bodyMaxYawDeg)) errors.push('meta.bodyMaxYawDeg must be > 0');
	if (!isPositiveNumber(bodyMaxPitchDeg)) errors.push('meta.bodyMaxPitchDeg must be > 0');
	if (registrationRef !== undefined && !isNonEmptyString(registrationRef)) {
		errors.push('meta.registrationRef must be a non-empty string when provided');
	}

	if (
		!isNonEmptyString(id) ||
		!isPositiveInteger(version) ||
		!isPositiveNumber(canvasWidth) ||
		!isPositiveNumber(canvasHeight) ||
		!isPositiveNumber(maxYawDeg) ||
		!isPositiveNumber(maxPitchDeg) ||
		!isPositiveNumber(bodyMaxYawDeg) ||
		!isPositiveNumber(bodyMaxPitchDeg)
	) {
		return null;
	}

	return {
		id,
		version,
		canvasWidth,
		canvasHeight,
		maxYawDeg,
		maxPitchDeg,
		bodyMaxYawDeg,
		bodyMaxPitchDeg,
		...(isNonEmptyString(registrationRef) ? { registrationRef } : {}),
	};
}

function parseDeformer(
	raw: unknown,
	partRaw: UnknownRecord,
	partLabel: string,
	index: number,
	errors: string[],
): RigDeformer | null {
	const prefix = `${partLabel}.deformers[${index}]`;
	if (!isRecord(raw) || typeof raw.type !== 'string') {
		errors.push(`${prefix} must be an object with string type`);
		return null;
	}

	switch (raw.type) {
		case 'translate': {
			if (!isModelParamId(raw.param) || !isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) {
				errors.push(`${prefix} (translate) requires valid param and finite x/y`);
				return null;
			}
			return { type: 'translate', param: raw.param, x: raw.x, y: raw.y };
		}
		case 'rotate': {
			if (!isModelParamId(raw.param) || !isFiniteNumber(raw.degPerUnit)) {
				errors.push(`${prefix} (rotate) requires valid param and finite degPerUnit`);
				return null;
			}
			return { type: 'rotate', param: raw.param, degPerUnit: raw.degPerUnit };
		}
		case 'scale': {
			if (
				!isModelParamId(raw.param) ||
				!isFiniteNumber(raw.x) ||
				!isFiniteNumber(raw.y) ||
				(raw.base !== undefined && !isFiniteNumber(raw.base))
			) {
				errors.push(`${prefix} (scale) requires valid param, finite x/y, and optional finite base`);
				return null;
			}
			return {
				type: 'scale',
				param: raw.param,
				x: raw.x,
				y: raw.y,
				...(raw.base !== undefined ? { base: raw.base } : {}),
			};
		}
		case 'yawPitchParallax': {
			const source = raw.source;
			if (
				!isFiniteNumber(raw.depth) ||
				!isFiniteNumber(raw.cylinderSquash) ||
				(source !== undefined && source !== 'head' && source !== 'body')
			) {
				errors.push(`${prefix} (yawPitchParallax) requires finite depth/cylinderSquash and optional source head|body`);
				return null;
			}
			return {
				type: 'yawPitchParallax',
				depth: raw.depth,
				cylinderSquash: raw.cylinderSquash,
				...(source !== undefined ? { source } : {}),
			};
		}
		case 'squashToCurve': {
			if (
				!isModelParamId(raw.param) ||
				(raw.invert !== undefined && typeof raw.invert !== 'boolean') ||
				(raw.curveRef !== undefined && !isNonEmptyString(raw.curveRef)) ||
				(raw.minThickness !== undefined && (!isFiniteNumber(raw.minThickness) || raw.minThickness < 0))
			) {
				errors.push(`${prefix} (squashToCurve) has invalid param, invert, curveRef, or minThickness`);
				return null;
			}
			const curveField = isNonEmptyString(raw.curveRef) ? raw.curveRef : 'eyeCloseCurve';
			if (!parseCurve(partRaw[curveField])) {
				errors.push(`${partLabel} uses squashToCurve referencing "${curveField}", but ${partLabel}.${curveField} is missing or has < 2 valid points`);
				return null;
			}
			return {
				type: 'squashToCurve',
				param: raw.param,
				...(raw.invert !== undefined ? { invert: raw.invert } : {}),
				...(isNonEmptyString(raw.curveRef) ? { curveRef: raw.curveRef } : {}),
				...(isFiniteNumber(raw.minThickness) ? { minThickness: raw.minThickness } : {}),
			};
		}
		case 'bendCurve': {
			if (!isModelParamId(raw.param) || !isFiniteNumber(raw.amplitudePx)) {
				errors.push(`${prefix} (bendCurve) requires valid param and finite amplitudePx`);
				return null;
			}
			return { type: 'bendCurve', param: raw.param, amplitudePx: raw.amplitudePx };
		}
		case 'physicsBend': {
			if (
				!isNonEmptyString(raw.chainId) ||
				(raw.uvAxis !== 'u' && raw.uvAxis !== 'v') ||
				(raw.invertUv !== undefined && typeof raw.invertUv !== 'boolean') ||
				!isFiniteNumber(raw.maxShiftPx)
			) {
				errors.push(`${prefix} (physicsBend) requires non-empty chainId, uvAxis u|v, and finite maxShiftPx`);
				return null;
			}
			return {
				type: 'physicsBend',
				chainId: raw.chainId,
				uvAxis: raw.uvAxis,
				...(raw.invertUv !== undefined ? { invertUv: raw.invertUv } : {}),
				maxShiftPx: raw.maxShiftPx,
			};
		}
		default: {
			errors.push(`${prefix} uses unsupported deformer type "${raw.type}"`);
			return null;
		}
	}
}

function parsePart(raw: unknown, index: number, errors: string[]): RigPart | null {
	const fallbackLabel = `parts[${index}]`;
	if (!isRecord(raw)) {
		errors.push(`${fallbackLabel} must be an object`);
		return null;
	}

	const id = raw.id;
	const label = isNonEmptyString(id) ? `part "${id}"` : fallbackLabel;
	if (!isNonEmptyString(id)) {
		errors.push(`${fallbackLabel}.id must be a non-empty string`);
	} else if (VIRTUAL_ROOT_IDS.has(id)) {
		errors.push(`${label} cannot reuse reserved virtual root id`);
	}

	const {
		texture,
		zIndex,
		parentId,
		bounds,
		textureScale,
		pivot,
		meshGrid,
		depth,
		defaultVisible,
		isDiffPart,
		deformers,
		clipMaskBy,
		eyeCloseCurve,
		closeCurve,
		maxOpenHeightToWidthRatio,
		rigidFollowParent,
		anchorUv,
		opacityParam,
		stencilRef,
		overBangsAlpha,
		castBangShadow,
	} = raw;

	if (!isNonEmptyString(texture)) errors.push(`${label}.texture must be a non-empty string`);
	if (!isFiniteNumber(zIndex)) errors.push(`${label}.zIndex must be finite`);
	if (!isNonEmptyString(parentId)) errors.push(`${label}.parentId must be a non-empty string`);
	if (!isPositiveNumber(textureScale)) errors.push(`${label}.textureScale must be > 0`);
	if (!isFiniteNumber(depth)) errors.push(`${label}.depth must be finite`);
	if (typeof defaultVisible !== 'boolean') errors.push(`${label}.defaultVisible must be boolean`);

	let parsedBounds: RigBounds | null = null;
	if (
		isRecord(bounds) &&
		isFiniteNumber(bounds.x) &&
		isFiniteNumber(bounds.y) &&
		isPositiveNumber(bounds.width) &&
		isPositiveNumber(bounds.height)
	) {
		parsedBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
	} else {
		errors.push(`${label}.bounds requires finite x/y and width/height > 0`);
	}

	let parsedPivot: RigPivot | null = null;
	if (isRecord(pivot) && isFiniteNumber(pivot.x) && isFiniteNumber(pivot.y)) {
		parsedPivot = { x: pivot.x, y: pivot.y };
	} else {
		errors.push(`${label}.pivot requires finite x/y`);
	}

	let parsedGrid: RigMeshGrid | null = null;
	if (isRecord(meshGrid) && isPositiveInteger(meshGrid.cols) && isPositiveInteger(meshGrid.rows)) {
		parsedGrid = { cols: meshGrid.cols, rows: meshGrid.rows };
	} else {
		errors.push(`${label}.meshGrid requires positive integer cols/rows`);
	}

	const parsedDeformers: RigDeformer[] = [];
	if (!Array.isArray(deformers)) {
		errors.push(`${label}.deformers must be an array`);
	} else {
		for (let i = 0; i < deformers.length; i += 1) {
			const parsed = parseDeformer(deformers[i], raw, label, i, errors);
			if (parsed) parsedDeformers.push(parsed);
		}
	}

	if (isDiffPart !== undefined && typeof isDiffPart !== 'boolean') {
		errors.push(`${label}.isDiffPart must be boolean`);
	}
	if (clipMaskBy !== undefined && !isNonEmptyString(clipMaskBy)) {
		errors.push(`${label}.clipMaskBy must be a non-empty string`);
	}
	const parsedEyeCloseCurve = eyeCloseCurve === undefined ? undefined : parseCurve(eyeCloseCurve);
	if (eyeCloseCurve !== undefined && !parsedEyeCloseCurve) {
		errors.push(`${label}.eyeCloseCurve must contain >= 2 finite [x, y] points`);
	}
	const parsedCloseCurve = closeCurve === undefined ? undefined : parseCurve(closeCurve);
	if (closeCurve !== undefined && !parsedCloseCurve) {
		errors.push(`${label}.closeCurve must contain >= 2 finite [x, y] points`);
	}
	if (maxOpenHeightToWidthRatio !== undefined && !isPositiveNumber(maxOpenHeightToWidthRatio)) {
		errors.push(`${label}.maxOpenHeightToWidthRatio must be > 0`);
	}
	if (rigidFollowParent !== undefined && typeof rigidFollowParent !== 'boolean') {
		errors.push(`${label}.rigidFollowParent must be boolean`);
	}
	const parsedAnchorUv = anchorUv === undefined ? undefined : parsePoint2D(anchorUv);
	if (anchorUv !== undefined && !parsedAnchorUv) {
		errors.push(`${label}.anchorUv must be a finite [u, v] pair`);
	}
	if (opacityParam !== undefined && !isModelParamId(opacityParam)) {
		errors.push(`${label}.opacityParam must be a valid ModelParamId`);
	}
	if (stencilRef !== undefined && (!isPositiveInteger(stencilRef) || stencilRef > 255)) {
		errors.push(`${label}.stencilRef must be an integer in [1, 255]`);
	}
	if (overBangsAlpha !== undefined && (!isFiniteNumber(overBangsAlpha) || overBangsAlpha < 0 || overBangsAlpha > 1)) {
		errors.push(`${label}.overBangsAlpha must be in [0, 1]`);
	}
	if (castBangShadow !== undefined && typeof castBangShadow !== 'boolean') {
		errors.push(`${label}.castBangShadow must be boolean`);
	}

	if (
		!isNonEmptyString(id) ||
		!isNonEmptyString(texture) ||
		!isFiniteNumber(zIndex) ||
		!isNonEmptyString(parentId) ||
		!parsedBounds ||
		!isPositiveNumber(textureScale) ||
		!parsedPivot ||
		!parsedGrid ||
		!isFiniteNumber(depth) ||
		typeof defaultVisible !== 'boolean'
	) {
		return null;
	}

	return {
		id,
		texture,
		zIndex,
		parentId,
		bounds: parsedBounds,
		textureScale,
		pivot: parsedPivot,
		meshGrid: parsedGrid,
		depth,
		defaultVisible,
		deformers: parsedDeformers,
		...(typeof isDiffPart === 'boolean' ? { isDiffPart } : {}),
		...(isNonEmptyString(clipMaskBy) ? { clipMaskBy } : {}),
		...(parsedEyeCloseCurve ? { eyeCloseCurve: parsedEyeCloseCurve } : {}),
		...(parsedCloseCurve ? { closeCurve: parsedCloseCurve } : {}),
		...(isPositiveNumber(maxOpenHeightToWidthRatio) ? { maxOpenHeightToWidthRatio } : {}),
		...(typeof rigidFollowParent === 'boolean' ? { rigidFollowParent } : {}),
		...(parsedAnchorUv ? { anchorUv: parsedAnchorUv } : {}),
		...(isModelParamId(opacityParam) ? { opacityParam } : {}),
		...(isPositiveInteger(stencilRef) ? { stencilRef } : {}),
		...(isFiniteNumber(overBangsAlpha) ? { overBangsAlpha } : {}),
		...(typeof castBangShadow === 'boolean' ? { castBangShadow } : {}),
	};
}

function parseParamNumberMap(
	raw: unknown,
	label: string,
	errors: string[],
): Readonly<Partial<Record<ModelParamId, number>>> | null {
	if (!isRecord(raw)) {
		errors.push(`${label} must be an object`);
		return null;
	}
	const result: Partial<Record<ModelParamId, number>> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (!isModelParamId(key) || !isFiniteNumber(value)) {
			errors.push(`${label}.${key} must map a valid ModelParamId to a finite number`);
			continue;
		}
		result[key] = value;
	}
	return result;
}

function parsePhysicsChain(
	raw: unknown,
	index: number,
	partsById: ReadonlyMap<string, RigPart>,
	errors: string[],
): RigPhysicsChain | null {
	const fallback = `physicsChains[${index}]`;
	if (!isRecord(raw)) {
		errors.push(`${fallback} must be an object`);
		return null;
	}
	const { id, targetPartId, segments, mode, inputWeights, stiffness, damping, gravity, maxAngleDeg } = raw;
	const label = isNonEmptyString(id) ? `physicsChain "${id}"` : fallback;

	if (!isNonEmptyString(id)) errors.push(`${fallback}.id must be a non-empty string`);
	if (!isNonEmptyString(targetPartId) || !partsById.has(targetPartId)) {
		errors.push(`${label}.targetPartId references unknown part "${String(targetPartId)}"`);
	}
	if (segments !== undefined && (!isPositiveInteger(segments) || segments > 4)) {
		errors.push(`${label}.segments must be an integer in [1, 4]`);
	}
	if (mode !== undefined && mode !== 'pendulum' && mode !== 'eyeJelly') {
		errors.push(`${label}.mode must be "pendulum" or "eyeJelly"`);
	}
	const parsedWeights = parseParamNumberMap(inputWeights, `${label}.inputWeights`, errors);
	if (!isPositiveNumber(stiffness)) errors.push(`${label}.stiffness must be > 0`);
	if (!isFiniteNumber(damping) || damping < 0) errors.push(`${label}.damping must be >= 0`);
	if (!isFiniteNumber(gravity) || gravity < 0) errors.push(`${label}.gravity must be >= 0`);
	if (!isPositiveNumber(maxAngleDeg)) errors.push(`${label}.maxAngleDeg must be > 0`);

	if (
		!isNonEmptyString(id) ||
		!isNonEmptyString(targetPartId) ||
		!parsedWeights ||
		!isPositiveNumber(stiffness) ||
		!isFiniteNumber(damping) ||
		damping < 0 ||
		!isFiniteNumber(gravity) ||
		gravity < 0 ||
		!isPositiveNumber(maxAngleDeg)
	) {
		return null;
	}

	return {
		id,
		targetPartId,
		...(isPositiveInteger(segments) ? { segments } : {}),
		...(mode === 'pendulum' || mode === 'eyeJelly' ? { mode } : {}),
		inputWeights: parsedWeights,
		stiffness,
		damping,
		gravity,
		maxAngleDeg,
	};
}

function parseHitArea(
	raw: unknown,
	index: number,
	partsById: ReadonlyMap<string, RigPart>,
	errors: string[],
): RigHitArea | null {
	const fallback = `hitAreas[${index}]`;
	if (!isRecord(raw)) {
		errors.push(`${fallback} must be an object`);
		return null;
	}
	const { id, priority, partIds } = raw;
	const label = isNonEmptyString(id) ? `hitArea "${id}"` : fallback;

	if (!isNonEmptyString(id)) errors.push(`${fallback}.id must be a non-empty string`);
	if (!isFiniteNumber(priority)) errors.push(`${label}.priority must be finite`);
	const validPartIds: string[] = [];
	if (!Array.isArray(partIds) || partIds.length === 0) {
		errors.push(`${label}.partIds must be a non-empty array`);
	} else {
		for (const pid of partIds) {
			if (!isNonEmptyString(pid) || !partsById.has(pid)) {
				errors.push(`${label}.partIds references unknown part "${String(pid)}"`);
				continue;
			}
			validPartIds.push(pid);
		}
	}

	if (!isNonEmptyString(id) || !isFiniteNumber(priority) || validPartIds.length === 0) {
		return null;
	}
	return { id, priority, partIds: validPartIds };
}

function parseExpression(
	raw: unknown,
	index: number,
	chainIds: ReadonlySet<string>,
	errors: string[],
): RigExpression | null {
	const fallback = `expressions[${index}]`;
	if (!isRecord(raw)) {
		errors.push(`${fallback} must be an object`);
		return null;
	}
	const {
		id,
		label: exprLabel,
		transitionMs,
		blinkIntervalScale,
		paramDeltas,
		eyeOpenScale,
		paramOverrides,
		onEnterImpulse,
	} = raw;
	const loc = isNonEmptyString(id) ? `expression "${id}"` : fallback;

	if (!isExpressionId(id)) {
		errors.push(`${loc}.id must be one of ${EXPRESSION_IDS.join(', ')}`);
	}
	if (!isNonEmptyString(exprLabel)) errors.push(`${loc}.label must be a non-empty string`);
	if (
		!isFiniteNumber(transitionMs) ||
		transitionMs < EXPRESSION_MIN_TRANSITION_MS ||
		transitionMs > EXPRESSION_MAX_TRANSITION_MS
	) {
		errors.push(
			`${loc}.transitionMs must be within [${EXPRESSION_MIN_TRANSITION_MS}, ${EXPRESSION_MAX_TRANSITION_MS}]`,
		);
	}
	if (!isPositiveNumber(blinkIntervalScale)) {
		errors.push(`${loc}.blinkIntervalScale must be > 0`);
	}

	const parsedDeltas = parseParamNumberMap(paramDeltas, `${loc}.paramDeltas`, errors);
	const parsedOverrides = parseParamNumberMap(paramOverrides, `${loc}.paramOverrides`, errors);

	const parsedEyeOpen: Partial<Record<EyeOpenParamId, number>> = {};
	if (!isRecord(eyeOpenScale)) {
		errors.push(`${loc}.eyeOpenScale must be an object`);
	} else {
		for (const [key, value] of Object.entries(eyeOpenScale)) {
			if (!isEyeOpenParamId(key) || !isFiniteNumber(value) || value < 0 || value > 1) {
				errors.push(`${loc}.eyeOpenScale.${key} must map ParamEyeLOpen|ParamEyeROpen to [0, 1]`);
				continue;
			}
			parsedEyeOpen[key] = value;
		}
	}

	const parsedImpulses: RigExpressionImpulse[] = [];
	if (!Array.isArray(onEnterImpulse)) {
		errors.push(`${loc}.onEnterImpulse must be an array`);
	} else {
		for (let i = 0; i < onEnterImpulse.length; i += 1) {
			const item: unknown = onEnterImpulse[i];
			if (
				!isRecord(item) ||
				!isNonEmptyString(item.chainId) ||
				!isFiniteNumber(item.impulseDegPerSec)
			) {
				errors.push(`${loc}.onEnterImpulse[${i}] requires chainId and finite impulseDegPerSec`);
				continue;
			}
			if (!chainIds.has(item.chainId)) {
				errors.push(`${loc}.onEnterImpulse[${i}] references unknown physicsChain "${item.chainId}"`);
				continue;
			}
			parsedImpulses.push({
				chainId: item.chainId,
				impulseDegPerSec: item.impulseDegPerSec,
			});
		}
	}

	if (
		!isExpressionId(id) ||
		!isNonEmptyString(exprLabel) ||
		!isFiniteNumber(transitionMs) ||
		!isPositiveNumber(blinkIntervalScale) ||
		!parsedDeltas ||
		!parsedOverrides
	) {
		return null;
	}

	return {
		id,
		label: exprLabel,
		transitionMs,
		blinkIntervalScale,
		paramDeltas: parsedDeltas,
		eyeOpenScale: parsedEyeOpen,
		paramOverrides: parsedOverrides,
		onEnterImpulse: parsedImpulses,
	};
}

function validateParentCycles(partsById: ReadonlyMap<string, RigPart>, errors: string[]): void {
	const state = new Map<string, 'visiting' | 'visited'>();

	for (const id of partsById.keys()) {
		if (state.get(id) === 'visited') continue;
		const path: string[] = [];
		let cur: string | undefined = id;

		while (cur !== undefined && !VIRTUAL_ROOT_IDS.has(cur)) {
			const part = partsById.get(cur);
			if (!part) break;

			const curState = state.get(cur);
			if (curState === 'visiting') {
				const cycleStart = path.indexOf(cur);
				const cycle = [...path.slice(cycleStart), cur].join(' -> ');
				errors.push(`parentId cycle detected: ${cycle}`);
				break;
			}
			if (curState === 'visited') break;

			state.set(cur, 'visiting');
			path.push(cur);
			cur = part.parentId;
		}

		for (const visitedId of path) {
			state.set(visitedId, 'visited');
		}
	}
}

export function validateRigManifest(input: unknown): RigValidationResult {
	if (!isRecord(input)) {
		return { ok: false, errors: ['RigManifest root must be a JSON object'] };
	}

	const errors: string[] = [];
	const meta = parseMeta(input.meta, errors);

	let bustCamera: RigCameraPreset | null = null;
	let fullCamera: RigCameraPreset | null = null;
	if (!isRecord(input.cameras)) {
		errors.push('cameras must be an object');
	} else {
		bustCamera = parseCameraPreset(input.cameras.bust, 'bust', errors);
		fullCamera = parseCameraPreset(input.cameras.full, 'full', errors);
	}

	const parts: RigPart[] = [];
	const partsById = new Map<string, RigPart>();
	if (!Array.isArray(input.parts)) {
		errors.push('parts must be an array');
	} else {
		if (input.parts.length < RIG_MIN_PARTS || input.parts.length > RIG_MAX_PARTS) {
			errors.push(`parts length ${input.parts.length} outside [${RIG_MIN_PARTS}, ${RIG_MAX_PARTS}]`);
		}
		for (let i = 0; i < input.parts.length; i += 1) {
			const part = parsePart(input.parts[i], i, errors);
			if (!part) continue;
			if (partsById.has(part.id)) {
				errors.push(`duplicate part id "${part.id}"`);
				continue;
			}
			partsById.set(part.id, part);
			parts.push(part);
		}
	}

	for (const requiredId of REQUIRED_INDEPENDENT_PART_IDS) {
		if (!partsById.has(requiredId)) {
			errors.push(`required independent part missing: "${requiredId}"`);
		}
	}

	for (const part of parts) {
		if (!VIRTUAL_ROOT_IDS.has(part.parentId) && !partsById.has(part.parentId)) {
			errors.push(`part "${part.id}".parentId references unknown node "${part.parentId}"`);
		}
		if (part.clipMaskBy !== undefined) {
			const maskPart = partsById.get(part.clipMaskBy);
			if (!maskPart) {
				errors.push(`part "${part.id}".clipMaskBy references unknown part "${part.clipMaskBy}"`);
			} else if (maskPart.zIndex >= part.zIndex) {
				errors.push(
					`part "${part.id}".clipMaskBy "${part.clipMaskBy}" zIndex (${maskPart.zIndex}) must be < ${part.zIndex}`,
				);
			}
		}
	}
	validateParentCycles(partsById, errors);

	const physicsChains: RigPhysicsChain[] = [];
	const chainIds = new Set<string>();
	if (!Array.isArray(input.physicsChains)) {
		errors.push('physicsChains must be an array');
	} else {
		for (let i = 0; i < input.physicsChains.length; i += 1) {
			const chain = parsePhysicsChain(input.physicsChains[i], i, partsById, errors);
			if (!chain) continue;
			if (chainIds.has(chain.id)) {
				errors.push(`duplicate physicsChain id "${chain.id}"`);
				continue;
			}
			chainIds.add(chain.id);
			physicsChains.push(chain);
		}
	}

	for (const part of parts) {
		for (const deformer of part.deformers) {
			if (deformer.type === 'physicsBend' && !chainIds.has(deformer.chainId)) {
				errors.push(`part "${part.id}" physicsBend references unknown chain "${deformer.chainId}"`);
			}
		}
	}

	const hitAreas: RigHitArea[] = [];
	const hitAreaIds = new Set<string>();
	if (!Array.isArray(input.hitAreas)) {
		errors.push('hitAreas must be an array');
	} else {
		for (let i = 0; i < input.hitAreas.length; i += 1) {
			const hitArea = parseHitArea(input.hitAreas[i], i, partsById, errors);
			if (!hitArea) continue;
			if (hitAreaIds.has(hitArea.id)) {
				errors.push(`duplicate hitArea id "${hitArea.id}"`);
				continue;
			}
			hitAreaIds.add(hitArea.id);
			hitAreas.push(hitArea);
		}
	}

	const expressions: RigExpression[] = [];
	const seenExpressions = new Set<ExpressionId>();
	if (!Array.isArray(input.expressions)) {
		errors.push('expressions must be an array');
	} else {
		for (let i = 0; i < input.expressions.length; i += 1) {
			const expr = parseExpression(input.expressions[i], i, chainIds, errors);
			if (!expr) continue;
			if (seenExpressions.has(expr.id)) {
				errors.push(`duplicate expression id "${expr.id}"`);
				continue;
			}
			seenExpressions.add(expr.id);
			expressions.push(expr);
		}
	}
	for (const requiredExpr of EXPRESSION_IDS) {
		if (!seenExpressions.has(requiredExpr)) {
			errors.push(`required expression missing: "${requiredExpr}"`);
		}
	}

	if (errors.length > 0 || !meta || !bustCamera || !fullCamera) {
		return { ok: false, errors };
	}

	return {
		ok: true,
		manifest: {
			meta,
			cameras: { bust: bustCamera, full: fullCamera },
			parts,
			physicsChains,
			hitAreas,
			expressions,
		},
	};
}
