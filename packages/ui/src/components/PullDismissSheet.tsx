import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { PullDismissLogic } from '../features/game/gestures.js';
import { DragHandle } from './Primitives.js';

export interface PullDismissSheetProps {
  readonly children: ReactNode;
  readonly onDismiss: () => void;
  readonly maxWidthPx?: number;
  readonly testId?: string;
  readonly className?: string;
  readonly showHandle?: boolean;
  readonly dismissOnScrim?: boolean;
}

/**
 * Pull-down-to-dismiss sheet matching Android `PullDismiss.kt` (`64dp` min pull / `120dp` or 22% height,
 * `|dy| > 1.5 * |dx|` vertical dominance guard, velocity release `>= 1000 px/s`, scrim alpha tracking).
 */
export function PullDismissSheet({
  children,
  onDismiss,
  maxWidthPx = 540,
  testId,
  className = '',
  showHandle = true,
  dismissOnScrim = true,
}: PullDismissSheetProps) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startMs: number;
    dx: number;
    active: boolean;
  } | null>(null);
  const [offsetY, setOffsetY] = useState(0);

  const onHandlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startMs: performance.now(),
      dx: 0,
      active: true,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onHandlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || !d.active || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    d.dx = dx;
    if (dy > 0 && PullDismissLogic.isVerticalDominant(dx, dy)) {
      setOffsetY(dy);
    } else if (dy <= 0) {
      setOffsetY(0);
    }
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || !d.active || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    const dy = Math.max(0, e.clientY - d.startY);
    const dx = e.clientX - d.startX;
    const dtSec = Math.max(0.016, (performance.now() - d.startMs) / 1000);
    const velocity = dy / dtSec;
    const h = sheetRef.current?.getBoundingClientRect().height ?? 480;
    if (PullDismissLogic.shouldDismiss(dy, velocity, h, 1, dx)) {
      setOffsetY(0);
      onDismiss();
    } else {
      setOffsetY(0);
    }
  };

  const sheetH = sheetRef.current?.getBoundingClientRect().height ?? 480;
  const scrimAlpha = PullDismissLogic.scrimAlpha(offsetY, sheetH);

  return (
    <div
      className="wa2-sheet-scrim"
      style={{ backgroundColor: `rgba(5, 10, 22, ${0.8 * scrimAlpha})` }}
      onClick={() => {
        if (dismissOnScrim) onDismiss();
      }}
      data-testid={testId ? `${testId}-scrim` : undefined}
    >
      <div
        ref={sheetRef}
        className={`wa2-sheet-panel ${className}`}
        data-testid={testId}
        style={{
          maxWidth: `${maxWidthPx}px`,
          transform: offsetY > 0 ? `translateY(${offsetY}px)` : undefined,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {showHandle && (
          <div
            className="wa2-sheet-drag-zone"
            data-testid={testId ? `${testId}-handle` : undefined}
            onPointerDown={onHandlePointerDown}
            onPointerMove={onHandlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <DragHandle />
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
