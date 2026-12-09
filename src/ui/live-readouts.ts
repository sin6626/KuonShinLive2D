// 实时读数热路径：每秒最多 30 次读引擎快照并直写 DOM，不进 React，也不 import react（PRD §5、DESIGN.md §5.2 / §5.7）
import { LIVE_PARAM_ORDER, type EngineStats } from '../engine/index.ts';

export interface ReadoutSource {
	readParams(out: Float32Array): void;
	readonly stats: EngineStats;
}

/** T06 的每条滑块行实现它：拿到本次快照后自己决定写不写 DOM */
export interface LiveRow {
	sync(params: Float32Array): void;
}

export type BadgeSlot = 'zoom' | 'fps';

// 阈值比 1000/30 略小：60Hz 屏两帧一次正好 30Hz，100Hz、120Hz 屏也不会超过 30Hz
const MIN_TICK_MS = 1000 / 30 - 2;
const FPS_EVERY_MS = 500;

const params = new Float32Array(LIVE_PARAM_ORDER.length);
const rows: LiveRow[] = [];
const badge: Record<BadgeSlot, { el: HTMLElement | null; text: string }> = {
	zoom: { el: null, text: '' },
	fps: { el: null, text: '' },
};
let source: ReadoutSource | null = null;

const formatZoom = (zoom: number): string => `${zoom.toFixed(2)}×`;
const formatFps = (fps: number): string => String(Math.round(fps));

function writeBadge(slot: BadgeSlot, text: string): void {
	const target = badge[slot];
	if (!target.el || target.text === text) return;
	target.el.textContent = text;
	target.text = text;
}

function writeBadgeNow(slot: BadgeSlot): void {
	if (!source) return;
	const stats = source.stats;
	writeBadge(slot, slot === 'zoom' ? formatZoom(stats.cameraZoom) : formatFps(stats.fps));
}

/** 舞台角标的倍率与帧率格子；作为 React ref 回调使用，卸载时传 null */
export function setBadgeTarget(slot: BadgeSlot, el: HTMLElement | null): void {
	badge[slot] = { el, text: '' };
	writeBadgeNow(slot);
}

/** T06 接入点：注册滑块行，返回注销函数 */
export function registerLiveRows(next: readonly LiveRow[]): () => void {
	rows.push(...next);
	return () => {
		for (const row of next) {
			const i = rows.indexOf(row);
			if (i >= 0) rows.splice(i, 1);
		}
	};
}

/** 启动读数循环，返回停止函数 */
export function startLiveReadouts(from: ReadoutSource): () => void {
	source = from;
	let raf = 0;
	let lastTick = -Infinity;
	let lastFps = -Infinity;

	const tick = (now: number) => {
		raf = requestAnimationFrame(tick);
		if (now - lastTick < MIN_TICK_MS) return;
		lastTick = now;

		if (rows.length > 0) {
			from.readParams(params);
			for (const row of rows) row.sync(params);
		}
		const stats = from.stats;
		writeBadge('zoom', formatZoom(stats.cameraZoom));
		if (now - lastFps >= FPS_EVERY_MS) {
			lastFps = now;
			writeBadge('fps', formatFps(stats.fps));
		}
	};

	writeBadgeNow('zoom');
	writeBadgeNow('fps');
	raf = requestAnimationFrame(tick);
	return () => {
		cancelAnimationFrame(raf);
		if (source === from) source = null;
	};
}
