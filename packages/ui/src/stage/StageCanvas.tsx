import { useEffect, useRef, type CSSProperties } from 'react';
import type { StageState } from '@wa2port/engine';
import type { StageRenderer } from '@wa2port/platform';
import { STAGE_HEIGHT, STAGE_WIDTH } from './constants.js';

export interface StageCanvasProps {
  readonly renderer: StageRenderer;
  readonly stage: StageState | null;
  readonly className?: string;
  readonly style?: CSSProperties;
  /** Render backing-store width (default `1280`). */
  readonly width?: number;
  /** Render backing-store height (default `720`). */
  readonly height?: number;
}

/** React 19 wrapper hosting a `StageRenderer` `<canvas>` with a `requestAnimationFrame` loop. */
export function StageCanvas({
  renderer,
  stage,
  className,
  style,
  width = STAGE_WIDTH,
  height = STAGE_HEIGHT,
}: StageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderer.attach(canvas);
    let rafId = 0;
    let alive = true;
    const tick = (now: number) => {
      if (!alive) return;
      renderer.renderFrame(now);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      alive = false;
      cancelAnimationFrame(rafId);
      renderer.detach();
    };
  }, [renderer]);

  useEffect(() => {
    if (stage) {
      void renderer.setStage(stage);
    }
  }, [renderer, stage]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      className={className}
      style={{
        display: 'block',
        width: '100%',
        height: '100%',
        backgroundColor: '#000',
        ...style,
      }}
    />
  );
}
