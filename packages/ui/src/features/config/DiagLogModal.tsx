import { useState } from 'react';
import { useAppStore, useStrings } from '../../app/AppContext.js';
import { IconCheck, IconTerminal } from '../../components/Icons.js';
import { CloseButton, MenuButton } from '../../components/Primitives.js';

export function DiagLogModal() {
  const strings = useStrings();
  const open = useAppStore((s) => s.diagLogModalOpen);
  const text = useAppStore((s) => s.diagLogText);
  const closeDiagLog = useAppStore((s) => s.closeDiagLog);
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const copyLog = async () => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      className="wa2-modal-scrim"
      role="dialog"
      aria-modal="true"
      data-testid="diag-log-modal"
      onClick={closeDiagLog}
    >
      <div className="wa2-modal-card wa2-modal-card--lg" onClick={(e) => e.stopPropagation()}>
        <header className="wa2-modal-header">
          <div className="wa2-ai-title-row">
            <IconTerminal size={18} />
            <h2 className="wa2-modal-title">{strings.diagLogTitle}</h2>
          </div>
          <CloseButton onClose={closeDiagLog} label={strings.commonClose} />
        </header>
        <p className="wa2-info-note">{strings.diagLogRedactionNote}</p>
        <pre className="wa2-diag-pre" data-testid="diag-log-content">
          {text}
        </pre>
        <footer className="wa2-modal-footer">
          <MenuButton
            title={copied ? strings.diagLogCopied : strings.diagLogCopyBtn}
            icon={copied ? <IconCheck size={15} /> : undefined}
            primary
            compact
            onClick={() => void copyLog()}
          />
          <MenuButton title={strings.commonClose} compact onClick={closeDiagLog} />
        </footer>
      </div>
    </div>
  );
}
