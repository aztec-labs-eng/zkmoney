/**
 * Mock AttestedLedger for tests that don't need real attested ledger functionality.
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
    buildPaylinkCapsuleData: async () => {
      const noteHashInner = Fr.random()
      const capsuleData = Array(16).fill(Fr.ZERO) as Fr[]
      capsuleData[0] = noteHashInner // unique per call (receipt nullifier key)
      return { capsuleData, noteHashInner }
    },
    buildTransferCapsule: async (args: { noteRandomness: Fr }) => {
      const capsuleData = Array(16).fill(Fr.ZERO) as Fr[]
      capsuleData[0] = Fr.random() // unique noteHashInner per transfer (receipt nullifier key)
      capsuleData[3] = args.noteRandomness
      return capsuleData
    },
    computeBalances: async () => ({
      balance: 0n,
      migratableBalance: 0n,
    }),
  } as unknown as AttestedLedger
}
