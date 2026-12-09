import { Collapsible } from '@base-ui/react/collapsible';
import { ChevronDown, ChevronRight, Lock, Sparkle } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { LIVE_PARAM_ORDER, PARAM_METADATA, type ControllableParamId, type EngineUiState } from '../engine/index.ts';
import { engine } from './engine.ts';
import { readoutSpec, registerLiveRows, SliderMirror, type ReadoutSpec } from './live-readouts.ts';
import { Tip } from './QuickControls.tsx';

interface SliderDef {
	readonly key: ControllableParamId | 'physicsScale';
	readonly name: string;
	readonly min: number;
	readonly max: number;
	readonly step: number;
	/** Shift + 方向键的大步进 */
	readonly bigStep: number;
	readonly defaultValue: number;
	readonly spec: ReadoutSpec;
	/** 在 readParams 快照里的下标；物理强度不在快照里为 -1 */
	readonly index: number;
}

function param(id: ControllableParamId, name: string): SliderDef {
	const meta = PARAM_METADATA[id];
	return {
		key: id,
		name,
		min: meta.min,
		max: meta.max,
		step: meta.step,
		bigStep: meta.unit === 'deg' ? 5 : 0.1,
		defaultValue: meta.defaultValue,
		spec: readoutSpec(meta),
		index: LIVE_PARAM_ORDER.indexOf(id),
	};
}

const PHYSICS: SliderDef = {
	key: 'physicsScale',
	name: '物理强度',
	min: 0,
	max: 2,
	step: 0.01,
	bigStep: 0.1,
	defaultValue: 1,
	spec: readoutSpec({ min: 0, max: 2, unit: 'ratio' }),
	index: -1,
};

const GROUPS: readonly { readonly name: string; readonly rows: readonly SliderDef[] }[] = [
	{ name: '头部', rows: [param('ParamAngleX', '转头'), param('ParamAngleY', '抬头'), param('ParamAngleZ', '歪头')] },
	{
		name: '眼部',
		rows: [
			param('ParamEyeLOpen', '左眼开合'),
			param('ParamEyeROpen', '右眼开合'),
			param('ParamEyeLSmile', '左眼笑眼'),
			param('ParamEyeRSmile', '右眼笑眼'),
			param('ParamEyeBallX', '视线 X'),
			param('ParamEyeBallY', '视线 Y'),
		],
	},
	{
		name: '眉部与口型',
		rows: [
			param('ParamBrowLY', '左眉高低'),
			param('ParamBrowRY', '右眉高低'),
			param('ParamMouthOpenY', '张嘴'),
			param('ParamMouthForm', '嘴角'),
		],
	},
	{
		name: '身体与呼吸',
		rows: [
			param('ParamBodyAngleX', '转身'),
			param('ParamBodyAngleY', '前倾'),
			param('ParamBodyAngleZ', '侧身'),
			param('ParamBreath', '呼吸'),
		],
	},
	{ name: '物理', rows: [PHYSICS] },
];

const KEY_DIRECTION: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };

function isLocked(row: SliderDef, locked: EngineUiState['lockedParams']): boolean {
	return row.key !== 'physicsScale' && locked.has(row.key);
}

/** 参数分区：五组折叠、18 条滑块（DESIGN.md §5.2 / §5.5） */
export function ParamSliders({ state }: { state: EngineUiState }) {
	return (
		<section className="sec">
			<div className="sec-title">
				参数
				<button type="button" className="text-btn" onClick={() => engine.resetParams()}>
					重置参数
				</button>
			</div>
			{GROUPS.map((group) => (
				<ParamGroup key={group.name} name={group.name} rows={group.rows} state={state} />
			))}
		</section>
	);
}

interface ParamGroupProps {
	name: string;
	rows: readonly SliderDef[];
	state: EngineUiState;
}

function ParamGroup({ name, rows, state }: ParamGroupProps) {
	const [open, setOpen] = useState(true);
	const lockedCount = rows.filter((row) => isLocked(row, state.lockedParams)).length;
	const Chevron = open ? ChevronDown : ChevronRight;
	return (
		<Collapsible.Root open={open} onOpenChange={setOpen} className="grp">
			<Collapsible.Trigger className="grp-head">
				<Chevron size={14} aria-hidden className="grp-chevron" />
				<span>{name}</span>
				{!open && lockedCount > 0 && (
					<span className="grp-lock" aria-label={`${lockedCount} 条已锁定`}>
						<Lock size={12} aria-hidden />
						{lockedCount}
					</span>
				)}
				<span className="grp-count">{rows.length}</span>
			</Collapsible.Trigger>
			{/* 收起时保留滑块，读数镜像不用重新注册，展开即是最新值 */}
			<Collapsible.Panel keepMounted>
				{rows.map((row) => (
					<SliderRow
						key={row.key}
						row={row}
						locked={isLocked(row, state.lockedParams)}
						value={row.key === 'physicsScale' ? state.physicsScale : undefined}
					/>
				))}
			</Collapsible.Panel>
		</Collapsible.Root>
	);
}

interface SliderRowProps {
	row: SliderDef;
	locked: boolean;
	/** 物理强度从 state 读；其余参数由 30Hz 读数循环直写 */
	value: number | undefined;
}

function SliderRow({ row, locked, value }: SliderRowProps) {
	const inputRef = useRef<HTMLInputElement>(null);
	const readoutRef = useRef<HTMLOutputElement>(null);
	const mirrorRef = useRef<SliderMirror | null>(null);
	const inputId = `param-${row.key}`;
	const unlockId = locked && row.key !== 'physicsScale' ? row.key : null;

	useLayoutEffect(() => {
		const input = inputRef.current;
		const readout = readoutRef.current;
		if (!input || !readout) return;
		const mirror = new SliderMirror(input, readout, row.spec, row.index);
		mirrorRef.current = mirror;
		return registerLiveRows([mirror]);
	}, [row]);

	useLayoutEffect(() => {
		if (value !== undefined) mirrorRef.current?.show(value);
	}, [value]);

	const write = (next: number) => {
		if (row.key === 'physicsScale') engine.setPhysicsScale(next);
		else engine.setParam(row.key, next);
		mirrorRef.current?.show(next);
	};

	const bigStep = (event: KeyboardEvent<HTMLInputElement>) => {
		const direction = KEY_DIRECTION[event.key];
		if (!event.shiftKey || direction === undefined) return;
		event.preventDefault();
		const input = event.currentTarget;
		const next = Math.min(row.max, Math.max(row.min, input.valueAsNumber + direction * row.bigStep));
		input.value = String(next);
		write(next);
	};

	return (
		<div className="row" data-locked={locked ? '' : undefined}>
			<Tip label={row.key}>
				<label htmlFor={inputId} className="row-name">
					{row.name}
				</label>
			</Tip>
			<div className="track" style={{ '--def': (row.defaultValue - row.min) / (row.max - row.min) } as CSSProperties}>
				<Sparkle size={8} aria-hidden className="def-mark" />
				<input
					ref={inputRef}
					id={inputId}
					type="range"
					min={row.min}
					max={row.max}
					step={row.step}
					defaultValue={row.defaultValue}
					onChange={(event) => write(event.currentTarget.valueAsNumber)}
					onKeyDown={bigStep}
					onDoubleClick={() => write(row.defaultValue)}
					onPointerDown={(event) => {
						if (mirrorRef.current) mirrorRef.current.dragging = true;
						event.currentTarget.setPointerCapture(event.pointerId);
					}}
					onLostPointerCapture={() => {
						if (mirrorRef.current) mirrorRef.current.dragging = false;
					}}
				/>
			</div>
			<output ref={readoutRef} htmlFor={inputId} className="readout" />
			{unlockId ? (
				<button type="button" className="lock" aria-label={`解锁${row.name}`} onClick={() => engine.unlockParam(unlockId)}>
					<Lock size={14} aria-hidden />
				</button>
			) : (
				<span />
			)}
		</div>
	);
}
