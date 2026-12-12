import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { Check, Copy, MonitorPlay } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { EngineUiState } from '../engine/index.ts';
import {
	buildObsUrl,
	STAGE_BACKGROUND_LABEL,
	STAGE_BACKGROUNDS,
	type StageBackground,
} from './live-mode.ts';

export interface LiveControlsProps {
	readonly state: EngineUiState;
	readonly stageBg: StageBackground;
	readonly onStageBgChange: (bg: StageBackground) => void;
	readonly onEnterObs: () => void;
}

type CopyKind = 'transparent' | 'green';

const COPY_FEEDBACK_MS = 1800;

async function copyText(text: string): Promise<boolean> {
	try {
		if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// 非安全上下文或权限受限时走 textarea 回退
	}
	if (typeof document === 'undefined' || !document.body) return false;
	const textarea = document.createElement('textarea');
	textarea.value = text;
	textarea.setAttribute('readonly', '');
	textarea.style.position = 'fixed';
	textarea.style.opacity = '0';
	textarea.style.pointerEvents = 'none';
	document.body.appendChild(textarea);
	textarea.select();
	let ok = false;
	try {
		ok = document.execCommand('copy');
	} catch {
		ok = false;
	}
	document.body.removeChild(textarea);
	return ok;
}

/** 直播 / OBS 控制分区：背景预览、一键进入纯净模式、复制 OBS 链接与快捷键提示 */
export function LiveControls({ state, stageBg, onStageBgChange, onEnterObs }: LiveControlsProps) {
	const [copied, setCopied] = useState<CopyKind | null>(null);
	const timerRef = useRef<number | null>(null);

	useEffect(() => {
		return () => {
			if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		};
	}, []);

	const handleCopy = async (kind: CopyKind) => {
		const url = buildObsUrl(window.location.href, {
			bg: kind,
			camera: true,
			view: state.cameraPreset,
			glasses: state.glassesVisible,
		});
		const ok = await copyText(url);
		if (!ok) return;
		setCopied(kind);
		if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		timerRef.current = window.setTimeout(() => {
			timerRef.current = null;
			setCopied(null);
		}, COPY_FEEDBACK_MS);
	};

	return (
		<section className="sec">
			<div className="sec-title">直播 / OBS</div>
			<div className="live-controls">
				<ToggleGroup
					className="seg seg-3"
					aria-label="背景"
					value={[stageBg]}
					onValueChange={([next]) => {
						const bg = STAGE_BACKGROUNDS.find((item) => item === next);
						if (bg) onStageBgChange(bg);
					}}
				>
					{STAGE_BACKGROUNDS.map((bg) => (
						<Toggle key={bg} value={bg} className="seg-item">
							{STAGE_BACKGROUND_LABEL[bg]}
						</Toggle>
					))}
				</ToggleGroup>

				<button type="button" className="btn btn-secondary live-enter-btn" onClick={onEnterObs}>
					<span className="live-enter-label">
						<MonitorPlay size={14} aria-hidden />
						进入纯净模式
					</span>
					<span className="live-btn-kbd">L · Esc 退出</span>
				</button>

				<div className="live-copy-row">
					<button
						type="button"
						className="btn btn-secondary live-copy-btn"
						data-copied={copied === 'transparent' ? '' : undefined}
						onClick={() => void handleCopy('transparent')}
					>
						{copied === 'transparent' ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
						{copied === 'transparent' ? '已复制' : '复制透明 OBS 链接'}
					</button>
					<button
						type="button"
						className="btn btn-secondary live-copy-btn"
						data-copied={copied === 'green' ? '' : undefined}
						onClick={() => void handleCopy('green')}
					>
						{copied === 'green' ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
						{copied === 'green' ? '已复制' : '复制绿幕链接'}
					</button>
				</div>

				<p className="live-shortcuts">1-5 表情 · G 眼镜 · B 背景 · V 镜头 · L 直播 · Esc 退出</p>
			</div>
		</section>
	);
}
