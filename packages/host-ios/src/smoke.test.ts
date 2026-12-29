import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOST_IOS_BUNDLE_ID } from './index.js';

const EXPECTED_WA2_NATIVE_METHODS = [
  'importGameFolder',
  'getResourceRoot',
  'listResources',
  'setKeepAwake',
  'setOrientation',
  'setImmersive',
  'authSession',
  'secureGet',
  'secureSet',
  'secureRemove',
  'legacyExport',
  'markLegacyMigrated',
  'httpRequest',
  'downloadFile',
  'cancelDownload',
];

describe('@wa2port/host-ios config & Swift bridge parity', () => {
  it('configures WA2Port.xcconfig and Info.plist OAuth scheme for 2.0.0 / 200 / iOS 17.0+', () => {
    expect(HOST_IOS_BUNDLE_ID).toBe('com.wa2port.ios');
    const xc = readFileSync(resolve(import.meta.dirname, '../Config/WA2Port.xcconfig'), 'utf8');
    expect(xc).toContain('MARKETING_VERSION = 2.0.0');
    expect(xc).toContain('CURRENT_PROJECT_VERSION = 200');
    expect(xc).toContain('PRODUCT_BUNDLE_IDENTIFIER = com.wa2port.ios');
    expect(xc).toContain('IPHONEOS_DEPLOYMENT_TARGET = 17.0');
    expect(xc.trimEnd().endsWith('#include? "Signing.local.xcconfig"')).toBe(true);

    const plist = readFileSync(resolve(import.meta.dirname, '../Config/Info.plist'), 'utf8');
    expect(plist).toContain(
      'com.googleusercontent.apps.304560912778-avj1tcj585kv0sv7o7f282o3mnvhudc2',
    );
  });

  it('exposes exact 15 Wa2Native methods, 19 legacy Keychain keys, and no APK updater / ACAO:*', () => {
    const pluginSrc = readFileSync(
      resolve(import.meta.dirname, '../WA2Port/Bridge/Wa2NativePlugin.swift'),
      'utf8',
    );
    const blockMatch = /promiseMethods:\s*\[String\]\s*\{\s*\[([\s\S]*?)\]\s*\}/.exec(pluginSrc);
    expect(blockMatch).not.toBeNull();
    const methods = [...blockMatch![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(methods).toEqual(EXPECTED_WA2_NATIVE_METHODS);

    const migratorSrc = readFileSync(
      resolve(import.meta.dirname, '../WA2Port/Bridge/Wa2LegacyMigrator.swift'),
      'utf8',
    );
    expect(migratorSrc).toContain('com.wa2port.ios.ai');
    expect(migratorSrc).toContain('com.wa2port.ios.gdrive-sync');
    expect(migratorSrc).toContain('extraHeaders');
    expect(migratorSrc).toContain('ai_settings.json');
    expect(migratorSrc).toContain('ai_controller_prefs.json');
    expect(migratorSrc).toContain('wa2.aiTapToAnalyze');
    expect(migratorSrc).toContain('wa2.agentFeedbackEmail');

    const vcSrc = readFileSync(
      resolve(import.meta.dirname, '../WA2Port/Bridge/Wa2WebViewController.swift'),
      'utf8',
    );
    expect(vcSrc).not.toContain('Wa2AndroidUpdater');

    const schemeSrc = readFileSync(
      resolve(import.meta.dirname, '../WA2Port/Bridge/CapacitorSchemeHandler.swift'),
      'utf8',
    );
    const schemeCodeOnly = schemeSrc
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('//'))
      .join('\n');
    expect(schemeCodeOnly).not.toContain('Access-Control-Allow-Origin');
  });
});
