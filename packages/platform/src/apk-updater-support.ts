import type { HttpTransport } from '@wa2port/engine';
import type { ApkReleaseCheckResult } from './contracts.js';
import { validateHttpUrl } from './http-policy.js';

export const DEFAULT_RELEASE_API_URL =
  'https://api.github.com/repos/codescv/wa2port/releases/latest';
export const DEFAULT_RELEASE_HTML_URL = 'https://github.com/codescv/wa2port/releases/latest';
export const MAX_RELEASE_JSON_BYTES = 2 * 1024 * 1024;
export const MAX_SHA256SUMS_BYTES = 256 * 1024;

const SEMVER_RE = /^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/;
const WA2PORT_APK_RE = /^wa2port-.*-release\.apk$/i;
const HEX64_RE = /^[0-9a-fA-F]{64}$/;

export interface SemanticVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly preRelease: string | null;
}

export interface ReleaseAsset {
  readonly name: string;
  readonly downloadUrl: string;
  readonly sizeBytes: number;
  readonly contentType: string;
}

export interface ReleaseInfo {
  readonly tagName: string;
  readonly version: string;
  readonly title: string;
  readonly body: string;
  readonly publishedAt: string | null;
  readonly htmlUrl: string;
  readonly apkAsset: ReleaseAsset | null;
  readonly sha256SumsAsset: ReleaseAsset | null;
  readonly isPreRelease: boolean;
}

export function parseSemanticVersion(text: string | null | undefined): SemanticVersion | null {
  if (!text) return null;
  let s = text.trim();
  if (s.startsWith('v') || s.startsWith('V')) s = s.slice(1);
  const plus = s.indexOf('+');
  if (plus >= 0) s = s.slice(0, plus);
  const m = SEMVER_RE.exec(s);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = m[3] ? Number(m[3]) : 0;
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const pre = m[4] || null;
  if (pre && pre.split('.').some((seg) => !seg)) return null;
  return { major, minor, patch, preRelease: pre };
}

export function compareSemanticVersion(a: SemanticVersion, b: SemanticVersion): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.preRelease === b.preRelease) return 0;
  if (a.preRelease === null) return 1;
  if (b.preRelease === null) return -1;
  const pa = a.preRelease.split('.');
  const pb = b.preRelease.split('.');
  const len = Math.min(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i]!;
    const y = pb[i]!;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const bx = BigInt(x);
      const by = BigInt(y);
      if (bx !== by) return bx < by ? -1 : 1;
    } else if (xNum) {
      return -1;
    } else if (yNum) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return pa.length - pb.length;
}

export function isNewerVersion(currentVersion: string, latestTag: string): boolean {
  const cur = parseSemanticVersion(currentVersion);
  const latest = parseSemanticVersion(latestTag);
  if (!cur || !latest) return false;
  return compareSemanticVersion(latest, cur) > 0;
}

/**
 * Exact port of `UpdateEndpointConfig.kt`:
 * - empty -> official GitHub Releases latest API
 * - ends with `/` -> proxy prefix prepended to both API and asset download URLs
 * - anything else -> full URL of a GitHub-compatible latest-release JSON (asset URLs used verbatim)
 */
export function resolveUpdateEndpoint(customUpdateUrl = ''): {
  apiUrl: string;
  isProxyPrefix: boolean;
  downloadUrl: (assetUrl: string) => string;
} {
  const trimmed = customUpdateUrl.trim();
  if (!trimmed) {
    return {
      apiUrl: DEFAULT_RELEASE_API_URL,
      isProxyPrefix: false,
      downloadUrl: (u) => u,
    };
  }
  validateHttpUrl(trimmed);
  const isProxyPrefix = trimmed.endsWith('/');
  return {
    apiUrl: isProxyPrefix ? `${trimmed}${DEFAULT_RELEASE_API_URL}` : trimmed,
    isProxyPrefix,
    downloadUrl: (assetUrl: string) =>
      isProxyPrefix && !assetUrl.startsWith(trimmed) ? `${trimmed}${assetUrl}` : assetUrl,
  };
}

/** Priority 1: `wa2port-*-release.apk`, 2: `app-release.apk`, 3: any `.apk` (case-insensitive). */
export function pickApkAsset(assets: readonly ReleaseAsset[]): ReleaseAsset | null {
  return (
    assets.find((a) => WA2PORT_APK_RE.test(a.name)) ??
    assets.find((a) => a.name.toLowerCase() === 'app-release.apk') ??
    assets.find((a) => a.name.toLowerCase().endsWith('.apk')) ??
    null
  );
}

export function parseReleaseJson(rawText: string): ReleaseInfo {
  let root: unknown;
  try {
    root = JSON.parse(rawText);
  } catch (e) {
    throw new Error(`Invalid release JSON: ${e instanceof Error ? e.message : String(e)}`);
  }

  let obj: Record<string, unknown> | null = null;
  if (Array.isArray(root)) {
    const releases = root.filter(
      (x): x is Record<string, unknown> =>
        Boolean(x) && typeof x === 'object' && !Array.isArray(x) && x.draft !== true,
    );
    obj = releases.find((r) => r.prerelease !== true) ?? releases[0] ?? null;
  } else if (root && typeof root === 'object') {
    obj = root as Record<string, unknown>;
  }
  if (!obj) throw new Error('Release JSON did not contain a release object');

  const tagName = typeof obj.tag_name === 'string' ? obj.tag_name.trim() : '';
  if (!tagName) throw new Error('Release JSON missing tag_name');

  const rawAssets = Array.isArray(obj.assets) ? obj.assets : [];
  const assets: ReleaseAsset[] = [];
  for (const item of rawAssets) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    const name = typeof a.name === 'string' ? a.name : '';
    const downloadUrl = typeof a.browser_download_url === 'string' ? a.browser_download_url : '';
    if (!name || !downloadUrl) continue;
    const sizeBytes = typeof a.size === 'number' && Number.isFinite(a.size) ? Math.trunc(a.size) : -1;
    const contentType = typeof a.content_type === 'string' ? a.content_type : '';
    assets.push({ name, downloadUrl, sizeBytes, contentType });
  }

  const version = tagName.replace(/^[vV]/, '');
  const title = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : tagName;
  const body = typeof obj.body === 'string' ? obj.body : '';
  const publishedAt = typeof obj.published_at === 'string' ? obj.published_at : null;
  const htmlUrl =
    typeof obj.html_url === 'string' && obj.html_url.trim()
      ? obj.html_url.trim()
      : DEFAULT_RELEASE_HTML_URL;

  const sha256SumsAsset =
    assets.find((a) => a.name.toLowerCase() === 'sha256sums.txt') ?? null;

  return {
    tagName,
    version,
    title,
    body,
    publishedAt,
    htmlUrl,
    apkAsset: pickApkAsset(assets),
    sha256SumsAsset,
    isPreRelease: obj.prerelease === true,
  };
}

/** Parses standard `sha256sum`-formatted `SHA256SUMS.txt` into `lowercaseBasename -> lowercaseHex64`. */
export function parseSha256Sums(rawText: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!m) continue;
    const hash = m[1]!.toLowerCase();
    const rest = m[2]!.trim();
    const slash = Math.max(rest.lastIndexOf('/'), rest.lastIndexOf('\\'));
    const basename = (slash >= 0 ? rest.slice(slash + 1) : rest).trim().toLowerCase();
    if (basename && HEX64_RE.test(hash)) {
      out.set(basename, hash);
    }
  }
  return out;
}

export async function checkLatestApkRelease(
  http: HttpTransport,
  currentVersion: string,
  customUpdateUrl = '',
): Promise<ApkReleaseCheckResult> {
  const endpoint = resolveUpdateEndpoint(customUpdateUrl);
  const resp = await http.send({
    method: 'GET',
    url: endpoint.apiUrl,
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': `wa2port-android/${currentVersion}`,
    },
    followRedirects: true,
    timeoutMs: 15_000,
    maxResponseBytes: MAX_RELEASE_JSON_BYTES,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`Release check failed (HTTP ${resp.status})`);
  }

  const parsed = parseReleaseJson(resp.bodyText);
  const apkUrl = parsed.apkAsset ? endpoint.downloadUrl(parsed.apkAsset.downloadUrl) : null;
  let expectedSha256: string | null = null;

  if (parsed.apkAsset && parsed.sha256SumsAsset) {
    try {
      const sumsUrl = endpoint.downloadUrl(parsed.sha256SumsAsset.downloadUrl);
      const sumsResp = await http.send({
        method: 'GET',
        url: sumsUrl,
        headers: {
          Accept: 'text/plain, */*',
          'User-Agent': `wa2port-android/${currentVersion}`,
        },
        followRedirects: true,
        timeoutMs: 15_000,
        maxResponseBytes: MAX_SHA256SUMS_BYTES,
      });
      if (sumsResp.status >= 200 && sumsResp.status < 300) {
        const map = parseSha256Sums(sumsResp.bodyText);
        expectedSha256 = map.get(parsed.apkAsset.name.toLowerCase()) ?? null;
      }
    } catch {
      // Optional sidecar — APK signature validation still enforces signing cert match natively.
    }
  }

  return {
    hasUpdate: isNewerVersion(currentVersion, parsed.tagName),
    currentVersion,
    latestVersion: parsed.version,
    releaseNotes: parsed.body,
    htmlUrl: parsed.htmlUrl,
    apkUrl,
    apkName: parsed.apkAsset?.name ?? null,
    apkSize: parsed.apkAsset?.sizeBytes ?? 0,
    expectedSha256,
  };
}
