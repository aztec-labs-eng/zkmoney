/**
 * App-Attest preimage parity: the mobile client replicates the two keccak
 * fingerprints the backend keeps un-exported (`sponsorRequestFingerprint`,
 * `bootstrapCanonicalHash`). These pinned vectors are asserted here AND in the
 * mobile client test (wallet-mobile/test/platform/accountService/
 * AccountServiceClient.test.ts) with the SAME fixed inputs, so a change to either
 * side's algorithm fails CI rather than on-device at the App-Attest gate.
 *
 * This also cross-checks the two viem builds: the backend encodes with
 * @aztec/viem, the client with upstream viem.
 */

import { describe, expect, it } from "vitest"
import type { PackedUserOperation } from "@oxide/l1-contracts"

import { sponsorRequestFingerprint } from "../src/services/paymaster/paymaster_service.js"
import { bootstrapCanonicalHash } from "../src/services/bundler/router.js"

const EXPECTED_SPONSOR_FINGERPRINT =
  "0x0f63d8034a723ba3b141ed26eda7ab966e268c9ee54150f8f0a03a1a03606fc9"
const EXPECTED_BOOTSTRAP_CANONICAL_HASH =
  "0x6e38639306ab52b8b21df7cab44b19887298e4758b27c453b8dcb5a333173351"

const FIXED_OP: PackedUserOperation = {
  sender: "0x1111111111111111111111111111111111111111",
  nonce: 7n,
  initCode: "0x",
  callData: "0xdeadbeef",
  accountGasLimits: `0x${"01".repeat(32)}`,
  preVerificationGas: 21000n,
  gasFees: `0x${"02".repeat(32)}`,
  paymasterAndData: "0x",
  signature: "0x",
}

const FIXED_BOOTSTRAP = {
  keyId: "test-key",
  bootstrap: "0x1111111111111111111111111111111111111111",
  r1Key: { qx: `0x${"22".repeat(32)}`, qy: `0x${"33".repeat(32)}` },
  metadata: "0x",
  upgradeSignature: `0x${"44".repeat(65)}`,
}

describe("App-Attest preimage parity (backend ↔ mobile client)", () => {
  it("sponsorRequestFingerprint matches the pinned vector", () => {
    expect(sponsorRequestFingerprint(FIXED_OP)).toBe(EXPECTED_SPONSOR_FINGERPRINT)
  })

  it("bootstrapCanonicalHash matches the pinned vector", () => {
    expect(bootstrapCanonicalHash(FIXED_BOOTSTRAP)).toBe(EXPECTED_BOOTSTRAP_CANONICAL_HASH)
  })
})
