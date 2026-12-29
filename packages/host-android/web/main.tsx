import { mountWa2App } from '@wa2port/ui';
import { Wa2PortOta, isNativePlatform } from '@wa2port/platform';

const el = document.getElementById('root');
if (el) {
  mountWa2App(el);
}

if (isNativePlatform()) {
  void Wa2PortOta.confirmBootHealthy().catch(() => {});
}
