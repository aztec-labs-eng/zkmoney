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
 * Default matcher: regex over the error message.
 *
 * Captured wire shapes (testnet, U18, 2026-05-01) — all three must match:
 *   1. "Invalid tx: Existing nullifier"
 *      (post-mine replay — original's tx_nullifier is on-chain when the
 *       replay is submitted; node rejects via the existing-nullifier check)
 *   2. "Nullifier conflict with existing tx 0x... Minimum required fee: N, got: M"
 *      (mempool replace-by-fee — replay arrives while original is still in
 *       the mempool; replace gate rejects when bumped priority < required)
 *   3. "duplicate nullifier" / "nullifier duplicate"
 *      (legacy / sandbox phrasing kept for back-compat across upstream
 *       versions and any future rewording)
 *
 * If a future Aztec release exposes a structured error type, prefer
 * matching on `(err as { code?: string }).code === "DUPLICATE_NULLIFIER"`
 * before falling back to the string regex.
 */
const DUPLICATE_NULLIFIER_MESSAGE_PATTERNS = [
  /duplicate.*nullifier/i,
  /nullifier.*duplicate/i,
  /existing\s+nullifier/i,
  /nullifier\s+conflict/i,
]

export const DEFAULT_DUPLICATE_NULLIFIER_MATCHER: DuplicateNullifierMatcher = (
  err,
) => {
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : ""
  return DUPLICATE_NULLIFIER_MESSAGE_PATTERNS.some((p) => p.test(msg))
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
