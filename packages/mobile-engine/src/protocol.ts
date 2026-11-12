/**
 * The bridge between the wallet page and the app that hosts it. Types only, with no imports: the
 * app sits outside the workspace and reads this file through a path in its tsconfig.
 */

/** Why something failed: a `WalletError` code, and debug text only a development build shows. */
export interface EngineFailure {
  code: string
  detail?: string
}

/** What the page reports about itself. It posts the whole value on every change. */
export interface EngineState {
  /** When the page was built, so a stale page bundled into the app shows. */
  build: string
  network: string
  wallet: "loading" | "ready" | "failed"
  /** Why the wallet did not start. The page keeps retrying. */
  failure?: EngineFailure
  /** Where the PXE keeps its data. "memory" is lost when the page closes. */
  store?: "opfs" | "memory"
  /** The page has shared memory, which bb.js needs to prove on several threads. */
  threads: boolean
  /** The rollup the wallet syncs. */
  rollupAddress?: string
}

/** Each request the app makes of the page, by method. Params and replies cross as JSON text. */
export interface EngineRequests {
  /** The newest block the node reports. */
  blockNumber: { params: null; result: number }
}

export type EngineMethod = keyof EngineRequests

export type EngineReply<M extends EngineMethod> =
  | { ok: true; value: EngineRequests[M]["result"] }
  | { ok: false; failure: EngineFailure }
