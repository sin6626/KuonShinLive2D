import type { EvaluatedPartMesh, EvaluatedRigFrame } from './deformer.ts';
import type { RigHitArea } from './types.ts';

export const CLICK_MAX_DISTANCE_PX = 5;
export const CLICK_MAX_DURATION_MS = 300;

export type PointerEndOutcome = 'click' | 'drag' | 'none';

export interface PointerMoveOutcome {
	readonly dragging: boolean;
	readonly deltaX: number;
	readonly deltaY: number;
}

function pointInTriangle(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number,
	cx: number,
	cy: number,
): boolean {
	const v0x = cx - ax;
	const v0y = cy - ay;
	const v1x = bx - ax;
	const v1y = by - ay;
	const v2x = px - ax;
	const v2y = py - ay;

	const dot00 = v0x * v0x + v0y * v0y;
	const dot01 = v0x * v1x + v0y * v1y;
	const dot02 = v0x * v2x + v0y * v2y;
	const dot11 = v1x * v1x + v1y * v1y;
	const dot12 = v1x * v2x + v1y * v2y;

	const denom = dot00 * dot11 - dot01 * dot01;
	if (Math.abs(denom) <= 1e-8) return false;
	const inv = 1 / denom;
	const u = (dot11 * dot02 - dot01 * dot12) * inv;
	const v = (dot00 * dot12 - dot01 * dot02) * inv;
	return u >= -1e-5 && v >= -1e-5 && u + v <= 1 + 1e-5;
}

function pointHitsPartMesh(partMesh: EvaluatedPartMesh, lx: number, ly: number): boolean {
	if (!partMesh.visible) return false;
	const { positions, indices } = partMesh;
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
	if (lx < minX || lx > maxX || ly < minY || ly > maxY) return false;

	for (let i = 0; i < indices.length; i += 3) {
		const ia = (indices[i] ?? 0) * 2;
		const ib = (indices[i + 1] ?? 0) * 2;
		const ic = (indices[i + 2] ?? 0) * 2;
		if (
			pointInTriangle(
				lx,
				ly,
				positions[ia] ?? 0,
				positions[ia + 1] ?? 0,
				positions[ib] ?? 0,
				positions[ib + 1] ?? 0,
				positions[ic] ?? 0,
				positions[ic + 1] ?? 0,
			)
		) {
			return true;
		}
	}
	return false;
}

export function hitTestAreas(
	frame: EvaluatedRigFrame,
	hitAreas: readonly RigHitArea[],
	logicalX: number,
	logicalY: number,
): string | null {
	const sorted = [...hitAreas].sort((a, b) => b.priority - a.priority);
	for (const area of sorted) {
		for (const partId of area.partIds) {
			const mesh = frame.byId.get(partId);
			if (mesh && pointHitsPartMesh(mesh, logicalX, logicalY)) {
				return area.id;
			}
		}
	}
	return null;
}

export function getHitAreaCenter(
	frame: EvaluatedRigFrame,
	hitAreas: readonly RigHitArea[],
	areaId: string,
): [number, number] | null {
	const area = hitAreas.find((a) => a.id === areaId);
	if (!area) return null;
	const primaryPartId = area.partIds[0];
	if (!primaryPartId) return null;
	const mesh = frame.byId.get(primaryPartId);
	if (!mesh || mesh.positions.length === 0) return null;

	let sumX = 0;
	let sumY = 0;
	const count = mesh.positions.length / 2;
	for (let i = 0; i < mesh.positions.length; i += 2) {
		sumX += mesh.positions[i] ?? 0;
		sumY += mesh.positions[i + 1] ?? 0;
	}
	return [sumX / count, sumY / count];
}

export class PointerGestureTracker {
	private activePointerId: number | null = null;
	private startX = 0;
	private startY = 0;
	private lastX = 0;
	private lastY = 0;
	private startMs = 0;
	private dragging = false;

	begin(pointerId: number, clientX: number, clientY: number, timeMs: number): void {
		this.activePointerId = pointerId;
		this.startX = clientX;
		this.startY = clientY;
		this.lastX = clientX;
		this.lastY = clientY;
		this.startMs = timeMs;
		this.dragging = false;
	}

	move(pointerId: number, clientX: number, clientY: number): PointerMoveOutcome {
		if (this.activePointerId !== pointerId) {
			return { dragging: false, deltaX: 0, deltaY: 0 };
		}
		const dist = Math.hypot(clientX - this.startX, clientY - this.startY);
		if (!this.dragging && dist > CLICK_MAX_DISTANCE_PX) {
			this.dragging = true;
		}
		const deltaX = clientX - this.lastX;
		const deltaY = clientY - this.lastY;
		this.lastX = clientX;
		this.lastY = clientY;
		return { dragging: this.dragging, deltaX, deltaY };
	}

	end(pointerId: number, clientX: number, clientY: number, timeMs: number): PointerEndOutcome {
		if (this.activePointerId !== pointerId) return 'none';
		const dist = Math.hypot(clientX - this.startX, clientY - this.startY);
		const elapsed = timeMs - this.startMs;
		const wasDragging = this.dragging || dist > CLICK_MAX_DISTANCE_PX;
		this.activePointerId = null;
		this.dragging = false;
		if (wasDragging) return 'drag';
		if (elapsed <= CLICK_MAX_DURATION_MS) return 'click';
		return 'none';
	}

	cancel(pointerId?: number): void {
		if (pointerId !== undefined && this.activePointerId !== pointerId) return;
		this.activePointerId = null;
		this.dragging = false;
	}
}
