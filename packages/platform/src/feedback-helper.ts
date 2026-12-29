import { WA2_APP_VERSION } from './contracts.js';
import { redactSecrets } from './log-redactor.js';
import { normalizeFeedbackEmail } from './settings-store.js';

export const FEEDBACK_APP_ALIAS = 'wa2port';
export const FEEDBACK_MAX_SUMMARY_CHARS = 72;
export const FEEDBACK_DEFAULT_SUMMARY = 'App Feedback';
export const FEEDBACK_MAX_TITLE_CHARS = 120;

const LOCAL_PART_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL_RE = /^[A-Za-z0-9-]+$/;
const ALL_DIGITS_RE = /^\d+$/;
const WHITESPACE_RUN_RE = /\s+/g;
const INVISIBLE_PASTE_CHARS_RE = /[\u200B-\u200F\uFEFF\u00A0]/g;

export interface FeedbackGameContext {
  readonly scene: string;
  readonly sceneTitle?: string | null;
  readonly lineNo?: number | null;
  readonly token?: number | null;
  readonly speaker?: string | null;
  readonly textJp?: string | null;
  readonly textCn?: string | null;
  readonly voiceFile?: string | null;
  readonly windowMode?: string | null;
  readonly displayLang?: string | null;
  readonly textScalePercent?: number | null;
  readonly inReplayMode?: boolean;
}

export interface PreparedFeedbackMail {
  readonly toEmail: string;
  readonly subject: string;
  readonly body: string;
  readonly mailtoUri: string;
}

export function validateFeedbackEmail(raw: string): string | null {
  const email = normalizeFeedbackEmail(raw);
  if (!email) return 'Email address is required';
  if (email.length > 254) return 'Email address is invalid';
  for (let i = 0; i < email.length; i++) {
    const code = email.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return 'Email address is invalid';
  }
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@') || at === email.length - 1) {
    return 'Email address is invalid';
  }
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (
    local.length > 64 ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    !LOCAL_PART_RE.test(local)
  ) {
    return 'Email address is invalid';
  }
  if (domain.length > 253 || domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) {
    return 'Email address is invalid';
  }
  const labels = domain.split('.');
  if (labels.length < 2) return 'Email address is invalid';
  for (const label of labels) {
    if (
      !label ||
      label.length > 63 ||
      label.startsWith('-') ||
      label.endsWith('-') ||
      !DOMAIN_LABEL_RE.test(label)
    ) {
      return 'Email address is invalid';
    }
  }
  const tld = labels[labels.length - 1]!;
  if (tld.length < 2 || ALL_DIGITS_RE.test(tld)) return 'Email address is invalid';
  return null;
}

export function isValidFeedbackEmail(raw: string): boolean {
  return validateFeedbackEmail(raw) === null;
}

export function normalizeFeedbackVersion(version: string): string {
  const clean = version.trim().replace(/^[vV]/, '').trim();
  return !clean || clean === '0.0.0' ? WA2_APP_VERSION : clean;
}

export function extractFeedbackSummary(
  feedbackText: string,
  summaryOverride = '',
  maxChars = FEEDBACK_MAX_SUMMARY_CHARS,
): string {
  const firstNonEmpty =
    feedbackText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? '';
  const candidate = summaryOverride.trim() || firstNonEmpty;
  const collapsed = redactSecrets(candidate)
    .replace(INVISIBLE_PASTE_CHARS_RE, ' ')
    .replace(WHITESPACE_RUN_RE, ' ')
    .trim();
  if (!collapsed) return FEEDBACK_DEFAULT_SUMMARY;
  const cap = Math.max(8, maxChars);
  if (collapsed.length <= cap) return collapsed;
  return `${collapsed.slice(0, cap - 1).trimEnd()}\u2026`;
}

export function buildFeedbackSubject(opts: {
  feedbackText: string;
  summaryOverride?: string;
  version?: string;
  title?: string;
}): string {
  const v = normalizeFeedbackVersion(opts.version ?? WA2_APP_VERSION);
  const summary = extractFeedbackSummary(
    opts.feedbackText,
    (opts.title?.trim() || opts.summaryOverride?.trim()) ?? '',
  );
  return `${FEEDBACK_APP_ALIAS}: [v${v}] ${summary}`;
}

export function buildFeedbackBody(opts: {
  feedbackText: string;
  version?: string;
  deviceInfo?: string | null;
  gameContext?: FeedbackGameContext | null;
  title?: string;
  attachmentName?: string | null;
  logAttachmentName?: string | null;
}): string {
  const v = normalizeFeedbackVersion(opts.version ?? WA2_APP_VERSION);
  const cleanTitle = redactSecrets(opts.title ?? '')
    .replace(INVISIBLE_PASTE_CHARS_RE, ' ')
    .replace(WHITESPACE_RUN_RE, ' ')
    .trim()
    .slice(0, FEEDBACK_MAX_TITLE_CHARS);
  const cleanFeedback = redactSecrets(opts.feedbackText)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  const lines: string[] = [];
  if (cleanTitle) {
    lines.push(`Title: ${cleanTitle}`, '');
  }
  if (cleanFeedback) {
    lines.push(cleanFeedback, '');
  }
  lines.push('---');
  lines.push(`App: ${FEEDBACK_APP_ALIAS} v${v}`);
  if (opts.deviceInfo?.trim()) {
    lines.push(`Device: ${redactSecrets(opts.deviceInfo.trim())}`);
  }
  if (opts.attachmentName?.trim()) {
    lines.push(`Attachment: ${opts.attachmentName.trim().split(/[/\\]/).pop()}`);
  }
  if (opts.logAttachmentName?.trim()) {
    lines.push(`Diagnostic Log: ${opts.logAttachmentName.trim().split(/[/\\]/).pop()}`);
  }
  const gc = opts.gameContext;
  if (gc && gc.scene.trim()) {
    const sceneDisplay = gc.sceneTitle?.trim() || gc.scene.trim();
    lines.push(`Scene: ${sceneDisplay}${gc.inReplayMode ? ' [Scene Replay]' : ''}`);
    const lineParts: string[] = [];
    if (typeof gc.lineNo === 'number' && gc.lineNo >= 0) lineParts.push(`#${gc.lineNo}`);
    if (typeof gc.token === 'number' && gc.token >= 0) lineParts.push(`token=${gc.token}`);
    if (gc.voiceFile?.trim()) lineParts.push(`voice=${gc.voiceFile.trim()}`);
    if (lineParts.length > 0) lines.push(`Line: ${lineParts.join(' ')}`);

    const displayParts: string[] = [];
    if (gc.windowMode?.trim()) displayParts.push(gc.windowMode.trim());
    if (gc.displayLang?.trim()) displayParts.push(`lang=${gc.displayLang.trim()}`);
    if (typeof gc.textScalePercent === 'number') displayParts.push(`scale=${gc.textScalePercent}%`);
    if (displayParts.length > 0) lines.push(`Display: ${displayParts.join(', ')}`);

    if (gc.speaker?.trim()) lines.push(`Speaker: ${gc.speaker.trim()}`);
    if (gc.textJp?.trim()) lines.push(`JP: ${gc.textJp.trim().replace(/\n/g, ' ')}`);
    if (gc.textCn?.trim()) lines.push(`CN: ${gc.textCn.trim().replace(/\n/g, ' ')}`);
  }
  return lines.join('\n').trimEnd();
}

/** RFC 6068 `mailto:` URI using `%20` percent-encoding (never `+`). */
export function buildMailtoUri(email: string, subject: string, body: string): string {
  const err = validateFeedbackEmail(email);
  if (err) throw new Error(err);
  const cleanEmail = normalizeFeedbackEmail(email);
  const cleanSubject = redactSecrets(subject).replace(/\r/g, '').replace(/\n/g, ' ').trim();
  const cleanBody = redactSecrets(body).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return `mailto:${cleanEmail}?subject=${encodeURIComponent(cleanSubject)}&body=${encodeURIComponent(cleanBody)}`;
}

export function prepareFeedbackMail(opts: {
  email: string;
  feedbackText: string;
  summaryOverride?: string;
  version?: string;
  deviceInfo?: string | null;
  gameContext?: FeedbackGameContext | null;
  title?: string;
  attachmentName?: string | null;
  logAttachmentName?: string | null;
}): PreparedFeedbackMail {
  const err = validateFeedbackEmail(opts.email);
  if (err) throw new Error(err);
  const toEmail = normalizeFeedbackEmail(opts.email);
  const subject = buildFeedbackSubject(opts);
  const body = buildFeedbackBody(opts);
  const mailtoUri = buildMailtoUri(toEmail, subject, body);
  return { toEmail, subject, body, mailtoUri };
}

export function sanitizeFeedbackLog(rawLog: string): string {
  return redactSecrets(rawLog);
}
