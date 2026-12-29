import { describe, expect, it } from 'vitest';
import {
  ANDROID_GOOGLE_CLIENT_ID,
  CloudSyncEngine,
  DRIVE_FOLDER_MIME,
  GDriveAuthError,
  GoogleDriveClient,
  NativeGoogleOAuthManager,
  WebDavDriveClient,
  WebGisOAuthManager,
  computeCodeChallengeS256,
  createMockPlatformServices,
  deriveRedirectScheme,
  md5Hex,
  mergeLocksDocuments,
  mergeSystemDataJson,
  parseOAuthRedirectCallback,
  parseWebDavMultiStatus,
  type DriveApi,
  type DriveFile,
  type GisOAuth2Namespace,
} from '../index.js';

function createInMemoryDrive(): DriveApi & { files: Map<string, { meta: DriveFile; data: Uint8Array }> } {
  const files = new Map<string, { meta: DriveFile; data: Uint8Array }>();
  let nextId = 1;
  return {
    files,
    async findOrCreateFolder(name, parentId = null) {
      for (const { meta } of files.values()) {
        if (
          meta.mimeType === DRIVE_FOLDER_MIME &&
          meta.name === name &&
          (parentId ? meta.parents.includes(parentId) : meta.parents.length === 0)
        ) {
          return meta;
        }
      }
      const id = `dir-${nextId++}`;
      const meta: DriveFile = {
        id,
        name,
        mimeType: DRIVE_FOLDER_MIME,
        md5Checksum: null,
        modifiedTimeMs: Date.now(),
        size: 0,
        parents: parentId ? [parentId] : [],
      };
      files.set(id, { meta, data: new Uint8Array(0) });
      return meta;
    },
    async listChildren(folderId) {
      return [...files.values()]
        .map((v) => v.meta)
        .filter((m) => m.parents.includes(folderId));
    },
    async downloadFile(fileId) {
      const hit = files.get(fileId);
      if (!hit) throw new Error(`Not found: ${fileId}`);
      return new Uint8Array(hit.data);
    },
    async uploadFile(opts) {
      const id = opts.existingFileId || `file-${nextId++}`;
      const meta: DriveFile = {
        id,
        name: opts.name,
        mimeType: opts.mimeType,
        md5Checksum: md5Hex(opts.content),
        modifiedTimeMs: opts.modifiedTimeMs ?? Date.now(),
        size: opts.content.byteLength,
        parents: [opts.parentId],
      };
      files.set(id, { meta, data: new Uint8Array(opts.content) });
      return meta;
    },
    async deleteFile(fileId) {
      files.delete(fileId);
    },
  };
}

describe('cloud sync, MD5, OAuth, WebDAV, Drive, and 3-way engine', () => {
  it('matches RFC 1321 MD5 test vectors', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5Hex('a')).toBe('0cc175b9c0f1b6a831c399e269772661');
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(md5Hex('message digest')).toBe('f96b697d7cb7938d525a2f31aaf161d0');
    expect(md5Hex('abcdefghijklmnopqrstuvwxyz')).toBe('c3fcd3d76192e4007dfb496cca67e13b');
  });

  it('derives Android reverse-DNS scheme, computes PKCE S256, and verifies OAuth state', async () => {
    expect(deriveRedirectScheme(ANDROID_GOOGLE_CLIENT_ID)).toBe(
      'com.googleusercontent.apps.304560912778-cnl01d27bu8jrunpdf5rjfuj3blh9v9a',
    );
    // RFC 7636 Appendix B test vector
    expect(computeCodeChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
    expect(
      parseOAuthRedirectCallback('com.example:/oauth2redirect?state=abc&code=xyz', 'abc'),
    ).toEqual({ kind: 'success', code: 'xyz' });
    expect(
      parseOAuthRedirectCallback('com.example:/oauth2redirect?state=wrong&code=xyz', 'abc').kind,
    ).toBe('invalid_state');

    const plat = createMockPlatformServices();
    const mgr = new NativeGoogleOAuthManager({
      storage: {
        secureGet: (k) => plat.secureGet(k),
        secureSet: (k, v) => plat.secureSet(k, v),
        async openAuthSession(url) {
          const st = new URL(url).searchParams.get('state')!;
          return { callbackUrl: `com.googleusercontent.apps.304560912778-cnl01d27bu8jrunpdf5rjfuj3blh9v9a:/oauth2redirect?state=${st}&code=auth123` };
        },
      },
      http: {
        async send() {
          const text = JSON.stringify({
            access_token: 'mock-access-token-fresh',
            refresh_token: 'mock-refresh-token-1',
            expires_in: 3600,
          });
          return { status: 200, headers: {}, bodyBytes: new TextEncoder().encode(text), bodyText: text };
        },
      },
      defaultClientId: ANDROID_GOOGLE_CLIENT_ID,
      nowMs: () => 1_000_000,
    });
    const creds = await mgr.signIn();
    expect(creds.accessToken).toBe('mock-access-token-fresh');
    expect(creds.refreshToken).toBe('mock-refresh-token-1');
  });

  it('WebGisOAuthManager keeps tokens strictly in memory and falls back silent -> needs-signin on expiry', async () => {
    let now = 1_000_000;
    let promptsSeen: string[] = [];
    let silentShouldFail = false;

    const fakeGis: GisOAuth2Namespace = {
      initTokenClient(cfg) {
        return {
          requestAccessToken(override) {
            const p = override?.prompt ?? '';
            promptsSeen.push(p);
            if (p === '' && silentShouldFail) {
              cfg.callback({ error: 'interaction_required' });
            } else {
              cfg.callback({ access_token: `tok-${promptsSeen.length}`, expires_in: 120 });
            }
          },
        };
      },
    };

    const gis = new WebGisOAuthManager({
      getClientId: () => '304560912778-web.apps.googleusercontent.com',
      resolveGis: async () => fakeGis,
      nowMs: () => now,
    });

    const t1 = await gis.signInInteractive();
    expect(t1).toBe('tok-1');
    expect(gis.hasValidInMemoryToken()).toBe(true);
    expect(gis.getStatus()).toBe('signed-in');

    // Expire token: silent re-request succeeds first.
    now += 200_000;
    expect(gis.hasValidInMemoryToken()).toBe(false);
    const t2 = await gis.accessToken();
    expect(t2).toBe('tok-2');
    expect(promptsSeen).toEqual(['consent', '']);

    // Expire again with silent failure -> transitions to needs-signin.
    now += 200_000;
    silentShouldFail = true;
    await expect(gis.accessToken()).rejects.toThrow(GDriveAuthError);
    expect(gis.getStatus()).toBe('needs-signin');
    expect(gis.hasValidInMemoryToken()).toBe(false);
  });

  it('WebDAV parser rejects XXE/DOCTYPE and parses namespace-agnostic 207 Multi-Status', async () => {
    expect(() =>
      parseWebDavMultiStatus('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><multistatus/>', '/dav', ''),
    ).toThrow(/DTD\/ENTITY/);

    const xml = `<?xml version="1.0"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/dav/WA2Port%20Sync/saves/</D:href>
          <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
        </D:response>
        <D:response>
          <D:href>/dav/WA2Port%20Sync/saves/slot_01.json</D:href>
          <D:propstat>
            <D:prop>
              <D:getcontentlength>42</D:getcontentlength>
              <D:getetag>"d41d8cd98f00b204e9800998ecf8427e"</D:getetag>
              <D:getlastmodified>Tue, 29 Dec 2026 10:00:00 GMT</D:getlastmodified>
            </D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
      </D:multistatus>`;
    const children = parseWebDavMultiStatus(xml, '/dav', 'WA2Port Sync/saves');
    expect(children).toHaveLength(1);
    expect(children[0]!.name).toBe('slot_01.json');
    expect(children[0]!.md5Checksum).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(children[0]!.size).toBe(42);

    // WebDavDriveClient enforces followRedirects: false on every request.
    const followFlags: boolean[] = [];
    const client = new WebDavDriveClient({
      baseUrl: 'https://dav.example.com/root',
      username: 'u',
      password: 'secret-password',
      http: {
        async send(req) {
          followFlags.push(req.followRedirects === true);
          return { status: 207, headers: {}, bodyBytes: new Uint8Array(0), bodyText: '' };
        },
      },
    });
    await client.testConnection();
    expect(followFlags).toEqual([false]);
  });

  it('merges system.json (BitSet OR + union) and locks.json (5000ms rule) and protects locked slots in CloudSyncEngine', async () => {
    const sysA = JSON.stringify({ gflags: [0, 5], read: { s1001: 'AQ==' }, cgFlags: ['cg1'], bgmFlags: [3] });
    const sysB = JSON.stringify({ gflags: [2, 1], read: { s1001: 'Ag==' }, cgFlags: ['cg2'], bgmFlags: [5] });
    const merged = JSON.parse(mergeSystemDataJson(sysA, sysB)!);
    expect(merged.gflags[0]).toBe(2);
    expect(merged.gflags[1]).toBe(5);
    expect(merged.gflags[103]).toBe(1);
    expect(merged.gflags[105]).toBe(1);
    expect(merged.read.s1001).toBe('Aw=='); // 0x01 | 0x02 = 0x03
    expect(merged.cgFlags).toEqual(['cg1', 'cg2']);
    expect(merged.bgmFlags).toEqual([3, 5]);

    const lockMerged = mergeLocksDocuments(
      '{"version":1,"updatedAtMs":10000,"lockedSlots":[1]}',
      '{"version":1,"updatedAtMs":12000,"lockedSlots":[2]}',
      15000,
    )!;
    expect(lockMerged.merged.lockedSlots).toEqual([1, 2]); // < 5000ms -> union

    const plat = createMockPlatformServices();
    const drive = createInMemoryDrive();
    const engine = new CloudSyncEngine({ driveApi: drive, platform: plat, nowMs: () => 50_000 });

    await plat.writeTextFileAtomic('system.json', sysA);
    await plat.writeTextFileAtomic('saves/slot_01.json', JSON.stringify({ timestamp: 10_000, scene: '1001' }));
    await plat.writeTextFileAtomic('saves/slot_01.lock', '1');
    await plat.writeTextFileAtomic('saves/undo.json', JSON.stringify({ timestamp: 99_999, scene: '9999' }));

    const r1 = await engine.syncAll();
    expect(r1.uploaded).toBeGreaterThanOrEqual(2);
    expect(r1.pendingConflicts).toHaveLength(0);
    // undo.json must NEVER be uploaded.
    expect([...drive.files.values()].some((f) => f.meta.name === 'undo.json')).toBe(false);

    // Remote modifies slot_01 while local slot_01 is locked -> must surface LOCAL_LOCKED conflict!
    const remoteSlot = [...drive.files.values()].find((f) => f.meta.name === 'slot_01.json')!;
    await drive.uploadFile({
      parentId: remoteSlot.meta.parents[0]!,
      name: 'slot_01.json',
      mimeType: 'application/json',
      content: new TextEncoder().encode(JSON.stringify({ timestamp: 90_000, scene: '2001' })),
      existingFileId: remoteSlot.meta.id,
      modifiedTimeMs: 90_000,
    });

    const r2 = await engine.syncAll();
    expect(r2.pendingConflicts).toHaveLength(1);
    expect(r2.pendingConflicts[0]!.reason).toBe('LOCAL_LOCKED');

    // Resolving USE_CLOUD updates local and saves a backup under saves_conflicts/.
    await engine.resolveConflict(r2.pendingConflicts[0]!, 'USE_CLOUD');
    expect(JSON.parse((await plat.readTextFile('saves/slot_01.json'))!).scene).toBe('2001');
    expect((await plat.listFiles('saves_conflicts')).length).toBe(1);
  });

  it('GoogleDriveClient retries once on 401 and parses Drive metadata', async () => {
    let calls = 0;
    const drive = new GoogleDriveClient({
      tokenProvider: {
        async accessToken(stale) {
          return stale ? 'token-2' : 'token-1';
        },
      },
      http: {
        async send(req) {
          calls += 1;
          if (req.headers?.Authorization === 'Bearer token-1') {
            return { status: 401, headers: {}, bodyBytes: new Uint8Array(0), bodyText: '' };
          }
          const json = JSON.stringify({
            files: [{ id: 'f1', name: 'WA2Port Sync', mimeType: DRIVE_FOLDER_MIME }],
          });
          return { status: 200, headers: {}, bodyBytes: new TextEncoder().encode(json), bodyText: json };
        },
      },
    });
    const folder = await drive.findOrCreateFolder('WA2Port Sync');
    expect(folder.id).toBe('f1');
    expect(calls).toBe(2);
  });
});
