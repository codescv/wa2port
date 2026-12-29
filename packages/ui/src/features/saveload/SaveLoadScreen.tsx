import { useState } from 'react';
import {
  formatSceneLabel,
  formatShortDate,
  useAppStore,
  useStrings,
  useViewport,
} from '../../app/AppContext.js';
import { IconLock, IconTrash, IconUnlock, IconWarning } from '../../components/Icons.js';
import { CloseButton, ConfirmDialog, MenuButton } from '../../components/Primitives.js';
import { AUTO_SLOT, CONTINUABLE_SLOTS, QUICK_SLOT } from '../../adapters/types.js';

export type SaveLoadMode = 'SAVE' | 'LOAD';

function slotCode(slot: number): string {
  if (slot === QUICK_SLOT) return 'Q';
  if (slot === AUTO_SLOT) return 'AUTO';
  return String(slot).padStart(2, '0');
}

/**
 * SaveLoadPanel (reused both as full-screen Title->Load and in-game SAVE/LOAD overlay):
 * - 36 numbered slots (`slot_01..slot_36`) + Quick (`Q`) + Auto (`AUTO`, LOAD only).
 * - `320×180` JPEG q80 thumbnail, scene ID, timestamp, preview, Lock SVG toggle, Delete SVG button.
 * - Blocks overwrite & delete on locked slots.
 */
export function SaveLoadPanel({
  mode,
  onClose,
}: {
  readonly mode: SaveLoadMode;
  readonly onClose: () => void;
}) {
  const strings = useStrings();
  const vp = useViewport();
  const saves = useAppStore((s) => s.saves);
  const lang = useAppStore((s) => s.settings.lang);
  const conflicts = useAppStore((s) => s.cloudSync.conflicts);
  const saveToSlot = useAppStore((s) => s.saveToSlot);
  const loadFromSlot = useAppStore((s) => s.loadFromSlot);
  const toggleSlotLock = useAppStore((s) => s.toggleSlotLock);
  const deleteSlot = useAppStore((s) => s.deleteSlot);
  const openConflictOverlay = useAppStore((s) => s.openConflictOverlay);
  const showToast = useAppStore((s) => s.showToast);

  const [confirmOverwrite, setConfirmOverwrite] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [lastSavedSlot, setLastSavedSlot] = useState<number | null>(null);

  const slots = mode === 'LOAD' ? CONTINUABLE_SLOTS : CONTINUABLE_SLOTS.filter((s) => s !== AUTO_SLOT);

  const executePick = (slot: number) => {
    if (mode === 'SAVE') {
      const ok = saveToSlot(slot);
      if (ok) {
        setLastSavedSlot(slot);
        showToast(strings.toastSaved);
      } else {
        showToast(strings.toastSaveFailed);
      }
    } else {
      const ok = loadFromSlot(slot);
      if (!ok) {
        showToast(strings.toastLoadFailed);
      }
    }
  };

  return (
    <div className="wa2-panel-screen" data-testid={`saveload-screen-${mode.toLowerCase()}`}>
      <header className="wa2-panel-header">
        <h1 className="wa2-panel-title">{mode === 'SAVE' ? strings.saveTitle : strings.loadTitle}</h1>
        <div className="wa2-header-actions">
          {!vp.isCompact && (
            <button type="button" className="wa2-btn" onClick={onClose}>
              {strings.saveBackToGame}
            </button>
          )}
          <CloseButton onClose={onClose} label={strings.commonClose} testId="saveload-close-btn" />
        </div>
      </header>

      {conflicts.length > 0 && (
        <div className="wa2-conflict-banner" data-testid="saveload-conflict-banner">
          <div className="wa2-conflict-banner-text">
            <IconWarning size={16} />
            <span>{strings.saveConflictBanner(conflicts.length)}</span>
          </div>
          <MenuButton
            title={strings.saveConflictResolveBtn}
            primary
            compact
            onClick={openConflictOverlay}
          />
        </div>
      )}

      <div className="wa2-panel-scroll">
        <div className="wa2-save-grid" data-testid="saveload-grid">
          {slots.map((slot) => {
            const meta = saves[slot];
            const locked = meta?.locked === true;
            const justSaved = mode === 'SAVE' && slot === lastSavedSlot;
            const disabled = mode === 'SAVE' ? locked : !meta;

            const tagLabel =
              slot === QUICK_SLOT
                ? strings.saveTagQuick
                : slot === AUTO_SLOT
                  ? strings.saveTagAuto
                  : `No.${slotCode(slot)}`;

            const preview = meta
              ? (lang === 'JP' ? meta.previewJp : meta.previewCn || meta.previewJp).replace(/\n/g, ' ')
              : '';

            return (
              <div
                key={slot}
                data-testid={`save-slot-${slotCode(slot)}`}
                data-locked={locked ? 'true' : 'false'}
                className={[
                  'wa2-save-card',
                  justSaved ? 'wa2-save-card--just-saved' : '',
                  locked ? 'wa2-save-card--locked' : '',
                  slot < 0 ? 'wa2-save-card--special' : '',
                  disabled ? 'wa2-save-card--disabled' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                role="button"
                tabIndex={disabled ? -1 : 0}
                aria-disabled={disabled}
                onClick={() => {
                  if (disabled) return;
                  if (mode === 'SAVE' && meta) setConfirmOverwrite(slot);
                  else executePick(slot);
                }}
                onKeyDown={(e) => {
                  if (disabled) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    if (mode === 'SAVE' && meta) setConfirmOverwrite(slot);
                    else executePick(slot);
                  }
                }}
              >
                <div className="wa2-save-thumb">
                  {meta?.thumbnail ? (
                    <img
                      src={
                        meta.thumbnail.startsWith('data:')
                          ? meta.thumbnail
                          : `data:image/jpeg;base64,${meta.thumbnail}`
                      }
                      alt=""
                    />
                  ) : (
                    <div className="wa2-save-thumb-empty" />
                  )}

                  <span className="wa2-save-tag">{tagLabel}</span>

                  {meta && slot >= 0 && (
                    <div className="wa2-save-card-tools">
                      <button
                        type="button"
                        className={`wa2-slot-icon-btn ${locked ? 'wa2-slot-icon-btn--locked' : ''}`}
                        aria-label={locked ? 'Unlock slot' : 'Lock slot'}
                        data-testid={`slot-lock-${slotCode(slot)}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSlotLock(slot);
                        }}
                      >
                        {locked ? <IconLock size={14} /> : <IconUnlock size={14} />}
                      </button>
                      {!locked && (
                        <button
                          type="button"
                          className="wa2-slot-icon-btn wa2-slot-icon-btn--danger"
                          aria-label={strings.commonDelete}
                          data-testid={`slot-delete-${slotCode(slot)}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDelete(slot);
                          }}
                        >
                          <IconTrash size={14} />
                        </button>
                      )}
                    </div>
                  )}

                  {locked && mode === 'SAVE' && (
                    <span className="wa2-save-corner-badge wa2-save-corner-badge--lock">
                      {strings.saveTagLocked}
                    </span>
                  )}
                  {justSaved && !locked && (
                    <span className="wa2-save-corner-badge wa2-save-corner-badge--saved">
                      {strings.saveTagJustSaved}
                    </span>
                  )}
                </div>

                {meta ? (
                  <div className="wa2-save-meta">
                    <div className="wa2-save-meta-line">
                      <span>{formatShortDate(meta.timestamp)}</span>
                      <span>{formatSceneLabel(meta.scene, strings)}</span>
                    </div>
                    <div className="wa2-save-preview">{preview}</div>
                  </div>
                ) : (
                  <div className="wa2-save-meta">
                    <div className="wa2-muted">{strings.saveSlotEmpty}</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {confirmOverwrite !== null && (
        <ConfirmDialog
          message={strings.saveOverwriteConfirm(slotCode(confirmOverwrite))}
          confirmLabel={strings.saveOverwrite}
          cancelLabel={strings.commonCancel}
          onConfirm={() => {
            const target = confirmOverwrite;
            setConfirmOverwrite(null);
            executePick(target);
          }}
          onCancel={() => setConfirmOverwrite(null)}
        />
      )}

      {confirmDelete !== null && (
        <ConfirmDialog
          message={strings.saveDeleteConfirm(slotCode(confirmDelete))}
          confirmLabel={strings.commonDelete}
          cancelLabel={strings.commonCancel}
          danger
          onConfirm={() => {
            const target = confirmDelete;
            setConfirmDelete(null);
            deleteSlot(target);
            if (lastSavedSlot === target) setLastSavedSlot(null);
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </div>
  );
}

export function SaveLoadScreen({ mode }: { readonly mode: SaveLoadMode }) {
  const navigate = useAppStore((s) => s.navigate);
  return <SaveLoadPanel mode={mode} onClose={() => navigate('title')} />;
}
