// Shared lazy-start simulation primitives. The send, withdraw and paylink-create speculative-prepare
// flows consume these through the shared `useLazyPrepare` hook.
import { readTimingBenchFlag } from "@obsidion/sdk"
import { logger } from "src/utils/logger"

/**
 * Max time a speculative prepare holds the anchor pin while the confirm surface
 * is open. Past this, teardown releases it; a later Confirm starts a fresh
 * (warm) run. Within the 30–60s band the lazy-start design specifies.
 */
export const LAZY_PREPARE_TTL_MS = 45_000

export const LAZY_TIMING_BENCH = readTimingBenchFlag()

export type LazyPreparePhase = "speculative" | "confirmed"

export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

export function makeDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Join the inputs that uniquely identify a speculative run, for single-flight dedupe. */
export function fingerprint(...parts: string[]): string {
  return parts.join("|")
}

/** Bench-gated `[LazySim]` log; no-op unless the tx timing bench flag is set. */
export function lazyLog(msg: string): void {
  if (LAZY_TIMING_BENCH) logger.log("[LazySim] " + msg)
}
