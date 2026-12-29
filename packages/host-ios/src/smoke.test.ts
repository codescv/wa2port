import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOST_IOS_BUNDLE_ID } from './index.js';

describe('@wa2port/host-ios config', () => {
  it('configures WA2Port.xcconfig for 2.0.0 / 200 / iOS 17.0+', () => {
    expect(HOST_IOS_BUNDLE_ID).toBe('com.wa2port.ios');
    const xc = readFileSync(resolve(import.meta.dirname, '../Config/WA2Port.xcconfig'), 'utf8');
    expect(xc).toContain('MARKETING_VERSION = 2.0.0');
    expect(xc).toContain('CURRENT_PROJECT_VERSION = 200');
    expect(xc).toContain('PRODUCT_BUNDLE_IDENTIFIER = com.wa2port.ios');
    expect(xc).toContain('IPHONEOS_DEPLOYMENT_TARGET = 17.0');
    expect(xc.trimEnd().endsWith('#include? "Signing.local.xcconfig"')).toBe(true);
  });
});
