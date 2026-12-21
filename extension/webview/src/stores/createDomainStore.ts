import { useStore } from "zustand";
import { createStore, type StateCreator, type StoreApi } from "zustand/vanilla";

export type BoundDomainStore<T> = StoreApi<T> & {
  (): T;
  <U>(selector: (state: T) => U): U;
};

const identity = <T>(state: T): T => state;

/**
 * Client-only domain store wrapper over zustand/vanilla.
 * Binds `getInitialState` to `api.getState` so explicit startup hydration
 * (`hydrateWorkbenchStores()`) is visible to both client renders and static
 * markup tests without any import-time side effects.
 */
export function createDomainStore<T>(initializer: StateCreator<T>): BoundDomainStore<T> {
  const api = createStore<T>(initializer);
  const boundApi: StoreApi<T> = { ...api, getInitialState: api.getState };
  const useBoundStore = (<U = T>(selector?: (state: T) => U): U =>
    useStore(boundApi, selector ?? (identity as unknown as (state: T) => U))) as BoundDomainStore<T>;
  return Object.assign(useBoundStore, boundApi);
}
