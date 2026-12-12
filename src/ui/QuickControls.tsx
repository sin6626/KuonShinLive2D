import { Switch } from '@base-ui/react/switch';
import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { Tooltip } from '@base-ui/react/tooltip';
import { RotateCcw } from 'lucide-react';
import type { ReactElement } from 'react';
import type { CameraPreset, EngineUiState, ExpressionId, InputMode } from '../engine/index.ts';
import { CAMERA_PRESET_LABEL, INPUT_MODE_LABEL } from './camera-error-copy.ts';
import { engine } from './engine.ts';
import { EXPRESSION_ORDER } from './live-mode.ts';

const PRESETS: readonly CameraPreset[] = ['bust', 'full'];

const EXPRESSION_LABEL: Readonly<Record<ExpressionId, string>> = {
	calm_truth: '平静求真',
	curious: '好奇',
	focused: '认真专注',
	startled: '微愣',
	sleepy: '困倦疲惫',
};

const EXPRESSIONS: readonly (readonly [ExpressionId, string])[] = EXPRESSION_ORDER.map(
	(id) => [id, EXPRESSION_LABEL[id]] as const,
);

/** 图标按钮与参数名的悬停提示 */
export function Tip({ label, children }: { label: string; children: ReactElement }) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger render={children} />
			<Tooltip.Portal>
				<Tooltip.Positioner sideOffset={6}>
					<Tooltip.Popup className="tooltip">{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

/** 镜头、开关与表情三段（DESIGN.md §5.1 / §5.3 / §5.4） */
export function QuickControls({ state }: { state: EngineUiState }) {
	const camera = state.inputMode === 'camera';
	return (
		<>
			<section className="sec">
				<div className="sec-title">镜头</div>
				<div className="cam-line">
					<ToggleGroup
						className="seg"
						aria-label="镜头"
						value={[state.cameraPreset]}
						onValueChange={([next]) => {
							const preset = PRESETS.find((p) => p === next);
							if (preset) engine.setCameraPreset(preset);
						}}
					>
						{PRESETS.map((preset) => (
							<Toggle key={preset} value={preset} className="seg-item">
								{CAMERA_PRESET_LABEL[preset]}
							</Toggle>
						))}
					</ToggleGroup>
					<Tip label="重置镜头">
						<button type="button" className="icon-btn" aria-label="重置镜头" onClick={() => engine.resetCamera()}>
							<RotateCcw size={16} aria-hidden />
						</button>
					</Tip>
				</div>
			</section>

			<section className="sec">
				<div className="sec-title">开关</div>
				<SwitchRow label="眼镜" checked={state.glassesVisible} onChange={(on) => engine.setGlasses(on)} />
				<ModeSwitch mode="pointer" current={state.inputMode} />
				<ModeSwitch mode="showcase" current={state.inputMode} />
				<SwitchRow
					label="摄像头面捕"
					checked={camera}
					pending={state.cameraTracking.phase === 'initializing'}
					onChange={(on) => void engine.toggleCameraTracking(on)}
				/>
			</section>

			<section className="sec">
				<div className="sec-title">
					表情
					{camera && <span className="sec-hint">面捕时表情跟着你的脸走</span>}
				</div>
				<ToggleGroup
					className="chips"
					aria-label="表情"
					disabled={camera}
					value={camera ? [] : [state.expression]}
					onValueChange={([next]) => {
						const expression = EXPRESSIONS.find(([id]) => id === next);
						if (expression) engine.setExpression(expression[0]);
					}}
				>
					{EXPRESSIONS.map(([id, label]) => (
						<Toggle key={id} value={id} className="chip">
							{label}
						</Toggle>
					))}
				</ToggleGroup>
			</section>
		</>
	);
}

/** 鼠标跟随 / 自动演示：选中态只从 inputMode 派生，关掉当前模式 = 手动 */
function ModeSwitch({ mode, current }: { mode: Exclude<InputMode, 'camera' | 'manual'>; current: InputMode }) {
	return (
		<SwitchRow
			label={INPUT_MODE_LABEL[mode]}
			checked={current === mode}
			onChange={(on) => engine.setInputMode(on ? mode : 'manual')}
		/>
	);
}

interface SwitchRowProps {
	label: string;
	checked: boolean;
	/** 面捕启动中：开着但半透明、不可再点，标签后跟「启动中…」 */
	pending?: boolean;
	onChange: (on: boolean) => void;
}

function SwitchRow({ label, checked, pending = false, onChange }: SwitchRowProps) {
	return (
		<label className="sw-row">
			<span className="sw-label">
				{label}
				{pending && <span className="sw-pending">启动中…</span>}
			</span>
			<Switch.Root className="switch" checked={checked} readOnly={pending} onCheckedChange={onChange}>
				<Switch.Thumb className="switch-thumb" />
			</Switch.Root>
		</label>
	);
}
