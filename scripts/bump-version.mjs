#!/usr/bin/env node
/**
 * Bumps the WA2Port semver version and native build number (Android versionCode /
 * iOS CURRENT_PROJECT_VERSION) in lockstep across the monorepo.
 *
 * Usage:
 *   node scripts/bump-version.mjs [explicitSemver]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function bumpPatch(version) {
  const parts = version.trim().split('.').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    throw new Error(`Invalid semver version: ${version}`);
  }
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

const rootPkgPath = resolve(rootDir, 'package.json');
const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));
const oldVersion = rootPkg.version;
const explicitVersion = process.argv[2];
const nextVersion = explicitVersion && !explicitVersion.startsWith('-') ? explicitVersion : bumpPatch(oldVersion);

const pkgPaths = [
  'package.json',
  'packages/engine/package.json',
  'packages/movie-wasm/package.json',
  'packages/platform/package.json',
  'packages/ui/package.json',
  'packages/host-web/package.json',
  'packages/host-android/package.json',
  'packages/host-ios/package.json',
];

for (const rel of pkgPaths) {
  const full = resolve(rootDir, rel);
  const pkg = JSON.parse(readFileSync(full, 'utf8'));
  pkg.version = nextVersion;
  writeFileSync(full, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
}

const gradlePath = resolve(rootDir, 'packages/host-android/android/app/build.gradle');
const gradle = readFileSync(gradlePath, 'utf8');
let nextVersionCode = 200;
const updatedGradle = gradle
  .replace(/versionCode\s+(\d+)/, (_m, code) => {
    nextVersionCode = Number(code) + 1;
    return `versionCode ${nextVersionCode}`;
  })
  .replace(/versionName\s+"[^"]+"/, `versionName "${nextVersion}"`);
writeFileSync(gradlePath, updatedGradle, 'utf8');

const iosXcconfigPath = resolve(rootDir, 'packages/host-ios/Config/WA2Port.xcconfig');
const iosXcconfig = readFileSync(iosXcconfigPath, 'utf8');
const updatedIosXcconfig = iosXcconfig
  .replace(/^MARKETING_VERSION\s*=\s*.*$/m, `MARKETING_VERSION = ${nextVersion}`)
  .replace(/^CURRENT_PROJECT_VERSION\s*=\s*.*$/m, `CURRENT_PROJECT_VERSION = ${nextVersionCode}`);
writeFileSync(iosXcconfigPath, updatedIosXcconfig, 'utf8');

const contractsPath = resolve(rootDir, 'packages/platform/src/contracts.ts');
const contracts = readFileSync(contractsPath, 'utf8');
writeFileSync(
  contractsPath,
  contracts
    .replace(/export const WA2_APP_VERSION = '[^']+';/, `export const WA2_APP_VERSION = '${nextVersion}';`)
    .replace(/export const WA2_BUILD_NUMBER = \d+;/, `export const WA2_BUILD_NUMBER = ${nextVersionCode};`),
  'utf8',
);

const swPath = resolve(rootDir, 'packages/host-web/public/sw.js');
const sw = readFileSync(swPath, 'utf8');
writeFileSync(
  swPath,
  sw.replace(/const CACHE_VERSION = '[^']+';/, `const CACHE_VERSION = '${nextVersion}';`),
  'utf8',
);

console.log(`[bump-version] ${oldVersion} -> ${nextVersion} (Android versionCode / iOS build ${nextVersionCode})`);
