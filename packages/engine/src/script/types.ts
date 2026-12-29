export type Value =
  | { readonly type: 'i'; readonly v: number }
  | { readonly type: 'f'; readonly v: number }
  | { readonly type: 't'; readonly token: number }
  | { readonly type: 's'; readonly s: string }
  | { readonly type: 'g'; readonly index: number }
  | { readonly type: 'la'; readonly index: number }
  | { readonly type: 'lr'; readonly index: number; readonly elem: number };

export type WaitState =
  | { readonly type: 'com.wa2port.core.script.WaitState.Click' }
  | { readonly type: 'com.wa2port.core.script.WaitState.Frame' }
  | { readonly type: 'com.wa2port.core.script.WaitState.Until'; readonly untilMs: number; readonly skippable: boolean }
  | { readonly type: 'com.wa2port.core.script.WaitState.Choice' }
  | { readonly type: 'com.wa2port.core.script.WaitState.Movie'; readonly name: string }
  | { readonly type: 'com.wa2port.core.script.WaitState.Ended' };

export interface CallFrame {
  readonly script: string;
  readonly returnPc: number;
}

export interface SwitchFrame {
  readonly end: number;
}

export interface VmSnapshot {
  readonly script: string;
  readonly pc: number;
  readonly callStack: readonly CallFrame[];
  readonly switchStack: readonly SwitchFrame[];
  readonly globals: readonly Value[];
  readonly locals: Readonly<Record<number, Readonly<Record<number, Value>>>>;
  readonly wait: WaitState | null;
}
