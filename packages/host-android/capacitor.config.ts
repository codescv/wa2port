import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.wa2port.android',
  appName: 'WA2Port',
  webDir: 'www',
  android: {
    allowMixedContent: false,
    minWebViewVersion: 91,
    // Disable Capacitor's unguarded ServiceWorkerController bridge so Service Workers
    // cannot bypass MainActivity's WebViewClient path guard.
    resolveServiceWorkerRequests: false,
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',
  },
  plugins: {
    // Disabled intentionally: all native HTTP goes through Wa2Native.httpRequest.
    CapacitorHttp: { enabled: false },
    SystemBars: { insetsHandling: 'disable' },
  },
};

export default config;
