import { useRef, useState, type ChangeEvent } from 'react';
import { formatSceneLabel, useAppStore, useStrings } from '../../app/AppContext.js';
import { IconCheck, IconImage, IconMail, IconWarning } from '../../components/Icons.js';
import { CloseButton, MenuButton, OptionRow, Segmented } from '../../components/Primitives.js';
import { buildJsDiagnosticSummary } from '../../store/app-store.js';

function isValidEmail(email: string): boolean {
  const trimmed = email.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

/**
 * Feedback Dialog (`UpdateSection.kt` `AgentFeedbackDialog`):
 * - Email saved to `settings.agentFeedbackEmail`, title, description, optional screenshot `<input type="file">`,
 *   active scene context toggle, 10m redacted diagnostic logs toggle.
 * - Formats subject as `wa2port: [v2.0.0] <title>` and submits via `PlatformServices.submitFeedback`.
 */
export function FeedbackDialog() {
  const strings = useStrings();
  const open = useAppStore((s) => s.feedbackDialogOpen);
  const runtime = useAppStore((s) => s.runtime);
  const platform = runtime.platform;
  const settings = useAppStore((s) => s.settings);
  const screen = useAppStore((s) => s.screen);
  const scene = useAppStore((s) => s.scene);
  const offlinePack = useAppStore((s) => s.offlinePack);
  const aiBreakdown = useAppStore((s) => s.aiBreakdown);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const closeFeedbackDialog = useAppStore((s) => s.closeFeedbackDialog);

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [includeScene, setIncludeScene] = useState(true);
  const [includeLogs, setIncludeLogs] = useState(true);
  const [imageName, setImageName] = useState<string | null>(null);
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError: boolean } | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const email = settings.agentFeedbackEmail;
  const emailValid = isValidEmail(email);
  const subject = `wa2port: [v${platform.appVersion}] ${title.trim() || body.trim().slice(0, 48) || 'Feedback'}`;
  const inGame = screen === 'game';

  const onPickImage = (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    setImageName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setImageDataUrl(reader.result);
    };
    reader.readAsDataURL(file);
    ev.target.value = '';
  };

  const handleSend = async () => {
    if (sending) return;
    if (!emailValid) {
      setStatus({ text: strings.feedbackEmailInvalid, isError: true });
      return;
    }
    if (!title.trim() && !body.trim() && !imageDataUrl) {
      setStatus({ text: strings.feedbackErrEnterContent, isError: true });
      return;
    }
    setSending(true);
    setStatus(null);
    try {
      let diagLog = '';
      if (includeLogs) {
        const jsSummary = buildJsDiagnosticSummary({
          runtime,
          screen,
          scene,
          offlinePack,
          aiBreakdown,
        });
        if (
          platform.capabilities.supportsNativeFeedbackEmail ||
          platform.capabilities.supportsNativeFeedbackSheet
        ) {
          // Native feedback plugins append their own OS/native diagnostic logs and place this string
          // under `[WEB / JS RING BUFFER]`; avoid re-embedding `collectDiagnosticLog` twice.
          diagLog = jsSummary;
        } else {
          const baseLog = await platform.collectDiagnosticLog(10).catch(() => '');
          diagLog = baseLog ? `${baseLog}\n\n[WEB / JS RUNTIME]\n${jsSummary}` : jsSummary;
        }
      }
      const fullBody = [
        body.trim(),
        includeScene && inGame ? `\n[Scene: ${scene}, Mode: ${settings.windowMode}, Lang: ${settings.lang}]` : '',
      ]
        .filter(Boolean)
        .join('\n');
      await platform.submitFeedback({
        to: email.trim(),
        subject,
        body: fullBody,
        diagnosticLog: diagLog,
        ...(imageDataUrl ? { attachmentDataUrls: [imageDataUrl] } : {}),
      });
      setStatus({ text: strings.feedbackSentOk, isError: false });
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), isError: true });
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="wa2-modal-scrim"
      role="dialog"
      aria-modal="true"
      data-testid="feedback-dialog"
      onClick={() => {
        if (!title && !body && !imageDataUrl && !sending) closeFeedbackDialog();
      }}
    >
      <div className="wa2-modal-card wa2-modal-card--lg" onClick={(e) => e.stopPropagation()}>
        <header className="wa2-modal-header">
          <div>
            <h2 className="wa2-modal-title">{strings.feedbackDialogTitle}</h2>
            <p className="wa2-muted">{strings.feedbackDialogHint(platform.appVersion)}</p>
          </div>
          <CloseButton onClose={closeFeedbackDialog} label={strings.commonClose} testId="feedback-close-btn" />
        </header>

        <div className="wa2-modal-scroll">
          <div className="wa2-field">
            <label className="wa2-field-label">{strings.feedbackEmailFieldLabel}</label>
            <input
              type="email"
              className="wa2-text-input"
              value={email}
              placeholder="feedback@example.com"
              data-testid="feedback-email-input"
              onChange={(e) => {
                setStatus(null);
                updateSettings((s) => ({ ...s, agentFeedbackEmail: e.target.value.trim() }));
              }}
            />
          </div>

          <div className="wa2-field">
            <label className="wa2-field-label">{strings.feedbackTitleFieldLabel}</label>
            <input
              type="text"
              className="wa2-text-input"
              value={title}
              placeholder={strings.feedbackTitlePlaceholder}
              data-testid="feedback-title-input"
              onChange={(e) => {
                setStatus(null);
                setTitle(e.target.value.replace(/[\r\n]+/g, ' '));
              }}
            />
          </div>

          <div className="wa2-field">
            <label className="wa2-field-label">{strings.feedbackDescFieldLabel}</label>
            <textarea
              className="wa2-textarea"
              rows={4}
              value={body}
              placeholder={strings.feedbackDescPlaceholder}
              data-testid="feedback-desc-input"
              onChange={(e) => {
                setStatus(null);
                setBody(e.target.value);
              }}
            />
          </div>

          <input
            ref={imgInputRef}
            type="file"
            accept="image/*"
            className="wa2-sr-file"
            onChange={onPickImage}
          />
          <div className="wa2-btn-row">
            <MenuButton
              title={imageName ? strings.feedbackChangeImage : strings.feedbackAddImage}
              icon={<IconImage size={15} />}
              compact
              onClick={() => imgInputRef.current?.click()}
            />
            {imageName && (
              <>
                <span className="wa2-muted">{imageName}</span>
                <MenuButton
                  title={strings.commonRemove}
                  compact
                  onClick={() => {
                    setImageName(null);
                    setImageDataUrl(null);
                  }}
                />
              </>
            )}
          </div>

          {inGame && (
            <OptionRow label={strings.feedbackSceneContextLabel}>
              <Segmented<boolean>
                selected={includeScene}
                onSelect={setIncludeScene}
                options={[
                  { value: true, label: strings.feedbackAttachOn },
                  { value: false, label: strings.feedbackAttachOff },
                ]}
              />
              <span className="wa2-muted">{formatSceneLabel(scene, strings)}</span>
            </OptionRow>
          )}

          <OptionRow label={strings.feedbackIncludeLogsLabel}>
            <Segmented<boolean>
              selected={includeLogs}
              onSelect={setIncludeLogs}
              options={[
                { value: true, label: strings.feedbackAttachOn },
                { value: false, label: strings.feedbackAttachOff },
              ]}
            />
            <span className="wa2-field-hint">{strings.feedbackIncludeLogsHint}</span>
          </OptionRow>

          <p className="wa2-field-hint" data-testid="feedback-subject-preview">
            {strings.feedbackSubjectPreview(subject)}
          </p>

          {status && (
            <p className={status.isError ? 'wa2-status-err' : 'wa2-status-ok'}>
              {status.isError ? <IconWarning size={15} /> : <IconCheck size={15} />} {status.text}
            </p>
          )}
        </div>

        <footer className="wa2-modal-footer">
          <MenuButton
            title={sending ? strings.feedbackPreparingBtn : strings.feedbackSendBtn}
            icon={<IconMail size={15} />}
            primary
            enabled={!sending}
            compact
            testId="feedback-send-btn"
            onClick={() => void handleSend()}
          />
          <MenuButton title={strings.commonClose} compact onClick={closeFeedbackDialog} />
        </footer>
      </div>
    </div>
  );
}
