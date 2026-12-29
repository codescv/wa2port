import type { HttpRequest, HttpResponse, HttpTransport } from '@wa2port/engine';
import { validateHttpUrl } from '../http-policy.js';
import { redactSecrets } from '../log-redactor.js';
import { md5Hex } from './md5.js';
import {
  DRIVE_FOLDER_MIME,
  DriveApiError,
  DriveFileNotFoundError,
  encodeBase64,
  type DriveFile,
  type WebDavApi,
} from './sync-models.js';

const USER_AGENT = 'WA2Port-WebDAV/1.0';
const MAX_ATTEMPTS = 4;
const MAX_MKCOL_DEPTH = 16;
const MD5_HEX_RE = /^[0-9a-fA-F]{32}$/;
const DOCTYPE_OR_ENTITY_RE = /<!\s*(?:DOCTYPE|ENTITY)\b/i;
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const MKCOL_OK_STATUSES = new Set([200, 201, 204, 405]);
const DELETE_OK_STATUSES = new Set([200, 202, 204, 404]);

const PROPFIND_TEST_BODY =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>';

const PROPFIND_LIST_BODY =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop>' +
  '<d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/><d:getcontenttype/>' +
  '</d:prop></d:propfind>';

export function normalizeEtagToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (/^W\//i.test(cleaned)) cleaned = cleaned.slice(2).trim();
  if (cleaned.length >= 2 && cleaned.startsWith('"') && cleaned.endsWith('"')) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned || null;
}

export function parseMd5FromEtag(raw: string | null | undefined): string | null {
  const cleaned = normalizeEtagToken(raw);
  if (!cleaned) return null;
  return MD5_HEX_RE.test(cleaned) ? cleaned.toLowerCase() : null;
}

export function parseWebDavTimestampMs(raw: string | null | undefined): number {
  if (!raw || !raw.trim()) return 0;
  const parsed = Date.parse(raw.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function encodeRelativePath(relPath: string): string {
  return relPath
    .split('/')
    .filter((seg) => seg.length > 0)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function normalizeDecodedPath(rawPath: string): string {
  return rawPath
    .split('/')
    .filter((seg) => seg.length > 0)
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .join('/');
}

function extractDecodedPathFromHref(rawHref: string): string {
  const noFrag = rawHref.split('#')[0]!.split('?')[0]!;
  if (/^https?:\/\//i.test(noFrag)) {
    try {
      return normalizeDecodedPath(new URL(noFrag).pathname);
    } catch {
      const afterScheme = noFrag.slice(noFrag.indexOf('://') + 3);
      const slash = afterScheme.indexOf('/');
      return slash >= 0 ? normalizeDecodedPath(afterScheme.slice(slash)) : '';
    }
  }
  return normalizeDecodedPath(noFrag);
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

/**
 * XXE/DOCTYPE-safe, namespace-agnostic WebDAV `207 Multi-Status` XML parser (zero DOM dependency,
 * works identically in Node Vitest, browsers, and WebViews).
 * Strictly rejects `<!DOCTYPE` and `<!ENTITY` declarations before parsing.
 */
export function parseWebDavMultiStatus(
  xmlText: string,
  baseUrlPath: string,
  folderId: string,
): DriveFile[] {
  if (!xmlText.trim()) return [];
  if (DOCTYPE_OR_ENTITY_RE.test(xmlText)) {
    throw new Error('WebDAV XML rejected: DTD/ENTITY declarations are disallowed');
  }

  const cleanFolderId = folderId.replace(/^\/+|\/+$/g, '');
  const normalizedBasePath = normalizeDecodedPath(baseUrlPath);
  const normalizedFolderId = normalizeDecodedPath(cleanFolderId);
  const expectedFolderPath = [normalizedBasePath, normalizedFolderId].filter(Boolean).join('/');

  // Strip XML comments cleanly before matching <response> blocks.
  const stripped = xmlText.replace(/<!--[\s\S]*?-->/g, '');
  const responseRe = /<(?:[A-Za-z_][\w.-]*:)?response\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?response>/gi;
  const children: DriveFile[] = [];

  let match: RegExpExecArray | null;
  while ((match = responseRe.exec(stripped)) !== null) {
    const block = match[1]!;
    const hrefMatch = /<(?:[A-Za-z_][\w.-]*:)?href\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?href>/i.exec(
      block,
    );
    if (!hrefMatch) continue;
    const rawHref = decodeXmlEntities(hrefMatch[1]!.trim());
    if (!rawHref) continue;

    const decodedHrefPath = extractDecodedPathFromHref(rawHref);
    if (!decodedHrefPath || decodedHrefPath === expectedFolderPath) continue;

    const childName = extractDirectChildName(decodedHrefPath, expectedFolderPath, normalizedFolderId);
    if (!childName) continue;

    let isFolder = false;
    let size = 0;
    let modifiedMs = 0;
    let md5: string | null = null;
    let rawEtagToken: string | null = null;
    let contentType: string | null = null;

    const propstatRe =
      /<(?:[A-Za-z_][\w.-]*:)?propstat\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?propstat>/gi;
    let psMatch: RegExpExecArray | null;
    while ((psMatch = propstatRe.exec(block)) !== null) {
      const ps = psMatch[1]!;
      const statusMatch =
        /<(?:[A-Za-z_][\w.-]*:)?status\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?status>/i.exec(ps);
      if (statusMatch) {
        const parts = statusMatch[1]!.trim().split(/\s+/);
        const code = Number(parts[1]);
        if (Number.isFinite(code) && (code < 200 || code >= 300)) continue;
      }

      if (/<(?:[A-Za-z_][\w.-]*:)?collection\b[^>]*\/?>/i.test(ps)) {
        isFolder = true;
      }
      const lenMatch =
        /<(?:[A-Za-z_][\w.-]*:)?getcontentlength\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?getcontentlength>/i.exec(
          ps,
        );
      if (lenMatch) {
        const n = Number(lenMatch[1]!.trim());
        if (Number.isFinite(n) && n >= 0) size = Math.trunc(n);
      }
      const modMatch =
        /<(?:[A-Za-z_][\w.-]*:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?getlastmodified>/i.exec(
          ps,
        );
      if (modMatch) {
        const ts = parseWebDavTimestampMs(decodeXmlEntities(modMatch[1]!));
        if (ts > 0) modifiedMs = ts;
      }
      const etagMatch =
        /<(?:[A-Za-z_][\w.-]*:)?getetag\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?getetag>/i.exec(
          ps,
        );
      if (etagMatch) {
        const tok = normalizeEtagToken(decodeXmlEntities(etagMatch[1]!));
        if (tok) {
          rawEtagToken = tok;
          const m = parseMd5FromEtag(tok);
          if (m) md5 = m;
        }
      }
      const ctMatch =
        /<(?:[A-Za-z_][\w.-]*:)?getcontenttype\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?getcontenttype>/i.exec(
          ps,
        );
      if (ctMatch) {
        const ct = decodeXmlEntities(ctMatch[1]!).split(';')[0]!.trim();
        if (ct) contentType = ct;
      }
    }

    const childId = cleanFolderId ? `${cleanFolderId}/${childName}` : childName;
    children.push({
      id: childId,
      name: childName,
      mimeType: isFolder ? DRIVE_FOLDER_MIME : contentType || 'application/octet-stream',
      md5Checksum: isFolder ? null : md5,
      modifiedTimeMs: modifiedMs,
      size: isFolder ? 0 : size,
      parents: cleanFolderId ? [cleanFolderId] : [],
      remoteEtag: isFolder ? null : rawEtagToken,
    });
  }

  return children;
}

function extractDirectChildName(
  decodedHrefPath: string,
  expectedFolderPath: string,
  normalizedFolderId: string,
): string | null {
  if (!expectedFolderPath) {
    return decodedHrefPath.includes('/') ? null : decodedHrefPath;
  }
  if (decodedHrefPath.startsWith(`${expectedFolderPath}/`)) {
    const rel = decodedHrefPath.slice(expectedFolderPath.length + 1);
    return !rel || rel.includes('/') ? null : rel;
  }
  if (normalizedFolderId) {
    if (decodedHrefPath === normalizedFolderId || decodedHrefPath.endsWith(`/${normalizedFolderId}`)) {
      return null;
    }
    const marker = `/${normalizedFolderId}/`;
    const idx = decodedHrefPath.indexOf(marker);
    const rel =
      idx >= 0
        ? decodedHrefPath.slice(idx + marker.length)
        : decodedHrefPath.startsWith(`${normalizedFolderId}/`)
          ? decodedHrefPath.slice(normalizedFolderId.length + 1)
          : null;
    if (rel && !rel.includes('/')) return rel;
  }
  return null;
}

export class WebDavDriveClient implements WebDavApi {
  readonly normalizedBaseUrl: string;
  private readonly baseUrlPath: string;
  private readonly http: HttpTransport;
  private readonly password: string;
  private readonly basicToken: string;
  private readonly authHeader: string;
  private readonly nowMs: () => number;
  private readonly baseBackoffMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private etagMatchesContentMd5: boolean | null = null;

  constructor(opts: {
    baseUrl: string;
    username: string;
    password: string;
    http: HttpTransport;
    nowMs?: () => number;
    baseBackoffMs?: number;
    sleep?: (ms: number) => Promise<void>;
  }) {
    const trimmed = opts.baseUrl.trim().replace(/\/+$/, '');
    const parsed = validateHttpUrl(trimmed);
    this.normalizedBaseUrl = trimmed;
    this.baseUrlPath = parsed.pathname;
    this.http = opts.http;
    this.password = opts.password;
    this.basicToken = encodeBase64(new TextEncoder().encode(`${opts.username}:${opts.password}`));
    this.authHeader = `Basic ${this.basicToken}`;
    this.nowMs = opts.nowMs ?? Date.now;
    this.baseBackoffMs = opts.baseBackoffMs ?? 500;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  get etagMatchesContentMd5State(): boolean | null {
    return this.etagMatchesContentMd5;
  }

  set etagMatchesContentMd5State(val: boolean | null) {
    if (val === null) this.etagMatchesContentMd5 = null;
    else if (val === false) this.etagMatchesContentMd5 = false;
    else if (this.etagMatchesContentMd5 === null) this.etagMatchesContentMd5 = true;
  }

  async testConnection(): Promise<void> {
    const baseCollectionUrl = `${this.normalizedBaseUrl}/`;
    let resp = await this.executeWithRetry('PROPFIND', baseCollectionUrl, PROPFIND_TEST_BODY, {
      'Content-Type': 'application/xml; charset=utf-8',
      Depth: '0',
    });
    if (resp.status === 200 || resp.status === 204 || resp.status === 207) return;
    if (resp.status === 404) {
      const mk = await this.executeWithRetry('MKCOL', baseCollectionUrl);
      if (MKCOL_OK_STATUSES.has(mk.status)) {
        resp = await this.executeWithRetry('PROPFIND', baseCollectionUrl, PROPFIND_TEST_BODY, {
          'Content-Type': 'application/xml; charset=utf-8',
          Depth: '0',
        });
        if (resp.status === 200 || resp.status === 204 || resp.status === 207) return;
      } else if (mk.status === 401 || mk.status === 403) {
        throw this.mapError(mk.status, mk.bodyText);
      }
    }
    throw this.mapError(resp.status, resp.bodyText);
  }

  async findOrCreateFolder(name: string, parentId: string | null = null): Promise<DriveFile> {
    const cleanParent = parentId ? parentId.replace(/^\/+|\/+$/g, '') : '';
    const cleanName = name.replace(/^\/+|\/+$/g, '');
    const relPath = cleanParent ? `${cleanParent}/${cleanName}` : cleanName;
    await this.ensureFolderRecursive(relPath, 0);
    return {
      id: relPath,
      name: cleanName,
      mimeType: DRIVE_FOLDER_MIME,
      md5Checksum: null,
      modifiedTimeMs: 0,
      size: 0,
      parents: cleanParent ? [cleanParent] : [],
    };
  }

  async listChildren(folderId: string): Promise<DriveFile[]> {
    const cleanFolderId = folderId.replace(/^\/+|\/+$/g, '');
    const resp = await this.executeWithRetry(
      'PROPFIND',
      this.buildCollectionUrl(cleanFolderId),
      PROPFIND_LIST_BODY,
      {
        'Content-Type': 'application/xml; charset=utf-8',
        Depth: '1',
      },
    );
    if (resp.status === 404) return [];
    if (resp.status === 207 || (resp.status >= 200 && resp.status < 300)) {
      const parsed = parseWebDavMultiStatus(resp.bodyText, this.baseUrlPath, cleanFolderId);
      if (this.etagMatchesContentMd5 === false) {
        return parsed.map((f) => (f.mimeType === DRIVE_FOLDER_MIME ? f : { ...f, md5Checksum: null }));
      }
      return parsed;
    }
    throw this.mapError(resp.status, resp.bodyText);
  }

  async downloadFile(fileId: string): Promise<Uint8Array> {
    const cleanId = fileId.replace(/^\/+|\/+$/g, '');
    const resp = await this.executeWithRetry('GET', this.buildResourceUrl(cleanId));
    if (resp.status === 404) {
      throw new DriveFileNotFoundError(`WebDAV item not found: ${this.redact(cleanId)}`);
    }
    if (resp.status >= 200 && resp.status < 300) {
      this.observeServerEtag(resp.headers.etag, resp.bodyBytes);
      return resp.bodyBytes;
    }
    throw this.mapError(resp.status, resp.bodyText);
  }

  async uploadFile(opts: {
    parentId: string;
    name: string;
    mimeType: string;
    content: Uint8Array;
    existingFileId?: string | null;
    modifiedTimeMs?: number | null;
  }): Promise<DriveFile> {
    const cleanParent = opts.parentId.replace(/^\/+|\/+$/g, '');
    const cleanName = opts.name.replace(/^\/+|\/+$/g, '');
    const relPath =
      opts.existingFileId?.replace(/^\/+|\/+$/g, '') ||
      (cleanParent ? `${cleanParent}/${cleanName}` : cleanName);
    const url = this.buildResourceUrl(relPath);

    let resp = await this.executeWithRetry('PUT', url, opts.content, {
      'Content-Type': opts.mimeType,
    });
    if (resp.status === 409 && relPath.includes('/')) {
      await this.ensureFolderRecursive(relPath.slice(0, relPath.lastIndexOf('/')), 0);
      resp = await this.executeWithRetry('PUT', url, opts.content, {
        'Content-Type': opts.mimeType,
      });
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw this.mapError(resp.status, resp.bodyText);
    }

    this.observeServerEtag(resp.headers.etag, opts.content);
    const serverEtagToken = normalizeEtagToken(resp.headers.etag);
    const resolvedMd5 = md5Hex(opts.content);
    const parsedMod = parseWebDavTimestampMs(resp.headers['last-modified']);
    const resolvedMod = parsedMod > 0 ? parsedMod : opts.modifiedTimeMs ?? this.nowMs();

    return {
      id: relPath,
      name: cleanName,
      mimeType: opts.mimeType,
      md5Checksum: resolvedMd5,
      modifiedTimeMs: resolvedMod,
      size: opts.content.byteLength,
      parents: cleanParent ? [cleanParent] : [],
      remoteEtag: serverEtagToken,
    };
  }

  async deleteFile(fileId: string): Promise<void> {
    const cleanId = fileId.replace(/^\/+|\/+$/g, '');
    const resp = await this.executeWithRetry('DELETE', this.buildResourceUrl(cleanId));
    if (DELETE_OK_STATUSES.has(resp.status)) return;
    throw this.mapError(resp.status, resp.bodyText);
  }

  private async ensureFolderRecursive(relPath: string, depth: number): Promise<void> {
    const clean = relPath.replace(/^\/+|\/+$/g, '');
    if (!clean) return;
    const url = this.buildCollectionUrl(clean);
    const resp = await this.executeWithRetry('MKCOL', url);
    if (MKCOL_OK_STATUSES.has(resp.status)) return;
    if (resp.status === 409 && clean.includes('/') && depth < MAX_MKCOL_DEPTH) {
      await this.ensureFolderRecursive(clean.slice(0, clean.lastIndexOf('/')), depth + 1);
      const retry = await this.executeWithRetry('MKCOL', url);
      if (MKCOL_OK_STATUSES.has(retry.status)) return;
      throw this.mapError(retry.status, retry.bodyText);
    }
    throw this.mapError(resp.status, resp.bodyText);
  }

  private buildCollectionUrl(relPath: string): string {
    const enc = encodeRelativePath(relPath);
    return enc ? `${this.normalizedBaseUrl}/${enc}/` : `${this.normalizedBaseUrl}/`;
  }

  private buildResourceUrl(relPath: string): string {
    const enc = encodeRelativePath(relPath);
    return enc ? `${this.normalizedBaseUrl}/${enc}` : this.normalizedBaseUrl;
  }

  private observeServerEtag(rawEtag: string | undefined, contentBytes: Uint8Array): void {
    const etagHex = parseMd5FromEtag(rawEtag);
    if (!etagHex) return;
    const contentMd5 = md5Hex(contentBytes);
    if (etagHex.toLowerCase() === contentMd5.toLowerCase()) {
      if (this.etagMatchesContentMd5 === null) this.etagMatchesContentMd5 = true;
    } else {
      this.etagMatchesContentMd5 = false;
    }
  }

  private async executeWithRetry(
    method: HttpRequest['method'],
    url: string,
    body?: string | Uint8Array,
    extraHeaders: Record<string, string> = {},
  ): Promise<HttpResponse> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const resp = await this.http.send({
        method,
        url,
        headers: {
          'User-Agent': USER_AGENT,
          Authorization: this.authHeader,
          ...extraHeaders,
        },
        ...(body !== undefined ? { body } : {}),
        followRedirects: false,
        timeoutMs: 60_000,
      });
      if (RETRYABLE_STATUSES.has(resp.status) && attempt + 1 < MAX_ATTEMPTS) {
        await this.sleep(this.baseBackoffMs * (1 << Math.min(attempt, 5)));
        continue;
      }
      return resp;
    }
    throw new DriveApiError(500, null, 'WebDAV request exhausted retries');
  }

  private mapError(status: number, bodyText: string): Error {
    if (status === 401) return new DriveApiError(401, 'unauthorized', 'WebDAV authentication failed (401)');
    if (status === 403) return new DriveApiError(403, 'forbidden', 'WebDAV access forbidden (403)');
    if (status === 404) return new DriveFileNotFoundError('WebDAV item not found (404)');
    const snippet = bodyText.replace(/\s+/g, ' ').trim().slice(0, 160);
    const detail =
      snippet && !snippet.startsWith('<')
        ? `WebDAV HTTP ${status}: ${this.redact(snippet)}`
        : `WebDAV HTTP ${status}`;
    return new DriveApiError(status, null, detail);
  }

  private redact(input: string): string {
    let out = redactSecrets(input);
    if (this.password) out = out.split(this.password).join('<redacted>');
    if (this.basicToken) out = out.split(this.basicToken).join('<redacted>');
    return out;
  }
}
