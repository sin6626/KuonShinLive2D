import { describe, expect, it } from 'vitest';
import {
	buildObsUrl,
	EXPRESSION_ORDER,
	isTextInputTarget,
	nextStageBackground,
	parseLiveModeParams,
	resolveShortcutAction,
} from '../live-mode.ts';

describe('parseLiveModeParams', () => {
	it('无参数时返回默认控制台配置', () => {
		expect(parseLiveModeParams('')).toEqual({
			obsMode: false,
			bg: 'dark',
			autoCamera: false,
			inputMode: null,
			view: null,
			glasses: null,
			expr: null,
		});
	});

	it.each(['?obs=1', '?obs=true', '?live=1', '?live=true', 'OBS=TRUE'])(
		'%s 进入纯净直播模式且默认透明底',
		(search) => {
			const parsed = parseLiveModeParams(search);
			expect(parsed.obsMode).toBe(true);
			expect(parsed.bg).toBe('transparent');
		},
	);

	it('obs=0 或 live=0 不进入直播模式且默认夜空底', () => {
		expect(parseLiveModeParams('?obs=0')).toMatchObject({ obsMode: false, bg: 'dark' });
		expect(parseLiveModeParams('?live=false')).toMatchObject({ obsMode: false, bg: 'dark' });
		expect(parseLiveModeParams('?obs=0&live=1')).toMatchObject({ obsMode: false, bg: 'dark' });
	});

	it('bg 支持 transparent / green / dark，非法值按模式安全回落', () => {
		expect(parseLiveModeParams('?bg=transparent')).toMatchObject({ obsMode: false, bg: 'transparent' });
		expect(parseLiveModeParams('?bg=green')).toMatchObject({ obsMode: false, bg: 'green' });
		expect(parseLiveModeParams('?obs=1&bg=dark')).toMatchObject({ obsMode: true, bg: 'dark' });
		expect(parseLiveModeParams('?obs=1&bg=green')).toMatchObject({ obsMode: true, bg: 'green' });
		expect(parseLiveModeParams('?obs=1&bg=magenta')).toMatchObject({ obsMode: true, bg: 'transparent' });
		expect(parseLiveModeParams('?bg=magenta')).toMatchObject({ obsMode: false, bg: 'dark' });
	});

	it('解析 camera 与 input 参数并处理非法值', () => {
		expect(parseLiveModeParams('?camera=1')).toMatchObject({ autoCamera: true, inputMode: null });
		expect(parseLiveModeParams('?camera=true')).toMatchObject({ autoCamera: true, inputMode: null });
		expect(parseLiveModeParams('?input=camera')).toMatchObject({ autoCamera: true, inputMode: null });
		expect(parseLiveModeParams('?input=mouse')).toMatchObject({ autoCamera: false, inputMode: 'pointer' });
		expect(parseLiveModeParams('?input=demo')).toMatchObject({ autoCamera: false, inputMode: 'showcase' });
		expect(parseLiveModeParams('?input=demo&camera=1')).toMatchObject({ autoCamera: true, inputMode: 'showcase' });
		expect(parseLiveModeParams('?input=unknown&camera=nope')).toMatchObject({
			autoCamera: false,
			inputMode: null,
		});
	});

	it('解析 view / glasses / expr 可选初始化参数并静默忽略未知值', () => {
		expect(parseLiveModeParams('?view=full&glasses=1&expr=curious')).toMatchObject({
			view: 'full',
			glasses: true,
			expr: 'curious',
		});
		expect(parseLiveModeParams('?view=bust&glasses=false&expr=sleepy')).toMatchObject({
			view: 'bust',
			glasses: false,
			expr: 'sleepy',
		});
		expect(parseLiveModeParams('?view=closeup&glasses=yes&expr=angry')).toMatchObject({
			view: null,
			glasses: null,
			expr: null,
		});
	});
});

describe('buildObsUrl', () => {
	it('生成透明 OBS 链接并自动清理无关旧参数与 hash', () => {
		const url = buildObsUrl('https://kuonshinlive2d.pages.dev/?foo=1&debugIrisMask=1#old');
		expect(url).toBe('https://kuonshinlive2d.pages.dev/?obs=1&camera=1');
	});

	it('生成绿幕 OBS 链接并携带视角、戴镜与表情参数，且可无损回解析', () => {
		const url = buildObsUrl('http://127.0.0.1:4173/?bg=dark&foo=bar', {
			bg: 'green',
			camera: true,
			view: 'full',
			glasses: true,
			expr: 'curious',
		});
		expect(url).toBe('http://127.0.0.1:4173/?obs=1&bg=green&camera=1&view=full&glasses=1&expr=curious');
		expect(parseLiveModeParams(new URL(url).search)).toEqual({
			obsMode: true,
			bg: 'green',
			autoCamera: true,
			inputMode: null,
			view: 'full',
			glasses: true,
			expr: 'curious',
		});
	});

	it('支持关闭自动摄像头与指定夜空背景', () => {
		const url = buildObsUrl('https://example.com/stage/', {
			bg: 'dark',
			camera: false,
			glasses: false,
		});
		expect(url).toBe('https://example.com/stage/?obs=1&bg=dark&glasses=0');
	});
});

describe('nextStageBackground', () => {
	it('按 dark → transparent → green → dark 循环切换', () => {
		expect(nextStageBackground('dark')).toBe('transparent');
		expect(nextStageBackground('transparent')).toBe('green');
		expect(nextStageBackground('green')).toBe('dark');
	});
});

describe('快捷键分派与输入控件过滤', () => {
	it('1-5 按面板顺序切 5 组表情', () => {
		EXPRESSION_ORDER.forEach((expression, idx) => {
			expect(resolveShortcutAction({ key: String(idx + 1) }, null, false)).toEqual({
				type: 'expression',
				expression,
			});
		});
	});

	it('G / B / V / L 忽略大小写并分派对应动作', () => {
		expect(resolveShortcutAction({ key: 'g' }, null, false)).toEqual({ type: 'toggle-glasses' });
		expect(resolveShortcutAction({ key: 'G' }, null, false)).toEqual({ type: 'toggle-glasses' });
		expect(resolveShortcutAction({ key: 'b' }, null, false)).toEqual({ type: 'cycle-bg' });
		expect(resolveShortcutAction({ key: 'B' }, null, true)).toEqual({ type: 'cycle-bg' });
		expect(resolveShortcutAction({ key: 'v' }, null, false)).toEqual({ type: 'toggle-view' });
		expect(resolveShortcutAction({ key: 'V' }, null, true)).toEqual({ type: 'toggle-view' });
		expect(resolveShortcutAction({ key: 'l' }, null, false)).toEqual({ type: 'toggle-obs' });
		expect(resolveShortcutAction({ key: 'L' }, null, true)).toEqual({ type: 'toggle-obs' });
	});

	it('Escape 仅在纯净直播模式下生效', () => {
		expect(resolveShortcutAction({ key: 'Escape' }, null, true)).toEqual({ type: 'exit-obs' });
		expect(resolveShortcutAction({ key: 'Escape' }, null, false)).toBeNull();
	});

	it('按下 Cmd / Ctrl / Alt 或长按 repeat 时不触发快捷键', () => {
		expect(resolveShortcutAction({ key: 'l', metaKey: true }, null, false)).toBeNull();
		expect(resolveShortcutAction({ key: 'g', ctrlKey: true }, null, false)).toBeNull();
		expect(resolveShortcutAction({ key: 'b', altKey: true }, null, false)).toBeNull();
		expect(resolveShortcutAction({ key: '1', repeat: true }, null, false)).toBeNull();
	});

	it('焦点在文本输入控件时忽略快捷键，在滑块/按钮/复选框上允许触发', () => {
		expect(isTextInputTarget({ tagName: 'TEXTAREA' })).toBe(true);
		expect(isTextInputTarget({ tagName: 'SELECT' })).toBe(true);
		expect(isTextInputTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
		expect(isTextInputTarget({ tagName: 'INPUT', type: 'text' })).toBe(true);
		expect(isTextInputTarget({ tagName: 'INPUT', type: 'search' })).toBe(true);
		expect(isTextInputTarget({ tagName: 'INPUT' })).toBe(true);

		expect(resolveShortcutAction({ key: 'l' }, { tagName: 'INPUT', type: 'text' }, false)).toBeNull();
		expect(resolveShortcutAction({ key: '1' }, { tagName: 'TEXTAREA' }, false)).toBeNull();
		expect(resolveShortcutAction({ key: 'g' }, { tagName: 'DIV', isContentEditable: true }, false)).toBeNull();

		expect(isTextInputTarget({ tagName: 'INPUT', type: 'range' })).toBe(false);
		expect(isTextInputTarget({ tagName: 'INPUT', type: 'button' })).toBe(false);
		expect(isTextInputTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
		expect(isTextInputTarget({ tagName: 'BUTTON' })).toBe(false);

		expect(resolveShortcutAction({ key: 'g' }, { tagName: 'INPUT', type: 'range' }, false)).toEqual({
			type: 'toggle-glasses',
		});
		expect(resolveShortcutAction({ key: 'l' }, { tagName: 'BUTTON' }, false)).toEqual({
			type: 'toggle-obs',
		});
	});
});
