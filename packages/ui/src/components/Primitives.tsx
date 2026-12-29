import type { ReactNode } from 'react';
import { IconClose } from './Icons.js';

export interface MenuButtonProps {
  readonly title: string;
  readonly subtitle?: string | null;
  readonly icon?: ReactNode;
  readonly enabled?: boolean;
  readonly primary?: boolean;
  readonly compact?: boolean;
  readonly fullWidth?: boolean;
  readonly testId?: string;
  readonly onClick: () => void;
}

export function MenuButton({
  title,
  subtitle,
  icon,
  enabled = true,
  primary = false,
  compact = false,
  fullWidth = false,
  testId,
  onClick,
}: MenuButtonProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={!enabled}
      onClick={onClick}
      className={[
        'wa2-menu-btn',
        primary ? 'wa2-menu-btn--primary' : '',
        compact ? 'wa2-menu-btn--compact' : '',
        fullWidth ? 'wa2-menu-btn--full' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span className="wa2-menu-btn-title-row">
        {icon && <span className="wa2-inline-icon">{icon}</span>}
        <span className="wa2-menu-btn-title">{title}</span>
      </span>
      {subtitle && <span className="wa2-menu-btn-sub">{subtitle}</span>}
    </button>
  );
}

export interface SegmentedOption<T> {
  readonly value: T;
  readonly label: string;
}

export interface SegmentedProps<T> {
  readonly options: readonly SegmentedOption<T>[];
  readonly selected: T;
  readonly onSelect: (value: T) => void;
  readonly fullWidth?: boolean;
  readonly testId?: string;
}

export function Segmented<T>({
  options,
  selected,
  onSelect,
  fullWidth = false,
  testId,
}: SegmentedProps<T>) {
  return (
    <div
      className={`wa2-segmented ${fullWidth ? 'wa2-segmented--full' : ''}`}
      role="radiogroup"
      data-testid={testId}
    >
      {options.map((opt) => {
        const active = Object.is(opt.value, selected);
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="radio"
            aria-checked={active}
            className={`wa2-segmented-item ${active ? 'wa2-segmented-item--active' : ''}`}
            onClick={() => onSelect(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export interface LabeledSliderProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly valueText: string;
  readonly testId?: string;
  readonly onChange: (value: number) => void;
}

export function LabeledSlider({
  label,
  value,
  min,
  max,
  step = 1,
  valueText,
  testId,
  onChange,
}: LabeledSliderProps) {
  return (
    <label className="wa2-slider-row">
      <span className="wa2-slider-label">{label}</span>
      <input
        type="range"
        className="wa2-range-input"
        min={min}
        max={max}
        step={step}
        value={value}
        data-testid={testId}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="wa2-slider-value">{valueText}</span>
    </label>
  );
}

export function SectionTitle({ text }: { readonly text: string }) {
  return <h3 className="wa2-section-title">{text}</h3>;
}

export function OptionRow({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="wa2-option-row">
      <div className="wa2-option-label">{label}</div>
      <div className="wa2-option-control">{children}</div>
    </div>
  );
}

export function CloseButton({
  onClose,
  label = 'Close',
  testId,
}: {
  readonly onClose: () => void;
  readonly label?: string;
  readonly testId?: string;
}) {
  return (
    <button
      type="button"
      className="wa2-close-btn"
      aria-label={label}
      data-testid={testId}
      onClick={onClose}
    >
      <IconClose size={20} />
    </button>
  );
}

export function DragHandle() {
  return (
    <div className="wa2-drag-handle" aria-hidden="true">
      <div className="wa2-drag-pill" />
    </div>
  );
}

export interface ConfirmDialogProps {
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly danger?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function ConfirmDialog({
  message,
  confirmLabel,
  cancelLabel,
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <div className="wa2-modal-scrim" role="dialog" aria-modal="true" onClick={onCancel}>
      <div className="wa2-confirm-card" onClick={(e) => e.stopPropagation()}>
        <p className="wa2-confirm-msg">{message}</p>
        <div className="wa2-confirm-actions">
          <button type="button" className="wa2-btn" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`wa2-btn ${danger ? 'wa2-btn--danger' : 'wa2-btn--accent'}`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
