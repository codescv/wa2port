import { createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, type AppProps } from './app/App.js';

export { App, type AppProps } from './app/App.js';
export { SpikePage } from './spike/SpikePage.js';
export * from './spike/run-spikes.js';
export * from './adapters/types.js';
export * from './adapters/engine-data-loader.js';
export * from './adapters/movie-controller.js';
export * from './adapters/real-runtime.js';
export * from './adapters/mock-runtime.js';
export * from './store/create-store.js';
export * from './store/app-store.js';
export * from './i18n/index.js';
export * from './features/game/game-layout.js';
export * from './features/game/gestures.js';
export * from './features/game/movie-skip-gate.js';
export * as wa2Io from './io/index.js';
export * as wa2Workers from './workers/index.js';
export * as wa2Stage from './stage/index.js';
export * as wa2Audio from './audio/index.js';

export function mountWa2App(container: HTMLElement, props?: AppProps): () => void {
  const root = createRoot(container);
  root.render(createElement(StrictMode, null, createElement(App, props ?? {})));
  return () => root.unmount();
}
