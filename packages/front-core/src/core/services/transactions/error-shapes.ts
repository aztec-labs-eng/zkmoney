/**
 * Single source of truth for node error-shape matchers used by
 * `TxLifecycleService.startRace` (U7) to classify `provenReplacementTx.send()`
 * rejections.
 *
 * The captured wire shape comes from real-PXE (sandbox, U17) and testnet
 * (U18) runs — sandbox-vs-testnet divergence is treated as a known risk;
 * if shapes differ, both must match here. This file is the only place
 * that should hold the matcher logic so future captures can extend
 * without hunting through `TxLifecycleService`.
 *
 * R16: duplicate-nullifier rejections are the load-bearing classifier
 * trigger for the joint-state polling loop. False positives leak the
 * "race began" signal incorrectly; false negatives terminalize as
 * `submit-rejected-other` and miss the joint-state probe entirely.
 */

export type DuplicateNullifierMatcher = (err: unknown) => boolean

/**
 * Default matcher: regex over the error message. Catches both
 * sandbox + testnet shapes observed today (variants like
 * "Existing nullifier ... duplicates" and "duplicate nullifier" both
 * match). U17/U18 may capture a structured error shape (code/class)
 * that this regex would also accept, but extending to a code-based
 * match here is preferred over a wider regex.
 *
 * If a future Aztec release exposes a structured error type, prefer
 * matching on `(err as { code?: string }).code === "DUPLICATE_NULLIFIER"`
 * before falling back to the string regex.
 */
export const DEFAULT_DUPLICATE_NULLIFIER_MATCHER: DuplicateNullifierMatcher = (
  err,
) => {
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : ""
  return /duplicate.*nullifier|nullifier.*duplicate/i.test(msg)
}

/**
 * Sandbox-specific matcher pin. Captured in U17 (real-PXE
 * `cancel-race.test.ts`). Update with the actual error shape once that
 * test runs against a live sandbox; until then this falls through to
 * the default regex.
 */
export const SANDBOX_DUPLICATE_NULLIFIER_MATCHER: DuplicateNullifierMatcher =
  DEFAULT_DUPLICATE_NULLIFIER_MATCHER

/**
 * Testnet-specific matcher pin. Captured in U18
 * (`duplicate-nullifier-shape.testnet.test.ts`). Update with the actual
 * shape captured during the manual pre-merge gate.
 */
export const TESTNET_DUPLICATE_NULLIFIER_MATCHER: DuplicateNullifierMatcher =
  DEFAULT_DUPLICATE_NULLIFIER_MATCHER
