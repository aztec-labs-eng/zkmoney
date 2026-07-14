/**
 * Tiny helper for the cancel/speed-up plan.
 *
 * The wallet's local-prove cancel pipeline communicates "user asked
 * to abort mid-prove" via a thrown `Error` whose `.name === "AbortError"`.
 * Any code path inside `withProvingScope` that wants to bail out early uses
 * this helper so the wallet's outer `sendTx` catch can recognize it via the
 * stable name and emit `terminal-state: cancelled-local` (kind: 'send').
 *
 * Re-exported from the SDK barrel for the prover/simulator.
 */
export function makeAbortError(): Error {
  const e = new Error("AbortError")
  e.name = "AbortError"
  return e
}

/**
 * MARKED variant used by the cancel-orchestrator's pre-leaf gate. Fires
 * inside `PaylinkService.claimPaylink` / `refundPaylink` between
 * `reconstructPaylinkContractAndConsumeNote` and leaf dispatch when the
 * caller-supplied `options.isCancelled()` returns true.
 *
 * Shares `.name === "AbortError"` with `makeAbortError` so the wallet's
 * outer-catch and existing duck-typed `name`-based catches still match.
 * The non-enumerable `__paylinkPreDispatch` marker is what lets the hook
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

/**
 * Pre-dispatch cancel gate, factored out of the 5 inline copies that previously
 * lived in `PaylinkService.{claimPaylink, refundPaylink, createPaylinkContract}`
 * and `TokenService.{sendToken, exitToL1Private}`. If the caller-supplied
 * `options.isCancelled()` returns `true`, throws the MARKED AbortError; any
 * other return value (including truthy non-booleans) is a no-op.
 *
 * Behavioral contract — must match the existing inline gates exactly:
 *
 * - Uses `=== true` strict equality, so a predicate returning `1`, `{}`, etc.
 *   does NOT trigger the throw. This is tighter than the inline gates'
 *   `if (options?.isCancelled?.())` truthy check, but every existing caller
 *   wires a boolean-returning predicate; the strict check gives wired-in
 *   predictability for future custom predicates.
 * - If `options` or `options.isCancelled` is undefined → no-op (optional
 *   chaining yields `undefined`, which fails the `=== true` check).
 * - If the predicate itself throws → the exception propagates unmodified
 *   (no try/catch wrap), matching the inline gates' default behavior.
 */
export function assertNotCancelled(options?: { isCancelled?: () => boolean }): void {
  if (options?.isCancelled?.() === true) {
    throw makePaylinkPreDispatchAbortError()
  }
}
