import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  Wa2AndroidUpdaterPlugin,
  Wa2FeedbackPlugin,
  Wa2NativePlugin,
  Wa2PortOtaPlugin,
} from '../contracts.js';

export const Wa2Native = registerPlugin<Wa2NativePlugin>('Wa2Native');
export const Wa2PortOta = registerPlugin<Wa2PortOtaPlugin>('Wa2PortOta');
export const Wa2AndroidUpdater = registerPlugin<Wa2AndroidUpdaterPlugin>('Wa2AndroidUpdater');
export const Wa2Feedback = registerPlugin<Wa2FeedbackPlugin>('Wa2Feedback');

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

export function getPlatformName(): 'android' | 'ios' | 'web' {
  const p = Capacitor.getPlatform();
  if (p === 'android' || p === 'ios') return p;
  return 'web';
}
