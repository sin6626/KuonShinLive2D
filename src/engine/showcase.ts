import type { SeededRng } from './seeded-rng.ts';
import type { ExpressionId, InputMode, ModelParamId } from './types.ts';

export const SHOWCASE_CYCLE_SEC = 24;

export interface ShowcaseSnapshot {
	readonly previousMode: Exclude<InputMode, 'showcase' | 'camera'>;
	readonly expression: ExpressionId;
	readonly glassesVisible: boolean;
}

export interface ShowcaseFrame {
	readonly expression: ExpressionId;
	readonly glassesVisible: boolean;
	readonly params: Readonly<Partial<Record<ModelParamId, number>>>;
}

interface ExpressionSegment {
	readonly startSec: number;
	readonly endSec: number;
	readonly expression: ExpressionId;
}

const EXPRESSION_TIMELINE: readonly ExpressionSegment[] = [
	{ startSec: 0, endSec: 4.5, expression: 'calm_truth' },
	{ startSec: 4.5, endSec: 9.5, expression: 'curious' },
	{ startSec: 9.5, endSec: 14.0, expression: 'focused' },
	{ startSec: 14.0, endSec: 18.5, expression: 'startled' },
	{ startSec: 18.5, endSec: SHOWCASE_CYCLE_SEC, expression: 'sleepy' },
];

export class ShowcaseChoreographer {
	private elapsedSec = 0;
	private phaseOffsetA = 0;
	private phaseOffsetB = 0;
	private readonly rng: SeededRng;

	constructor(rng: SeededRng) {
		this.rng = rng;
		this.reset();
	}

	reset(): void {
		this.elapsedSec = 0;
		this.phaseOffsetA = this.rng.range(0, 0.35);
		this.phaseOffsetB = this.rng.range(0, 0.35);
	}

	step(dtSec: number): ShowcaseFrame {
		if (Number.isFinite(dtSec) && dtSec > 0) {
			this.elapsedSec += dtSec;
		}
		const t = this.elapsedSec % SHOWCASE_CYCLE_SEC;

		let expression: ExpressionId = 'calm_truth';
		for (const seg of EXPRESSION_TIMELINE) {
			if (t >= seg.startSec && t < seg.endSec) {
				expression = seg.expression;
				break;
			}
		}

		const glassesVisible = t >= 8.0 && t < 16.5;
		const w = (2 * Math.PI) / SHOWCASE_CYCLE_SEC;
		const headYaw =
			22 * Math.sin(w * t * 2 + this.phaseOffsetA) +
			5 * Math.sin(w * t * 5);
		const headPitch =
			11 * Math.sin(w * t * 3 + this.phaseOffsetB) +
			3 * Math.cos(w * t * 2);
		const headRoll = 8 * Math.sin(w * t * 2 + 0.8);
		const bodyYaw = 6.5 * Math.sin(w * t * 2 - 0.35 + this.phaseOffsetA);
		const bodyPitch = 3.2 * Math.sin(w * t * 3 - 0.4);
		const bodyRoll = 3.8 * Math.sin(w * t * 2 + 0.5);
		const eyeX = 0.72 * Math.sin(w * t * 3 + 0.4);
		const eyeY = 0.42 * Math.sin(w * t * 4 - 0.2);

		return {
			expression,
			glassesVisible,
			params: {
				ParamAngleX: headYaw,
				ParamAngleY: headPitch,
				ParamAngleZ: headRoll,
				ParamBodyAngleX: bodyYaw,
				ParamBodyAngleY: bodyPitch,
				ParamBodyAngleZ: bodyRoll,
				ParamEyeBallX: eyeX,
				ParamEyeBallY: eyeY,
			},
		};
	}
}
