import type { CameraPreset, ExpressionId, InputMode } from '../engine/index.ts';

export type StageBackground = 'dark' | 'transparent' | 'green';

export const STAGE_BACKGROUNDS: readonly StageBackground[] = ['dark', 'transparent', 'green'];

export const STAGE_BACKGROUND_LABEL: Readonly<Record<StageBackground, string>> = {
	dark: '夜空',
	transparent: '透明',
	green: '绿幕',
};

export const EXPRESSION_ORDER: readonly ExpressionId[] = [
	'calm_truth',
	'curious',
	'focused',
	'startled',
	'sleepy',
];

export interface LiveModeConfig {
	readonly obsMode: boolean;
	readonly bg: StageBackground;
	readonly autoCamera: boolean;
	readonly inputMode: Exclude<InputMode, 'camera'> | null;
	readonly view: CameraPreset | null;
	readonly glasses: boolean | null;
	readonly expr: ExpressionId | null;
}

export interface BuildObsUrlOptions {
	readonly bg?: StageBackground;
	readonly camera?: boolean;
	readonly view?: CameraPreset;
	readonly glasses?: boolean;
	readonly expr?: ExpressionId;
}

export type ShortcutAction =
	| { readonly type: 'expression'; readonly expression: ExpressionId }
	| { readonly type: 'toggle-glasses' }
	| { readonly type: 'cycle-bg' }
	| { readonly type: 'toggle-view' }
	| { readonly type: 'toggle-obs' }
	| { readonly type: 'exit-obs' };

export interface ShortcutKeyInput {
	readonly key: string;
	readonly metaKey?: boolean;
	readonly ctrlKey?: boolean;
	readonly altKey?: boolean;
	readonly repeat?: boolean;
}

export interface ShortcutTargetLike {
	readonly tagName?: string;
	readonly type?: string;
	readonly isContentEditable?: boolean;
}

const NON_TEXT_INPUT_TYPES = new Set(['range', 'button', 'checkbox']);

function readNormalizedParams(search: string): ReadonlyMap<string, string> {
	const raw = new URLSearchParams(search);
	const map = new Map<string, string>();
	for (const [key, value] of raw.entries()) {
		map.set(key.toLowerCase(), value.trim());
	}
	return map;
}

function parseBoolParam(value: string | undefined): boolean | null {
	if (value === undefined) return null;
	const normalized = value.toLowerCase();
	if (normalized === '1' || normalized === 'true') return true;
	if (normalized === '0' || normalized === 'false') return false;
	return null;
}

function parseBackgroundParam(value: string | undefined): StageBackground | null {
	if (value === undefined) return null;
	const normalized = value.toLowerCase();
	if (normalized === 'dark' || normalized === 'transparent' || normalized === 'green') {
		return normalized;
	}
	return null;
}

function parseViewParam(value: string | undefined): CameraPreset | null {
	if (value === undefined) return null;
	const normalized = value.toLowerCase();
	if (normalized === 'bust' || normalized === 'full') return normalized;
	return null;
}

function parseExpressionParam(value: string | undefined): ExpressionId | null {
	if (value === undefined) return null;
	const normalized = value.toLowerCase();
	return EXPRESSION_ORDER.find((id) => id === normalized) ?? null;
}

/** 解析 URL 查询参数为初始直播模式、背景、面捕与舞台状态配置 */
export function parseLiveModeParams(search: string): LiveModeConfig {
	const params = readNormalizedParams(search);

	const obsFlag = parseBoolParam(params.get('obs'));
	const liveFlag = parseBoolParam(params.get('live'));
	const obsMode = obsFlag !== null ? obsFlag : liveFlag === true;

	const defaultBg: StageBackground = obsMode ? 'transparent' : 'dark';
	const bg = parseBackgroundParam(params.get('bg')) ?? defaultBg;

	const rawInput = params.get('input')?.toLowerCase();
	let inputMode: Exclude<InputMode, 'camera'> | null = null;
	let inputWantsCamera = false;
	if (rawInput === 'mouse') {
		inputMode = 'pointer';
	} else if (rawInput === 'demo') {
		inputMode = 'showcase';
	} else if (rawInput === 'camera') {
		inputWantsCamera = true;
	}

	const autoCamera = parseBoolParam(params.get('camera')) === true || inputWantsCamera;
	const view = parseViewParam(params.get('view'));
	const glasses = parseBoolParam(params.get('glasses'));
	const expr = parseExpressionParam(params.get('expr'));

	return {
		obsMode,
		bg,
		autoCamera,
		inputMode,
		view,
		glasses,
		expr,
	};
}

/** 构造可直接粘贴到 OBS 浏览器源或外部绿幕窗口的干净完整 URL（自动清理旧参数与 hash） */
export function buildObsUrl(baseHref: string, options: BuildObsUrlOptions = {}): string {
	const url = new URL(baseHref);
	url.search = '';
	url.hash = '';

	url.searchParams.set('obs', '1');
	const bg = options.bg ?? 'transparent';
	if (bg !== 'transparent') {
		url.searchParams.set('bg', bg);
	}
	if (options.camera !== false) {
		url.searchParams.set('camera', '1');
	}
	if (options.view) {
		url.searchParams.set('view', options.view);
	}
	if (typeof options.glasses === 'boolean') {
		url.searchParams.set('glasses', options.glasses ? '1' : '0');
	}
	if (options.expr && EXPRESSION_ORDER.includes(options.expr)) {
		url.searchParams.set('expr', options.expr);
	}

	return url.toString();
}

/** 背景三态循环：夜空 → 透明 → 绿幕 → 夜空 */
export function nextStageBackground(current: StageBackground): StageBackground {
	const index = STAGE_BACKGROUNDS.indexOf(current);
	return STAGE_BACKGROUNDS[(index + 1) % STAGE_BACKGROUNDS.length] ?? 'dark';
}

/** 判断焦点元素是否为文本输入控件（滑块 range、button、checkbox 仍允许全局快捷键） */
export function isTextInputTarget(target: ShortcutTargetLike | null | undefined): boolean {
	if (!target) return false;
	if (target.isContentEditable) return true;
	const tag = target.tagName?.toUpperCase();
	if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
	if (tag === 'INPUT') {
		const inputType = (target.type ?? 'text').toLowerCase();
		return !NON_TEXT_INPUT_TYPES.has(inputType);
	}
	return false;
}

/** 将全局按键映射为动作；带修饰键、长按连发或焦点在文本控件内时返回 null */
export function resolveShortcutAction(
	event: ShortcutKeyInput,
	target: ShortcutTargetLike | null | undefined,
	obsMode: boolean,
): ShortcutAction | null {
	if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return null;
	if (isTextInputTarget(target)) return null;

	if (event.key === 'Escape') {
		return obsMode ? { type: 'exit-obs' } : null;
	}

	if (event.key >= '1' && event.key <= '5') {
		const expression = EXPRESSION_ORDER[Number(event.key) - 1];
		return expression ? { type: 'expression', expression } : null;
	}

	switch (event.key.toLowerCase()) {
		case 'g':
			return { type: 'toggle-glasses' };
		case 'b':
			return { type: 'cycle-bg' };
		case 'v':
			return { type: 'toggle-view' };
		case 'l':
			return { type: 'toggle-obs' };
		default:
			return null;
	}
}
