import { useSyncExternalStore } from 'react';
import { createLive2DEngine, type EngineUiState } from '../engine/index.ts';

/** 整个页面只有这一个引擎；createLive2DEngine 会把它挂到 window.__KUON_SHIN_ENGINE__，页面生命周期内不 destroy */
export const engine = createLive2DEngine();

// subscribe / getState 是实例方法，交给 useSyncExternalStore 前先绑好 this
const subscribe = (listener: () => void) => engine.subscribe(listener);
const getState = () => engine.getState();

/** 只承载低频离散状态；连续参数与帧率走 live-readouts 直写 DOM */
export function useEngineState(): EngineUiState {
	return useSyncExternalStore(subscribe, getState);
}
