/**
 * Tiny helper for the cancel/speed-up plan (U3).
 *
 * The wallet's local-prove cancel pipeline (R8/R11) communicates "user asked
 * to abort mid-prove" via a thrown `Error` whose `.name === "AbortError"`.
 * Any code path inside `withProvingScope` that wants to bail out early uses
 * this helper so the wallet's outer `sendTx` catch can recognize it via the
 * stable name and emit `terminal-state: cancelled-local` (kind: 'send').
 *
 * Re-exported from the SDK barrel for the prover/simulator (U4).
 */
export function makeAbortError(): Error {
  const e = new Error("AbortError")
  e.name = "AbortError"
  return e
}

/**
 * MARKED variant used by the cancel-orchestrator's pre-leaf gate (U2). Fires
 * inside `PaylinkService.claimPaylink` / `refundPaylink` between
 * `reconstructPaylinkContractAndConsumeNote` and leaf dispatch when the
 * caller-supplied `options.isCancelled()` returns true.
 *
 * Shares `.name === "AbortError"` with `makeAbortError` so the wallet's
 * outer-catch and existing duck-typed `name`-based catches still match.
 * The non-enumerable `__paylinkPreDispatch` marker is what lets U4's hook
 * distinguish "I caused this via `isCancelled` — I own terminalize" from
 * "wallet caused this via `cancelled-local` — orchestrator owns terminalize",
 * preventing a double-write race against the orchestrator.
 */
export function makePaylinkPreDispatchAbortError(): Error {
  const e = new Error("AbortError")
  e.name = "AbortError"
  Object.defineProperty(e, "__paylinkPreDispatch", {
    value: true,
    enumerable: false,
    writable: false,
    configurable: false,
  })
  return e
}

/** Type guard for the MARKED variant. Returns true iff `err` is an Error with
 *  the `__paylinkPreDispatch` marker set by `makePaylinkPreDispatchAbortError`. */
export function isPaylinkPreDispatchAbortError(err: unknown): boolean {
  return err instanceof Error && (err as { __paylinkPreDispatch?: boolean }).__paylinkPreDispatch === true
}
