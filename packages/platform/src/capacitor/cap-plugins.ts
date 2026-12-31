import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type {
  Wa2AndroidUpdaterPlugin,
  Wa2FeedbackPlugin,
  Wa2NativePlugin,
  Wa2PortOtaPlugin,
} from '../contracts.js';

export interface CapFilesystemEntry {
  readonly name: string;
  readonly type: 'file' | 'directory';
  readonly size: number;
  readonly ctime: number;
  readonly mtime: number;
  readonly uri: string;
}

export interface CapFilesystemPlugin {
  readFile(options: {
    path: string;
    directory?: 'DATA';
    encoding?: 'utf8';
  }): Promise<{ data: string }>;
  writeFile(options: {
    path: string;
    data: string;
    directory?: 'DATA';
    encoding?: 'utf8';
    recursive?: boolean;
  }): Promise<{ uri: string }>;
  deleteFile(options: { path: string; directory?: 'DATA' }): Promise<void>;
  readdir(options: {
    path: string;
    directory?: 'DATA';
  }): Promise<{ files: readonly CapFilesystemEntry[] }>;
  stat(options: { path: string; directory?: 'DATA' }): Promise<CapFilesystemEntry>;
  getUri?(options: { path: string; directory?: 'DATA' }): Promise<{ uri: string }>;
  rename(options: {
    from: string;
    to: string;
    directory?: 'DATA';
    toDirectory?: 'DATA';
  }): Promise<void>;
  mkdir(options: { path: string; directory?: 'DATA'; recursive?: boolean }): Promise<void>;
}

export interface CapAppPlugin {
  addListener(
    eventName: 'appStateChange',
    cb: (state: { isActive: boolean }) => void,
  ): Promise<PluginListenerHandle>;
}

export const Wa2Native = registerPlugin<Wa2NativePlugin>('Wa2Native');
export const Wa2PortOta = registerPlugin<Wa2PortOtaPlugin>('Wa2PortOta');
export const Wa2AndroidUpdater = registerPlugin<Wa2AndroidUpdaterPlugin>('Wa2AndroidUpdater');
export const Wa2Feedback = registerPlugin<Wa2FeedbackPlugin>('Wa2Feedback');
export const CapFilesystem = registerPlugin<CapFilesystemPlugin>('Filesystem');
export const CapApp = registerPlugin<CapAppPlugin>('App');

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

export function getPlatformName(): 'android' | 'ios' | 'web' {
  const p = Capacitor.getPlatform();
  if (p === 'android' || p === 'ios') return p;
  return 'web';
}

export function convertFileSrc(filePath: string): string {
  return Capacitor.convertFileSrc(filePath);
}
