import { useSyncExternalStore } from 'react';

export type SetState<T> = (
  partial: Partial<T> | ((state: T) => Partial<T> | T),
  replace?: boolean,
) => void;

export type GetState<T> = () => T;
export type StoreListener<T> = (state: T, prevState: T) => void;

export interface StoreApi<T> {
  readonly getState: GetState<T>;
  readonly setState: SetState<T>;
  readonly subscribe: (listener: StoreListener<T>) => () => void;
}

export type UseBoundStore<T> = {
  (): T;
  <U>(selector: (state: T) => U): U;
} & StoreApi<T>;

/**
 * Lightweight Zustand-compatible reactive store built on React 19 `useSyncExternalStore`.
 * Keeps `@wa2port/ui` zero-extra-dependency while exposing identical `create((set, get) => ...)` ergonomics.
 */
export function createStore<T extends object>(
  initializer: (set: SetState<T>, get: GetState<T>) => T,
): UseBoundStore<T> {
  let state: T;
  const listeners = new Set<StoreListener<T>>();

  const getState: GetState<T> = () => state;

  const setState: SetState<T> = (partial, replace = false) => {
    const nextPartial = typeof partial === 'function' ? partial(state) : partial;
    if (Object.is(nextPartial, state)) return;
    const prev = state;
    state = replace ? (nextPartial as T) : Object.assign({}, state, nextPartial);
    for (const listener of listeners) {
      listener(state, prev);
    }
  };

  const subscribe = (listener: StoreListener<T>): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  state = initializer(setState, getState);

  function useBoundStore(): T;
  function useBoundStore<U>(selector: (state: T) => U): U;
  function useBoundStore<U>(selector?: (state: T) => U): T | U {
    const select = selector ?? ((s: T) => s as unknown as U);
    return useSyncExternalStore(
      (onStoreChange) => subscribe(() => onStoreChange()),
      () => select(state),
      () => select(state),
    );
  }

  return Object.assign(useBoundStore, { getState, setState, subscribe });
}
