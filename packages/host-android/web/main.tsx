import {
  Wa2PortOta,
  createPlatformServices,
  isNativePlatform,
} from '@wa2port/platform';
import { mountWa2App } from '@wa2port/ui';

// Native builds NEVER register the PWA Service Worker; PlatformServices uses Capacitor plugins.
createPlatformServices();

const el = document.getElementById('root');
if (el) {
  mountWa2App(el, {
    onBootReady: () => {
      if (isNativePlatform()) {
        void Wa2PortOta.confirmBootHealthy().catch(() => {});
      }
    },
  });
}
