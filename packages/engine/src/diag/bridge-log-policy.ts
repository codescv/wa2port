import { DiagnosticLogRedactor } from './log-redactor.js';

/**
 * Zero-Leak Logging Rule for native bridge calls (MIGRATION_PLAN §d.2): the arguments and return
 * payloads of `legacyExport`, `secureGet` / `secureSet` / `secureRemove` and `authSession`, and the
 * headers / bodies of `httpRequest` / `downloadFile`, never reach `Wa2DiagLog`, crash files or
 * feedback exports. Bridge dispatchers log through [BridgeLogPolicy.describeCall] /
 * [BridgeLogPolicy.describeResult] only, which build the line from an allow-list of non-secret
 * fields instead of serializing payloads (the redactor alone cannot know camelCase secret keys).
 */

/** Methods whose arguments, results and error messages are never logged (method name only). */
export const SECRET_BRIDGE_METHODS: ReadonlySet<string> = new Set([
  'legacyExport',
  'secureGet',
  'secureSet',
  'secureRemove',
  'authSession',
]);

/** Methods logged as `METHOD scheme://host/path` + status / size only (no headers, no bodies). */
export const HTTP_BRIDGE_METHODS: ReadonlySet<string> = new Set(['httpRequest', 'downloadFile']);

/** Scalar argument fields that may be logged for the remaining (non-secret) bridge methods. */
const SAFE_ARG_FIELDS: ReadonlySet<string> = new Set(['enabled', 'mode', 'subdir', 'id', 'downloadId']);

const MAX_LINE_CHARS = 512;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** `scheme://host[:port]/path` without userinfo, query or fragment (then redacted defensively). */
export function sanitizeUrlForLog(url: unknown): string {
  if (typeof url !== 'string' || url.length === 0) return '?';
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(?:[^/?#@]*@)?([^/?#]*)([^?#]*)/.exec(url);
  const out = m ? `${m[1]!.toLowerCase()}://${m[2]}${m[3]}` : url.replace(/[?#].*$/s, '');
  return DiagnosticLogRedactor.redact(out).slice(0, 256);
}

function errorName(err: unknown): string {
  if (isRecord(err)) {
    const code = err['code'];
    if (typeof code === 'string' && /^[A-Za-z0-9_.-]{1,48}$/.test(code)) return code;
    if (typeof code === 'number' && Number.isFinite(code)) return String(code);
  }
  if (err instanceof Error && /^[A-Za-z0-9_]{1,48}$/.test(err.name)) return err.name;
  return 'error';
}

export const BridgeLogPolicy = {
  /** One-line, secret-free description of an outgoing bridge call. */
  describeCall(method: string, args?: unknown): string {
    const m = method.replace(/[^A-Za-z0-9_]/g, '').slice(0, 48) || 'unknown';
    if (SECRET_BRIDGE_METHODS.has(m)) return `${m}(<withheld>)`;
    if (HTTP_BRIDGE_METHODS.has(m)) {
      const a = isRecord(args) ? args : {};
      const verb = typeof a['method'] === 'string' && /^[A-Z]{3,10}$/.test(a['method']) ? a['method'] : m === 'downloadFile' ? 'GET' : '?';
      const headerCount = isRecord(a['headers']) ? Object.keys(a['headers']).length : 0;
      const bodyLen = typeof a['bodyBase64'] === 'string' ? a['bodyBase64'].length : 0;
      return `${m} ${verb} ${sanitizeUrlForLog(a['url'])} headers=${headerCount} bodyB64=${bodyLen}`;
    }
    if (!isRecord(args)) return `${m}()`;
    const parts: string[] = [];
    for (const [k, v] of Object.entries(args)) {
      if (!SAFE_ARG_FIELDS.has(k)) continue;
      if (typeof v === 'boolean' || typeof v === 'number') parts.push(`${k}=${v}`);
      else if (typeof v === 'string') parts.push(`${k}=${DiagnosticLogRedactor.redact(v).slice(0, 64)}`);
    }
    return `${m}(${parts.join(', ')})`.slice(0, MAX_LINE_CHARS);
  },

  /** One-line, secret-free description of a bridge call outcome. */
  describeResult(method: string, result?: unknown, error?: unknown): string {
    const m = method.replace(/[^A-Za-z0-9_]/g, '').slice(0, 48) || 'unknown';
    if (error !== undefined && error !== null) {
      // Error messages of secret / HTTP methods may echo values or response bodies: code only.
      if (SECRET_BRIDGE_METHODS.has(m) || HTTP_BRIDGE_METHODS.has(m)) return `${m} failed: ${errorName(error)}`;
      const msg = error instanceof Error ? error.message : String(error);
      return `${m} failed: ${DiagnosticLogRedactor.redact(msg.replace(/[\r\n]+/g, ' ')).slice(0, 200)}`;
    }
    if (SECRET_BRIDGE_METHODS.has(m)) return `${m} ok`;
    if (HTTP_BRIDGE_METHODS.has(m)) {
      const r = isRecord(result) ? result : {};
      const status = typeof r['status'] === 'number' ? r['status'] : '?';
      const bodyLen = typeof r['bodyBase64'] === 'string' ? r['bodyBase64'].length : 0;
      return `${m} -> ${status} bodyB64=${bodyLen}`;
    }
    return `${m} ok`;
  },
};
