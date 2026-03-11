/**
 * Mock AttestedLedger for paylink tests that don't need real attested ledger functionality.
 *
 * The on-chain token contract reads the capsule but does NOT validate its contents
 * (no P256 signature verification). So we can return all-zero capsule data and
 * the transactions will succeed.
 */

import { Fr } from "@aztec/aztec.js/fields"
import type { AttestedLedger } from "../../src/attestedLedger/attestedLedger.js"

export function createMockAttestedLedger(): AttestedLedger {
  return {
    resolveEscrowNote: async () => ({
      escrowAnchorHash: Fr.ZERO,
      amount: 0n,
    }),
    buildPaylinkCapsuleData: async () => ({
      capsuleData: Array(16).fill(Fr.ZERO) as Fr[],
      noteHashInner: Fr.random(),
    }),
  } as unknown as AttestedLedger
}
