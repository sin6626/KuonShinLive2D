// 实时读数热路径：每秒最多 30 次读引擎快照并直写 DOM，不进 React，也不 import react（PRD §5、DESIGN.md §5.2 / §5.7）
import { LIVE_PARAM_ORDER, type EngineStats, type ParamMetadata } from '../engine/index.ts';

export interface ReadoutSource {
	readParams(out: Float32Array): void;
	readonly stats: EngineStats;
}

/** 每条滑块行实现它：拿到本次快照后自己决定写不写 DOM */
export interface LiveRow {
	sync(params: Float32Array): void;
}

export type BadgeSlot = 'zoom' | 'fps';

/** 读数格式：角度类 1 位小数，其余 2 位；min < 0 的参数带正负号 */
export interface ReadoutSpec {
	readonly min: number;
	readonly max: number;
	readonly decimals: 1 | 2;
	readonly signed: boolean;
}

export function readoutSpec({ min, max, unit }: Pick<ParamMetadata, 'min' | 'max' | 'unit'>): ReadoutSpec {
	return { min, max, decimals: unit === 'deg' ? 1 : 2, signed: min < 0 };
}

/** 滑块镜像只碰这几个属性，测试用假元素就能跑 */
export interface RangeTarget {
	value: string;
	readonly style: { setProperty(name: string, value: string): void };
}

export interface TextTarget {
	textContent: string | null;
}

/**
 * 一条滑块的 DOM 镜像。按显示精度取整后比较，显示值没变就不碰 DOM、不分配字符串；
 * 用户拖动期间不回写（由行组件设 dragging）。
 */
export class SliderMirror implements LiveRow {
	dragging = false;
	private shown = Number.NaN;
	private readonly scale: number;

	constructor(
		private readonly input: RangeTarget,
		private readonly readout: TextTarget,
		private readonly spec: ReadoutSpec,
		/** 在 LIVE_PARAM_ORDER 里的下标；物理强度不在快照里，传 -1，只走 show */
		private readonly index: number,
	) {
		this.scale = 10 ** spec.decimals;
	}

	sync(params: Float32Array): void {
		if (this.dragging || this.index < 0) return;
		this.show(params[this.index]!);
	}

	show(value: number): void {
		const steps = Math.round(value * this.scale);
		if (steps === this.shown) return;
		this.shown = steps;
		const { min, max, decimals, signed } = this.spec;
		const shownValue = steps / this.scale;
		const digits = (Math.abs(steps) / this.scale).toFixed(decimals);
		// steps 为 0（含 -0）时记 +，避免出现 -0.0
		this.readout.textContent = signed ? (steps < 0 ? '-' : '+') + digits : digits;
		this.input.value = String(shownValue);
		this.input.style.setProperty('--fill', `${(((shownValue - min) / (max - min)) * 100).toFixed(2)}%`);
	}
}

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

function syncRows(list: readonly LiveRow[]): void {
	if (!source || list.length === 0) return;
	source.readParams(params);
	for (const row of list) row.sync(params);
}

/** 舞台角标的倍率与帧率格子；作为 React ref 回调使用，卸载时传 null */
export function setBadgeTarget(slot: BadgeSlot, el: HTMLElement | null): void {
	badge[slot] = { el, text: '' };
	writeBadgeNow(slot);
}

/** 注册滑块行并立刻同步一次（不等下一拍），返回注销函数 */
export function registerLiveRows(next: readonly LiveRow[]): () => void {
	rows.push(...next);
	syncRows(next);
	return () => {
		for (const row of next) {
			const i = rows.indexOf(row);
			if (i >= 0) rows.splice(i, 1);
		}
	};
}

/** 启动读数循环并立刻写一次，返回停止函数 */
export function startLiveReadouts(from: ReadoutSource): () => void {
	source = from;
	let raf = 0;
	let lastTick = -Infinity;
	let lastFps = -Infinity;

	const tick = (now: number) => {
		raf = requestAnimationFrame(tick);
		if (now - lastTick < MIN_TICK_MS) return;
		lastTick = now;

		syncRows(rows);
		const stats = from.stats;
		writeBadge('zoom', formatZoom(stats.cameraZoom));
		if (now - lastFps >= FPS_EVERY_MS) {
			lastFps = now;
			writeBadge('fps', formatFps(stats.fps));
		}
	};

	syncRows(rows);
	writeBadgeNow('zoom');
	writeBadgeNow('fps');
	raf = requestAnimationFrame(tick);
	return () => {
		cancelAnimationFrame(raf);
		if (source === from) source = null;
	};
}
