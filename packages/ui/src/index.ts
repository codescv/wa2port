import { createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App.js';

export { App } from './app/App.js';
export { SpikePage } from './spike/SpikePage.js';
export * from './spike/run-spikes.js';

export function mountWa2App(container: HTMLElement): () => void {
  const root = createRoot(container);
  root.render(createElement(StrictMode, null, createElement(App)));
  return () => root.unmount();
}
