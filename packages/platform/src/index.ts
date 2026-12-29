import type { PlatformServices } from './contracts.js';
import { createCapacitorPlatformServices } from './capacitor/cap-platform.js';
import { isNativePlatform } from './capacitor/cap-plugins.js';
import { createWebPlatformServices, type WebPlatformOptions } from './web/web-platform.js';

export * from './contracts.js';
export * from './log-redactor.js';
export * from './http-policy.js';
export * from './sha256.js';
export * from './settings-store.js';
export * from './save-store.js';
export * from './legacy-migration.js';
export * from './apk-updater-support.js';
export * from './feedback-helper.js';

export * from './sync/md5.js';
export * from './sync/sync-models.js';
export * from './sync/oauth-manager.js';
export * from './sync/google-drive-client.js';
export * from './sync/webdav-client.js';
export * from './sync/cloud-sync-engine.js';
export * from './sync/cloud-sync-manager.js';

export * from './capacitor/cap-plugins.js';
export * from './capacitor/cap-http-transport.js';
export * from './capacitor/cap-resource-source.js';
export * from './capacitor/cap-platform.js';

export * from './web/web-app-storage.js';
export * from './web/fsa-resource-source.js';
export * from './web/filelist-source.js';
export * from './web/web-http-transport.js';
export * from './web/web-platform.js';

export * from './mock/mock-platform.js';

let activePlatformServices: PlatformServices | null = null;

export function setPlatformServices(services: PlatformServices): void {
  activePlatformServices = services;
}

export function getPlatformServices(): PlatformServices | null {
  return activePlatformServices;
}

export function createPlatformServices(webOpts?: WebPlatformOptions): PlatformServices {
  const services = isNativePlatform()
    ? createCapacitorPlatformServices()
    : createWebPlatformServices(webOpts);
  activePlatformServices = services;
  return services;
}
