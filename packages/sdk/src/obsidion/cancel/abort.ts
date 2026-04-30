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
