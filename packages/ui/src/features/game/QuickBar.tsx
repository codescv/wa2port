import type { ReactNode, Ref } from 'react';
import { IconClose, IconMenu } from '../../components/Icons.js';
import type { BarPlacement } from './game-layout.js';

export interface QuickBarAction {
  readonly id: string;
  readonly label: string;
  readonly shortLabel?: string;
  readonly icon?: ReactNode;
  readonly active?: boolean;
  readonly onClick: () => void;
}

export interface QuickBarProps {
  readonly placement: BarPlacement;
  readonly leftActions: readonly QuickBarAction[];
  readonly rightActions: readonly QuickBarAction[];
  readonly orderedActions: readonly QuickBarAction[];
  readonly idle: boolean;
  readonly expanded: boolean;
  readonly onSetExpanded: (expanded: boolean) => void;
  readonly sideWidthPx: number;
  readonly topHeightPx: number;
  readonly portraitBarRef?: Ref<HTMLDivElement>;
}

function QuickKeyButton({ action, fill = false }: { readonly action: QuickBarAction; readonly fill?: boolean }) {
  return (
    <button
      type="button"
      data-testid={`quick-btn-${action.id}`}
      data-active={action.active ? 'true' : 'false'}
      className={[
        'wa2-quick-btn',
        action.active ? 'wa2-quick-btn--active' : '',
        fill ? 'wa2-quick-btn--fill' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={(e) => {
        e.stopPropagation();
        action.onClick();
      }}
    >
      {action.icon && <span className="wa2-quick-btn-icon">{action.icon}</span>}
      <span className="wa2-quick-btn-label">{action.label}</span>
    </button>
  );
}

/**
 * Exact 4-mode adaptive QuickBar matching `QuickBar.kt` / `GameLayout.kt`:
 * - `SIDE`: left & right vertical columns in landscape pillarboxes (`>= 60dp`)
 * - `TOP`: horizontal row in landscape top letterbox (`>= 56dp`)
 * - `OVERLAY`: collapsible top-right row that folds to a flat SVG menu toggle after 3s idle
 * - `PORTRAIT_BAR`: equal-weight bottom thumb bar (`LOG · AUTO · SKIP · AI · 日⇄双 · Q.SAVE · MENU`)
 */
export function QuickBar({
  placement,
  leftActions,
  rightActions,
  orderedActions,
  idle,
  expanded,
  onSetExpanded,
  sideWidthPx,
  topHeightPx,
  portraitBarRef,
}: QuickBarProps) {
  const opacityStyle = { opacity: idle ? 0.48 : 1 };

  if (placement === 'SIDE') {
    const colW = Math.min(96, Math.max(52, sideWidthPx - 8));
    return (
      <>
        <div
          className="wa2-quick-side wa2-quick-side--left"
          data-testid="quickbar-side-left"
          style={{ width: `${sideWidthPx}px`, ...opacityStyle }}
        >
          <div className="wa2-quick-col" style={{ width: `${colW}px` }}>
            {leftActions.map((a) => (
              <QuickKeyButton key={a.id} action={a} />
            ))}
          </div>
        </div>
        <div
          className="wa2-quick-side wa2-quick-side--right"
          data-testid="quickbar-side-right"
          style={{ width: `${sideWidthPx}px`, ...opacityStyle }}
        >
          <div className="wa2-quick-col" style={{ width: `${colW}px` }}>
            {rightActions.map((a) => (
              <QuickKeyButton key={a.id} action={a} />
            ))}
          </div>
        </div>
      </>
    );
  }

  if (placement === 'TOP') {
    return (
      <div
        className="wa2-quick-top"
        data-testid="quickbar-top"
        style={{ height: `${topHeightPx}px`, ...opacityStyle }}
      >
        {orderedActions.map((a) => (
          <QuickKeyButton key={a.id} action={a} />
        ))}
      </div>
    );
  }

  if (placement === 'OVERLAY') {
    return (
      <div className="wa2-quick-overlay" data-testid="quickbar-overlay">
        {expanded ? (
          <div className="wa2-quick-row">
            {orderedActions.map((a) => (
              <QuickKeyButton key={a.id} action={a} />
            ))}
            <button
              type="button"
              className="wa2-quick-btn wa2-quick-btn--icon-only"
              aria-label="Collapse Quick Bar"
              onClick={(e) => {
                e.stopPropagation();
                onSetExpanded(false);
              }}
            >
              <IconClose size={16} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="wa2-quick-toggle"
            data-testid="quickbar-expand-btn"
            aria-label="Expand Quick Bar"
            onClick={(e) => {
              e.stopPropagation();
              onSetExpanded(true);
            }}
          >
            <IconMenu size={18} />
          </button>
        )}
      </div>
    );
  }

  // PORTRAIT_BAR: bottom thumb bar sitting over the bottom safe-area inset
  return (
    <div
      ref={portraitBarRef}
      className="wa2-quick-portrait"
      data-testid="quickbar-portrait"
      style={opacityStyle}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wa2-quick-portrait-inner">
        {orderedActions.map((a) => (
          <QuickKeyButton key={a.id} action={a} fill />
        ))}
      </div>
    </div>
  );
}
