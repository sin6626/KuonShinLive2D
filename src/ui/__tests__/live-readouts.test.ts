import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LIVE_PARAM_ORDER, PARAM_METADATA, type ControllableParamId } from '../../engine/index.ts';
import { readoutSpec, SliderMirror, type ReadoutSpec } from '../live-readouts.ts';

const PHYSICS: ReadoutSpec = readoutSpec({ min: 0, max: 2, unit: 'ratio' });

/** 最小假元素：只有 value、textContent、style.setProperty，并数每个属性被写了几次 */
function fakeRow(spec: ReadoutSpec, index: number) {
	const writes = { value: 0, text: 0, fill: 0 };
	let value = '';
	let text: string | null = '';
	let fill = '';
	const input = {
		get value() {
			return value;
		},
		set value(next: string) {
			value = next;
			writes.value += 1;
		},
		style: {
			setProperty(name: string, next: string) {
				if (name !== '--fill') return;
				fill = next;
				writes.fill += 1;
			},
		},
	};
	const readout = {
		get textContent() {
			return text;
		},
		set textContent(next: string | null) {
			text = next;
			writes.text += 1;
		},
	};
	const mirror = new SliderMirror(input, readout, spec, index);
	return { mirror, writes, text: () => text, value: () => value, fill: () => fill };
}

function paramRow(id: ControllableParamId) {
	return fakeRow(readoutSpec(PARAM_METADATA[id]), LIVE_PARAM_ORDER.indexOf(id));
}

function snapshot(values: Partial<Record<ControllableParamId, number>>): Float32Array {
	const out = new Float32Array(LIVE_PARAM_ORDER.length);
	LIVE_PARAM_ORDER.forEach((id, i) => (out[i] = values[id] ?? PARAM_METADATA[id].defaultValue));
	return out;
}

describe('live-readouts 热路径', () => {
	it('不 import react', () => {
		const source = readFileSync(new URL('../live-readouts.ts', import.meta.url), 'utf8');
		expect(source).not.toMatch(/from\s+['"]react(-dom)?(\/[^'"]*)?['"]/);
		expect(source).not.toMatch(/import\s*\(\s*['"]react/);
	});

	it.each([
		['ParamAngleX', 12.5, '+12.5'],
		['ParamAngleY', -4, '-4.0'],
		['ParamAngleZ', -0.04, '+0.0'],
		['ParamBodyAngleX', 0, '+0.0'],
		['ParamEyeBallX', 0.32, '+0.32'],
		['ParamEyeBallY', -0.08, '-0.08'],
		['ParamMouthForm', -0.004, '+0.00'],
		['ParamEyeLOpen', 1, '1.00'],
		['ParamBreath', 0.42, '0.42'],
	] as const)('%s = %d 显示为 %s', (id, value, expected) => {
		const row = paramRow(id);
		row.mirror.sync(snapshot({ [id]: value }));
		expect(row.text()).toBe(expected);
	});

	it('物理强度两位小数不带符号，只经 show 写入', () => {
		const row = fakeRow(PHYSICS, -1);
		row.mirror.sync(snapshot({}));
		expect(row.writes).toEqual({ value: 0, text: 0, fill: 0 });
		row.mirror.show(1);
		expect(row.text()).toBe('1.00');
		expect(row.fill()).toBe('50.00%');
	});

	it('同步写 input.value 与 --fill', () => {
		const row = paramRow('ParamAngleX');
		row.mirror.sync(snapshot({ ParamAngleX: 12.5 }));
		expect(row.value()).toBe('12.5');
		expect(row.fill()).toBe('70.83%');
	});

	it('显示值没变就零写入，包括低于显示精度的抖动', () => {
		const row = paramRow('ParamAngleX');
		row.mirror.sync(snapshot({ ParamAngleX: 12.5 }));
		const before = { ...row.writes };
		row.mirror.sync(snapshot({ ParamAngleX: 12.5 }));
		row.mirror.sync(snapshot({ ParamAngleX: 12.51 }));
		expect(row.writes).toEqual(before);
		row.mirror.sync(snapshot({ ParamAngleX: 12.6 }));
		expect(row.writes).toEqual({ value: before.value + 1, text: before.text + 1, fill: before.fill + 1 });
	});

	it('拖动中不回写，松手后下一拍才同步', () => {
		const row = paramRow('ParamEyeBallX');
		row.mirror.sync(snapshot({ ParamEyeBallX: 0.1 }));
		const before = { ...row.writes };
		row.mirror.dragging = true;
		row.mirror.sync(snapshot({ ParamEyeBallX: -0.5 }));
		expect(row.writes).toEqual(before);
		expect(row.text()).toBe('+0.10');
		row.mirror.dragging = false;
		row.mirror.sync(snapshot({ ParamEyeBallX: -0.5 }));
		expect(row.text()).toBe('-0.50');
	});
});
