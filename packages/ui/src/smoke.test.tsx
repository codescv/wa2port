import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { App } from './app/App.js';

describe('@wa2port/ui scaffold', () => {
  it('renders M0 spike table with all 4 platform checks', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    render(<App />);
    expect(screen.getByTestId('spike-table')).toBeTruthy();
    expect(screen.getByTestId('spike-row-module_worker')).toBeTruthy();
    expect(screen.getByTestId('spike-row-range_fetch')).toBeTruthy();
    expect(screen.getByTestId('spike-row-audio_worklet')).toBeTruthy();
    expect(screen.getByTestId('spike-row-webgl2_lut')).toBeTruthy();
    expect(screen.getByTestId('spike-row-worker_direct_fetch').getAttribute('data-gating')).toBe('false');
    expect(typeof window.__wa2SpikeRerun).toBe('function');
  });
});
