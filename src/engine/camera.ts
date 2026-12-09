import type { CameraPreset, RigCameraPreset, ViewportInset } from './types.ts';

export const CAMERA_MIN_ZOOM = 0.5;
export const CAMERA_MAX_ZOOM = 2.5;
export const CAMERA_PRESET_TRANSITION_MS = 400;
export const CAMERA_RESET_TRANSITION_MS = 360;
export const CAMERA_INSET_TRANSITION_MS = 400;
export const CAMERA_NARROW_BREAKPOINT_PX = 768;
export const CAMERA_TOP_BADGE_SAFE_PX = 44;
const CAMERA_MAX_PAN_X_RATIO = 0.3;
const CAMERA_MAX_PAN_Y_RATIO = 0.45;
const CAMERA_MIN_PAN_X_LOGICAL = 100;
const CAMERA_MIN_PAN_Y_LOGICAL = 160;

export interface NormalizedInset {
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
}

export interface CameraTransform2D {
	readonly scaleX: number;
	readonly offsetX: number;
	readonly scaleY: number;
	readonly offsetY: number;
	readonly pxPerLogical: number;
	readonly screenCenterX: number;
	readonly screenCenterY: number;
	readonly centerX: number;
	readonly centerY: number;
	readonly panX: number;
	readonly panY: number;
	readonly zoom: number;
}

interface ScalarTween {
	readonly from: number;
	readonly to: number;
	readonly startMs: number;
	readonly durationMs: number;
}

function clamp(value: number, min: number, max: number): number {
	return value < min ? min : value > max ? max : value;
}

function easeOutCubic(t: number): number {
	const inv = 1 - clamp(t, 0, 1);
	return 1 - inv * inv * inv;
}

function sampleTween(tween: ScalarTween | null, fallback: number, nowMs: number): {
	value: number;
	active: boolean;
} {
	if (!tween) return { value: fallback, active: false };
	const elapsed = nowMs - tween.startMs;
	if (elapsed >= tween.durationMs || tween.durationMs <= 0) {
		return { value: tween.to, active: false };
	}
	const progress = easeOutCubic(Math.max(0, elapsed) / tween.durationMs);
	return { value: tween.from + (tween.to - tween.from) * progress, active: true };
}

function normalizeInset(inset: ViewportInset): NormalizedInset {
	return {
		top: Math.max(0, Number.isFinite(inset.top) ? (inset.top ?? 0) : 0),
		right: Math.max(0, Number.isFinite(inset.right) ? (inset.right ?? 0) : 0),
		bottom: Math.max(0, Number.isFinite(inset.bottom) ? (inset.bottom ?? 0) : 0),
		left: Math.max(0, Number.isFinite(inset.left) ? (inset.left ?? 0) : 0),
	};
}

export class CameraController {
	private readonly presets: Readonly<Record<CameraPreset, RigCameraPreset>>;
	private preset: CameraPreset = 'bust';

	private centerX: number;
	private centerY: number;
	private visibleHeight: number;
	private zoom = 1;
	private panX = 0;
	private panY = 0;
	private inset: NormalizedInset = { top: 0, right: 0, bottom: 0, left: 0 };

	private hasRenderedFirstFrame = false;

	private centerXTween: ScalarTween | null = null;
	private centerYTween: ScalarTween | null = null;
	private heightTween: ScalarTween | null = null;
	private zoomTween: ScalarTween | null = null;
	private panXTween: ScalarTween | null = null;
	private panYTween: ScalarTween | null = null;
	private insetTopTween: ScalarTween | null = null;
	private insetRightTween: ScalarTween | null = null;
	private insetBottomTween: ScalarTween | null = null;
	private insetLeftTween: ScalarTween | null = null;

	constructor(presets: Readonly<Record<CameraPreset, RigCameraPreset>>) {
		this.presets = presets;
		const bust = presets.bust;
		this.centerX = bust.centerX;
		this.centerY = bust.centerY;
		this.visibleHeight = bust.visibleHeight;
	}

	getPreset(): CameraPreset {
		return this.preset;
	}

	getZoom(): number {
		return this.zoom;
	}

	getPan(): { readonly x: number; readonly y: number } {
		return { x: this.panX, y: this.panY };
	}

	getInset(): NormalizedInset {
		return this.inset;
	}

	markFirstFrameRendered(): void {
		this.hasRenderedFirstFrame = true;
	}

	setPreset(preset: CameraPreset, nowMs: number): void {
		this.step(nowMs);
		this.preset = preset;
		const target = this.presets[preset];
		const dur = CAMERA_PRESET_TRANSITION_MS;
		this.centerXTween = { from: this.centerX, to: target.centerX, startMs: nowMs, durationMs: dur };
		this.centerYTween = { from: this.centerY, to: target.centerY, startMs: nowMs, durationMs: dur };
		this.heightTween = { from: this.visibleHeight, to: target.visibleHeight, startMs: nowMs, durationMs: dur };
		this.zoomTween = { from: this.zoom, to: 1, startMs: nowMs, durationMs: dur };
		this.panXTween = { from: this.panX, to: 0, startMs: nowMs, durationMs: dur };
		this.panYTween = { from: this.panY, to: 0, startMs: nowMs, durationMs: dur };
	}

	resetCamera(nowMs: number): void {
		this.step(nowMs);
		const dur = CAMERA_RESET_TRANSITION_MS;
		this.zoomTween = { from: this.zoom, to: 1, startMs: nowMs, durationMs: dur };
		this.panXTween = { from: this.panX, to: 0, startMs: nowMs, durationMs: dur };
		this.panYTween = { from: this.panY, to: 0, startMs: nowMs, durationMs: dur };
	}

	setViewportInset(next: ViewportInset, nowMs: number): void {
		const target = normalizeInset(next);
		if (!this.hasRenderedFirstFrame) {
			this.inset = target;
			this.insetTopTween = null;
			this.insetRightTween = null;
			this.insetBottomTween = null;
			this.insetLeftTween = null;
			return;
		}
		this.step(nowMs);
		const dur = CAMERA_INSET_TRANSITION_MS;
		this.insetTopTween = { from: this.inset.top, to: target.top, startMs: nowMs, durationMs: dur };
		this.insetRightTween = { from: this.inset.right, to: target.right, startMs: nowMs, durationMs: dur };
		this.insetBottomTween = { from: this.inset.bottom, to: target.bottom, startMs: nowMs, durationMs: dur };
		this.insetLeftTween = { from: this.inset.left, to: target.left, startMs: nowMs, durationMs: dur };
	}

	zoomByFactor(factor: number, nowMs: number): void {
		if (!Number.isFinite(factor) || factor <= 0) return;
		this.step(nowMs);
		this.zoomTween = null;
		this.zoom = clamp(this.zoom * factor, CAMERA_MIN_ZOOM, CAMERA_MAX_ZOOM);
	}

	setZoom(zoom: number, nowMs: number): void {
		if (!Number.isFinite(zoom)) return;
		this.step(nowMs);
		this.zoomTween = null;
		this.zoom = clamp(zoom, CAMERA_MIN_ZOOM, CAMERA_MAX_ZOOM);
	}

	private resolveEffectiveTop(viewportW: number): number {
		const needsTopSafe = viewportW < CAMERA_NARROW_BREAKPOINT_PX || this.inset.bottom > 0;
		return needsTopSafe ? Math.max(this.inset.top, CAMERA_TOP_BADGE_SAFE_PX) : this.inset.top;
	}

	panByScreenDelta(
		deltaCssX: number,
		deltaCssY: number,
		viewportW: number,
		viewportH: number,
		nowMs: number,
	): void {
		this.step(nowMs);
		const xform = this.computeTransform(viewportW, viewportH);
		if (xform.pxPerLogical <= 1e-6) return;
		this.panXTween = null;
		this.panYTween = null;
		const nextPanX = this.panX + deltaCssX / xform.pxPerLogical;
		const nextPanY = this.panY + deltaCssY / xform.pxPerLogical;
		const effectiveTop = this.resolveEffectiveTop(Math.max(1, viewportW));
		const visW = Math.max(1, viewportW - this.inset.left - this.inset.right);
		const visH = Math.max(1, viewportH - effectiveTop - this.inset.bottom);
		const logicalVisW = visW / xform.pxPerLogical;
		const logicalVisH = visH / xform.pxPerLogical;
		const maxPanX = Math.max(CAMERA_MIN_PAN_X_LOGICAL, logicalVisW * CAMERA_MAX_PAN_X_RATIO);
		const maxPanY = Math.max(CAMERA_MIN_PAN_Y_LOGICAL, logicalVisH * CAMERA_MAX_PAN_Y_RATIO);
		this.panX = clamp(nextPanX, -maxPanX, maxPanX);
		this.panY = clamp(nextPanY, -maxPanY, maxPanY);
	}

	step(nowMs: number): void {
		const cx = sampleTween(this.centerXTween, this.centerX, nowMs);
		this.centerX = cx.value;
		if (!cx.active) this.centerXTween = null;

		const cy = sampleTween(this.centerYTween, this.centerY, nowMs);
		this.centerY = cy.value;
		if (!cy.active) this.centerYTween = null;

		const vh = sampleTween(this.heightTween, this.visibleHeight, nowMs);
		this.visibleHeight = vh.value;
		if (!vh.active) this.heightTween = null;

		const zm = sampleTween(this.zoomTween, this.zoom, nowMs);
		this.zoom = clamp(zm.value, CAMERA_MIN_ZOOM, CAMERA_MAX_ZOOM);
		if (!zm.active) this.zoomTween = null;

		const px = sampleTween(this.panXTween, this.panX, nowMs);
		this.panX = px.value;
		if (!px.active) this.panXTween = null;

		const py = sampleTween(this.panYTween, this.panY, nowMs);
		this.panY = py.value;
		if (!py.active) this.panYTween = null;

		const it = sampleTween(this.insetTopTween, this.inset.top, nowMs);
		const ir = sampleTween(this.insetRightTween, this.inset.right, nowMs);
		const ib = sampleTween(this.insetBottomTween, this.inset.bottom, nowMs);
		const il = sampleTween(this.insetLeftTween, this.inset.left, nowMs);
		this.inset = { top: it.value, right: ir.value, bottom: ib.value, left: il.value };
		if (!it.active) this.insetTopTween = null;
		if (!ir.active) this.insetRightTween = null;
		if (!ib.active) this.insetBottomTween = null;
		if (!il.active) this.insetLeftTween = null;
	}

	computeTransform(viewportW: number, viewportH: number): CameraTransform2D {
		const safeW = Math.max(1, viewportW);
		const safeH = Math.max(1, viewportH);
		const effectiveTop = this.resolveEffectiveTop(safeW);
		const visW = Math.max(1, safeW - this.inset.left - this.inset.right);
		const visH = Math.max(1, safeH - effectiveTop - this.inset.bottom);
		const screenCenterX = this.inset.left + visW * 0.5;
		const screenCenterY = effectiveTop + visH * 0.5;
		const pxPerLogical = (visH / Math.max(1, this.visibleHeight)) * this.zoom;

		const scaleX = (2 * pxPerLogical) / safeW;
		const offsetX =
			(2 * (screenCenterX + (this.panX - this.centerX) * pxPerLogical)) / safeW - 1;
		const scaleY = -(2 * pxPerLogical) / safeH;
		const offsetY =
			1 - (2 * (screenCenterY + (this.panY - this.centerY) * pxPerLogical)) / safeH;

		return {
			scaleX,
			offsetX,
			scaleY,
			offsetY,
			pxPerLogical,
			screenCenterX,
			screenCenterY,
			centerX: this.centerX,
			centerY: this.centerY,
			panX: this.panX,
			panY: this.panY,
			zoom: this.zoom,
		};
	}

	screenToLogical(
		cssX: number,
		cssY: number,
		viewportW: number,
		viewportH: number,
	): [number, number] {
		const xform = this.computeTransform(viewportW, viewportH);
		const lx = xform.centerX - xform.panX + (cssX - xform.screenCenterX) / xform.pxPerLogical;
		const ly = xform.centerY - xform.panY + (cssY - xform.screenCenterY) / xform.pxPerLogical;
		return [lx, ly];
	}

	logicalToScreen(
		logicalX: number,
		logicalY: number,
		viewportW: number,
		viewportH: number,
	): [number, number] {
		const xform = this.computeTransform(viewportW, viewportH);
		const sx = xform.screenCenterX + (logicalX - xform.centerX + xform.panX) * xform.pxPerLogical;
		const sy = xform.screenCenterY + (logicalY - xform.centerY + xform.panY) * xform.pxPerLogical;
		return [sx, sy];
	}
}
