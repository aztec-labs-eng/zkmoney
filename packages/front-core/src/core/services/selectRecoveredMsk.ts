import { Fr } from "@aztec/aztec.js/fields"
import type { PrfSlot } from "@obsidion/core/types"
import type { RecoverPasskeyResult } from "@obsidion/sdk"

/** A candidate address derivation, tagged with whatever provenance the caller needs back. */
export interface MskDeriver {
  derive: (msk: Fr) => Promise<string>
}

/**
 * R10 verify-before-commit selection across an ordered deriver list. Given a
 * dual-slot recovery result and one derivation per supported account generation
 * (ordered canonical-first), return the MSK to commit plus WHICH deriver
 * matched, or throw — FAIL CLOSED — if no candidate can be safely committed.
 *
 * - `"test"`: commit the single minted candidate, attributed to the first
 *   (canonical) deriver. No provider ambiguity, no synced address to verify.
 * - `"webauthn"` (all production recovery): for each candidate slot (preferred
 *   first), derive with each deriver in order and require an exact match
 *   against the stored `expectedAddress`. A frozen-generation deriver matching
 *   means a genuine older-era owner is restoring; the caller decides what that
 *   implies. Fail closed when `expectedAddress` is absent (record not yet
 *   synced) or nothing matches — committing an unverified MSK could land on an
 *   unreachable wallet (the P0 hazard).
 *
 * Every `derive` MUST be pure and side-effect-free, using the same inputs as
 * that generation's account creation, so recover-time and create-time
 * addresses are comparable.
 */
export async function selectRecoveredMskFrom<D extends MskDeriver>(
  result: RecoverPasskeyResult,
  derivers: readonly D[],
): Promise<{ secretKey: Fr; matched: D }> {
  if (derivers.length === 0) throw new Error("selectRecoveredMskFrom: empty deriver list")
  const { candidates, preferredSlot, candidateSource, expectedAddress } = result
  const order: PrfSlot[] = preferredSlot === "second" ? ["second", "first"] : ["first", "second"]

  if (candidateSource === "test") {
    for (const slot of order) {
      const cand = candidates[slot]
      if (cand) return { secretKey: cand, matched: derivers[0] }
    }
    throw new Error("Test recovery returned no MSK candidate")
  }

  // "webauthn" — an address match is mandatory WHENEVER an expected address is
  // available (both authenticator types). The one exception is a SECURITY-KEY
  // recover with NO available address: a hardware key has a single deterministic,
  // cross-device-stable slot (no wrong-slot ambiguity), so it commits the
  // preferred-slot candidate under the explicit "open the wallet this key roots"
  // semantic — attributed to the first (canonical) deriver, since without an
  // address there is nothing to place it in an older generation. (The
  // orchestrator guards this path so it only runs when the device has no current
  // wallet — `commitSecret` overwrites the single MSK slot.) A PLATFORM recover
  // still fails closed without an address.
  if (!expectedAddress) {
    if (result.authenticatorType === "security-key") {
      for (const slot of order) {
        const cand = candidates[slot]
        if (cand) return { secretKey: cand, matched: derivers[0] }
      }
      throw new Error("Security-key recovery returned no MSK candidate")
    }
    throw new Error(
      "Cannot verify the recovered wallet: no stored account address (the recovery " +
        "record has not synced to this device yet). Retry once iCloud sync completes, " +
        "or recover on the original device.",
    )
  }
  const expected = expectedAddress.toLowerCase()
  // Slot-major: the preferred slot is fully tried (every generation) before the
  // other slot, preserving the single-generation slot preference; deriver order
  // breaks ties within a slot.
  for (const slot of order) {
    const cand = candidates[slot]
    if (!cand) continue
    for (const deriver of derivers) {
      const derived = (await deriver.derive(cand)).toLowerCase()
      if (derived === expected) return { secretKey: cand, matched: deriver }
    }
  }
  throw new Error(
    "Recovered key does not match the stored account address — refusing to bind a " +
      "wrong master key (this would land on an unreachable wallet).",
  )
}

/**
 * Single-generation selection: today's canonical-only behavior, byte-identical
 * semantics and error messages. Callers that support restoring an older
 * generation use `selectRecoveredMskFrom` and read the matched provenance.
 */
export async function selectRecoveredMsk(
  result: RecoverPasskeyResult,
  deriveAddress: (msk: Fr) => Promise<string>,
): Promise<Fr> {
  return (await selectRecoveredMskFrom(result, [{ derive: deriveAddress }])).secretKey
}
