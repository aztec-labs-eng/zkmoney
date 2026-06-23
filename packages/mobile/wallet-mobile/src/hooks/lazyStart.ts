// Shared lazy-start simulation primitives, consumed by the WITHDRAW
// (useWithdrawFlow) and PAYLINK (SendFundsLinkNative) speculative-prepare paths.
// The SEND path (usePaymentFlow) keeps its own local copies; a later mechanical
// PR may migrate it here. See DESIGN.md §3.7.
import { readTimingBenchFlag } from "@obsidion/sdk"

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

/**
 * Join the inputs that uniquely identify a speculative run, for single-flight
 * dedupe. Generalizes the SEND path's `sendFingerprint(tag, amount, token)`.
 */
export function fingerprint(...parts: string[]): string {
  return parts.join("|")
}

/** Bench-gated `[LazySim]` log; no-op unless EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH. */
export function lazyLog(msg: string): void {
  if (LAZY_TIMING_BENCH) console.log("[LazySim] " + msg)
}
