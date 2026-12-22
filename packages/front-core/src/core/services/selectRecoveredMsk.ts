import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { PrfSlot } from "@obsidion/core/types"
import { WalletError } from "../../engine/errors"
import type { RecoveredCandidates } from "./resolveRecoveredMsk"

export async function selectRecoveredMsk(
  result: RecoveredCandidates,
  deriveAddress: (msk: Fr) => Promise<string>,
): Promise<Fr> {
  const { candidates, preferredSlot, candidateSource, expectedAddress } = result
  const order: PrfSlot[] = preferredSlot === "second" ? ["second", "first"] : ["first", "second"]

  if (candidateSource === "test") {
    for (const slot of order) {
      const cand = candidates[slot]
      if (cand) return cand
    }
    throw new WalletError("invariant", "Test recovery returned no MSK candidate")
  }

  if (!expectedAddress) {
    if (result.authenticatorType === "security-key") {
      for (const slot of order) {
        const cand = candidates[slot]
        if (cand) return cand
      }
      throw new WalletError(
        "account.noRecoveryCandidate",
        "Security-key recovery returned no MSK candidate",
      )
    }
    throw new WalletError("account.recoveryUnsynced")
  }
  const expected = expectedAddress.toLowerCase()
  for (const slot of order) {
    const cand = candidates[slot]
    if (!cand) continue
    const derived = (await deriveAddress(cand)).toLowerCase()
    if (derived === expected) return cand
  }
  throw new WalletError(
    "passkey.storedAddressMismatch",
    "Recovered key does not match the stored account address — refusing to bind a " +
      "wrong master key (this would land on an unreachable wallet).",
  )
}
