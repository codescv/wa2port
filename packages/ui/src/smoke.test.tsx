import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { App } from './app/App.js';
import { createMockUiRuntime } from './adapters/mock-runtime.js';
import { createWa2AppStore } from './store/app-store.js';

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

describe('@wa2port/ui app shell & M0 spike route', () => {
  it('renders TitleScreen by default with dusk gradient, no snow, and wires window.__wa2HandleBack', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const runtime = createMockUiRuntime();
    const store = createWa2AppStore(runtime, { initialScreen: 'title' });
    render(<App store={store} />);

    expect(screen.getByTestId('title-screen')).toBeTruthy();
    expect(screen.getByTestId('title-continue-card')).toBeTruthy();
    expect(screen.getByTestId('title-new-ic')).toBeTruthy();
    expect(screen.getByTestId('title-new-cc')).toBeTruthy();
    expect(screen.getByTestId('title-config')).toBeTruthy();
    expect(screen.getByTestId('title-assets')).toBeTruthy();
    // No snow canvas/particles on TitleScreen
    expect(document.querySelector('[data-testid="title-screen"] canvas')).toBeNull();
    // Hardware back handler wired
    expect(typeof window.__wa2HandleBack).toBe('function');
    // At root TitleScreen with no modal, back returns false so Android exits cleanly
    expect(window.__wa2HandleBack?.()).toBe(false);

    // Navigating to Config then invoking __wa2HandleBack returns true and goes back to Title
    act(() => {
      store.getState().openConfig('AI');
    });
    expect(screen.getByTestId('config-screen')).toBeTruthy();
    act(() => {
      expect(window.__wa2HandleBack?.()).toBe(true);
    });
    expect(screen.getByTestId('title-screen')).toBeTruthy();
  });

  it('keeps M0 spike table available via initialRoute="spike" and ?spike=1 / #/spike', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    render(<App initialRoute="spike" />);
    expect(screen.getByTestId('spike-table')).toBeTruthy();
    expect(screen.getByTestId('spike-row-module_worker')).toBeTruthy();
    expect(screen.getByTestId('spike-row-range_fetch')).toBeTruthy();
    expect(screen.getByTestId('spike-row-audio_worklet')).toBeTruthy();
    expect(screen.getByTestId('spike-row-webgl2_lut')).toBeTruthy();
    expect(screen.getByTestId('spike-row-worker_direct_fetch').getAttribute('data-gating')).toBe('false');
    expect(typeof window.__wa2SpikeRerun).toBe('function');

    cleanup();
    window.history.replaceState({}, '', '/?spike=1');
    render(<App />);
    expect(screen.getByTestId('spike-table')).toBeTruthy();

    cleanup();
    window.history.replaceState({}, '', '/#/spike');
    render(<App />);
    expect(screen.getByTestId('spike-table')).toBeTruthy();
  });

  it('uses flat SVG icons with zero UI emojis across rendered text', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const runtime = createMockUiRuntime();
    const store = createWa2AppStore(runtime, { initialScreen: 'title' });
    const { container } = render(<App store={store} />);
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

    for (const scr of ['title', 'assets', 'game', 'load', 'cg', 'bgm', 'replay', 'config'] as const) {
      act(() => {
        store.getState().navigate(scr);
      });
      expect(emojiRe.test(container.textContent ?? '')).toBe(false);
    }
  });
});
