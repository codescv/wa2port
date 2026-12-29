import type { HttpRequest, HttpResponse, HttpTransport } from '@wa2port/engine';
import { redactSecrets } from '../log-redactor.js';
import type { DriveTokenProvider } from './oauth-manager.js';
import {
  DEFAULT_DRIVE_API_BASE,
  DEFAULT_DRIVE_UPLOAD_BASE,
  DRIVE_FOLDER_MIME,
  DriveApiError,
  DriveFileNotFoundError,
  GDriveAuthError,
  isDriveFolder,
  type DriveApi,
  type DriveFile,
} from './sync-models.js';

const FILE_FIELDS = 'id,name,mimeType,md5Checksum,modifiedTime,size,parents,trashed';
const LIST_FIELDS = `nextPageToken,files(${FILE_FIELDS})`;
const DEFAULT_MULTIPART_THRESHOLD_BYTES = 4 * 1024 * 1024;
const MAX_ATTEMPTS = 5;
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const RATE_LIMIT_REASONS = new Set(['userRateLimitExceeded', 'rateLimitExceeded']);

export class GoogleDriveClient implements DriveApi {
  private readonly http: HttpTransport;
  private readonly tokenProvider: DriveTokenProvider;
  private readonly apiBase: string;
  private readonly uploadBase: string;
  private readonly multipartThresholdBytes: number;
  private readonly baseBackoffMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: {
    http: HttpTransport;
    tokenProvider: DriveTokenProvider;
    apiBase?: string;
    uploadBase?: string;
    multipartThresholdBytes?: number;
    baseBackoffMs?: number;
    sleep?: (ms: number) => Promise<void>;
  }) {
    this.http = opts.http;
    this.tokenProvider = opts.tokenProvider;
    this.apiBase = (opts.apiBase ?? DEFAULT_DRIVE_API_BASE).replace(/\/+$/, '');
    this.uploadBase = (opts.uploadBase ?? DEFAULT_DRIVE_UPLOAD_BASE).replace(/\/+$/, '');
    this.multipartThresholdBytes = opts.multipartThresholdBytes ?? DEFAULT_MULTIPART_THRESHOLD_BYTES;
    this.baseBackoffMs = opts.baseBackoffMs ?? 500;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async findOrCreateFolder(name: string, parentId: string | null = null): Promise<DriveFile> {
    const escapedName = escapeDriveQuery(name);
    const parentFilter = parentId ? `'${escapeDriveQuery(parentId)}' in parents` : "'root' in parents";
    const query = `name = '${escapedName}' and ${parentFilter} and mimeType = '${DRIVE_FOLDER_MIME}' and trashed = false`;
    const listUrl = buildDriveUrl(this.apiBase, ['files'], [
      ['q', query],
      ['spaces', 'drive'],
      ['orderBy', 'createdTime asc'],
      ['pageSize', '10'],
      ['fields', `files(${FILE_FIELDS})`],
    ]);
    const listJson = await this.executeJson('GET', listUrl);
    const files = Array.isArray(listJson.files) ? listJson.files : [];
    for (const item of files) {
      const parsed = parseDriveFile(item);
      if (parsed && isDriveFolder(parsed)) return parsed;
    }

    const createPayload: Record<string, unknown> = {
      name,
      mimeType: DRIVE_FOLDER_MIME,
    };
    if (parentId) createPayload.parents = [parentId];
    const createUrl = buildDriveUrl(this.apiBase, ['files'], [['fields', FILE_FIELDS]]);
    const created = await this.executeJson(
      'POST',
      createUrl,
      JSON.stringify(createPayload),
      'application/json; charset=UTF-8',
    );
    const folder = parseDriveFile(created);
    if (!folder) throw new Error(`Google Drive returned invalid folder metadata for "${name}"`);
    return folder;
  }

  async listChildren(folderId: string): Promise<DriveFile[]> {
    const escapedParent = escapeDriveQuery(folderId);
    const query = `'${escapedParent}' in parents and trashed = false`;
    const results: DriveFile[] = [];
    let pageToken: string | null = null;
    while (true) {
      const params: Array<[string, string]> = [
        ['q', query],
        ['spaces', 'drive'],
        ['pageSize', '1000'],
        ['fields', LIST_FIELDS],
      ];
      if (pageToken) params.push(['pageToken', pageToken]);
      const resp = await this.executeJson('GET', buildDriveUrl(this.apiBase, ['files'], params));
      const files = Array.isArray(resp.files) ? resp.files : [];
      for (const el of files) {
        const parsed = parseDriveFile(el);
        if (parsed) results.push(parsed);
      }
      const next = typeof resp.nextPageToken === 'string' && resp.nextPageToken ? resp.nextPageToken : null;
      if (!next) break;
      pageToken = next;
    }
    return results;
  }

  async downloadFile(fileId: string): Promise<Uint8Array> {
    const url = buildDriveUrl(this.apiBase, ['files', fileId], [['alt', 'media']]);
    const resp = await this.execute('GET', url);
    return resp.bodyBytes;
  }

  async uploadFile(opts: {
    parentId: string;
    name: string;
    mimeType: string;
    content: Uint8Array;
    existingFileId?: string | null;
    modifiedTimeMs?: number | null;
  }): Promise<DriveFile> {
    if (opts.content.byteLength <= this.multipartThresholdBytes) {
      return this.uploadMultipart(opts);
    }
    return this.uploadResumable(opts);
  }

  async deleteFile(fileId: string): Promise<void> {
    const url = buildDriveUrl(this.apiBase, ['files', fileId], [['fields', 'id,trashed']]);
    try {
      // Use X-HTTP-Method-Override: PATCH over POST to stay within HttpRequest['method'] union.
      await this.execute('POST', url, '{"trashed":true}', 'application/json; charset=UTF-8', {
        'X-HTTP-Method-Override': 'PATCH',
      });
    } catch (e) {
      if (e instanceof DriveFileNotFoundError) return;
      throw e;
    }
  }

  private async uploadMultipart(opts: {
    parentId: string;
    name: string;
    mimeType: string;
    content: Uint8Array;
    existingFileId?: string | null;
    modifiedTimeMs?: number | null;
  }): Promise<DriveFile> {
    const boundary = `wa2port_sync_${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
    const metaJson = buildUploadMetadataJson(opts.name, opts.parentId, opts.existingFileId, opts.modifiedTimeMs);
    const enc = new TextEncoder();
    const parts = [
      enc.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n`),
      enc.encode(`--${boundary}\r\nContent-Type: ${opts.mimeType}\r\n\r\n`),
      opts.content,
      enc.encode(`\r\n--${boundary}--\r\n`),
    ];
    const totalLen = parts.reduce((acc, p) => acc + p.byteLength, 0);
    const body = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of parts) {
      body.set(p, pos);
      pos += p.byteLength;
    }

    const segments = opts.existingFileId ? ['files', opts.existingFileId] : ['files'];
    const url = buildDriveUrl(this.uploadBase, segments, [
      ['uploadType', 'multipart'],
      ['fields', FILE_FIELDS],
    ]);
    const extraHeaders: Record<string, string> = opts.existingFileId
      ? { 'X-HTTP-Method-Override': 'PATCH' }
      : {};
    const resp = await this.executeJson(
      'POST',
      url,
      body,
      `multipart/related; boundary=${boundary}`,
      extraHeaders,
    );
    const file = parseDriveFile(resp);
    if (!file) throw new Error(`Google Drive multipart upload returned invalid metadata for "${opts.name}"`);
    return file;
  }

  private async uploadResumable(opts: {
    parentId: string;
    name: string;
    mimeType: string;
    content: Uint8Array;
    existingFileId?: string | null;
    modifiedTimeMs?: number | null;
  }): Promise<DriveFile> {
    const metaJson = buildUploadMetadataJson(opts.name, opts.parentId, opts.existingFileId, opts.modifiedTimeMs);
    const segments = opts.existingFileId ? ['files', opts.existingFileId] : ['files'];
    const initUrl = buildDriveUrl(this.uploadBase, segments, [
      ['uploadType', 'resumable'],
      ['fields', FILE_FIELDS],
    ]);
    const extraHeaders: Record<string, string> = {
      'X-Upload-Content-Type': opts.mimeType,
      'X-Upload-Content-Length': String(opts.content.byteLength),
      ...(opts.existingFileId ? { 'X-HTTP-Method-Override': 'PATCH' } : {}),
    };
    const initResp = await this.execute(
      'POST',
      initUrl,
      metaJson,
      'application/json; charset=UTF-8',
      extraHeaders,
    );
    const sessionUri = initResp.headers.location;
    if (!sessionUri) throw new Error('Google Drive resumable upload missing Location header');

    const putResp = await this.execute('PUT', sessionUri, opts.content, opts.mimeType, {}, false);
    const parsed = JSON.parse(putResp.bodyText) as Record<string, unknown>;
    const file = parseDriveFile(parsed);
    if (!file) throw new Error(`Google Drive resumable upload returned invalid metadata for "${opts.name}"`);
    return file;
  }

  private async executeJson(
    method: HttpRequest['method'],
    url: string,
    body?: string | Uint8Array,
    contentType?: string,
    extraHeaders?: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const resp = await this.execute(method, url, body, contentType, extraHeaders);
    if (!resp.bodyText.trim()) return {};
    return JSON.parse(resp.bodyText) as Record<string, unknown>;
  }

  private async execute(
    method: HttpRequest['method'],
    url: string,
    body?: string | Uint8Array,
    contentType?: string,
    extraHeaders: Record<string, string> = {},
    includeAuth = true,
  ): Promise<HttpResponse> {
    let retried401 = false;
    let staleToken: string | null = null;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const token: string | null = includeAuth
        ? await this.tokenProvider.accessToken(staleToken)
        : null;
      staleToken = null;
      const headers: Record<string, string> = {
        Accept: 'application/json',
        ...extraHeaders,
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (contentType) headers['Content-Type'] = contentType;

      const resp = await this.http.send({
        method,
        url,
        headers,
        ...(body !== undefined ? { body } : {}),
        followRedirects: false,
        timeoutMs: 60_000,
      });

      if (resp.status === 401 && includeAuth) {
        if (!retried401) {
          retried401 = true;
          staleToken = token;
          continue;
        }
        throw new GDriveAuthError('Google Drive sign-in expired — sign in again', true);
      }

      if (resp.status >= 200 && resp.status < 300) {
        return resp;
      }

      const parsedErr = parseDriveError(resp.status, resp.bodyText);
      const retryable =
        RETRYABLE_STATUSES.has(resp.status) ||
        (resp.status === 403 && parsedErr.reason !== null && RATE_LIMIT_REASONS.has(parsedErr.reason));
      if (retryable && attempt + 1 < MAX_ATTEMPTS) {
        await this.sleep(this.baseBackoffMs * (1 << Math.min(attempt, 5)));
        continue;
      }

      if (resp.status === 404) {
        throw new DriveFileNotFoundError(`Google Drive item not found: ${redactSecrets(parsedErr.message)}`);
      }
      throw new DriveApiError(
        resp.status,
        parsedErr.reason,
        `Drive HTTP ${resp.status}: ${redactSecrets(parsedErr.message)}`,
      );
    }

    throw new DriveApiError(500, null, 'Google Drive request exhausted retries');
  }
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function buildDriveUrl(
  base: string,
  segments: readonly string[],
  queryParams: readonly [string, string][],
): string {
  const path = segments.map((s) => encodeURIComponent(s)).join('/');
  const url = `${base}/${path}`;
  if (queryParams.length === 0) return url;
  const qs = queryParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  return `${url}?${qs}`;
}

function buildUploadMetadataJson(
  name: string,
  parentId: string,
  existingFileId?: string | null,
  modifiedTimeMs?: number | null,
): string {
  const obj: Record<string, unknown> = { name };
  if (!existingFileId) obj.parents = [parentId];
  if (modifiedTimeMs && modifiedTimeMs > 0) {
    obj.modifiedTime = new Date(modifiedTimeMs).toISOString();
  }
  return JSON.stringify(obj);
}

function parseDriveError(status: number, rawBody: string): { reason: string | null; message: string } {
  if (!rawBody.trim()) return { reason: null, message: `HTTP ${status}` };
  try {
    const root = JSON.parse(rawBody) as Record<string, unknown>;
    const errObj = root.error as Record<string, unknown> | undefined;
    if (errObj && typeof errObj === 'object') {
      const msg = typeof errObj.message === 'string' ? errObj.message : `HTTP ${status}`;
      const errors = Array.isArray(errObj.errors) ? errObj.errors : [];
      const first = errors[0] as Record<string, unknown> | undefined;
      const reason =
        (typeof first?.reason === 'string' ? first.reason : null) ??
        (typeof errObj.status === 'string' ? errObj.status : null);
      return { reason, message: msg };
    }
    const simple =
      (typeof root.error_description === 'string' ? root.error_description : null) ??
      (typeof root.error === 'string' ? root.error : null) ??
      `HTTP ${status}`;
    return { reason: null, message: simple };
  } catch {
    return { reason: null, message: rawBody.slice(0, 200) };
  }
}

export function parseDriveFile(raw: unknown): DriveFile | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.trashed === true) return null;
  const id = typeof obj.id === 'string' ? obj.id : '';
  if (!id) return null;
  const name = typeof obj.name === 'string' ? obj.name : '';
  const mimeType = typeof obj.mimeType === 'string' ? obj.mimeType : 'application/octet-stream';
  const md5Checksum =
    typeof obj.md5Checksum === 'string' && obj.md5Checksum.trim() ? obj.md5Checksum.trim() : null;
  const modifiedTimeMs =
    typeof obj.modifiedTime === 'string' ? Date.parse(obj.modifiedTime) || 0 : 0;
  const rawSize = typeof obj.size === 'number' ? obj.size : Number(obj.size ?? 0);
  const size = Number.isFinite(rawSize) ? Math.max(0, Math.trunc(rawSize)) : 0;
  const parents = Array.isArray(obj.parents)
    ? obj.parents.filter((p): p is string => typeof p === 'string')
    : [];
  return { id, name, mimeType, md5Checksum, modifiedTimeMs, size, parents };
}
