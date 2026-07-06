/**
 * App-Attest preimage parity: the mobile client replicates the two keccak
 * fingerprints the backend keeps un-exported (`sponsorRequestFingerprint`,
 * `deployCanonicalHash`). These pinned vectors are asserted here AND in the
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
import { deployCanonicalHash } from "../src/services/bundler/router.js"

const EXPECTED_SPONSOR_FINGERPRINT =
  "0x0f63d8034a723ba3b141ed26eda7ab966e268c9ee54150f8f0a03a1a03606fc9"
const EXPECTED_DEPLOY_CANONICAL_HASH =
  "0xaafae41182fdefb0af836c3b506e127c7f229f33360c66de1139f4b0316f09d8"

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

const FIXED_DEPLOY = {
  keyId: "test-key",
  bootstrap: "0x1111111111111111111111111111111111111111",
}

describe("App-Attest preimage parity (backend ↔ mobile client)", () => {
  it("sponsorRequestFingerprint matches the pinned vector", () => {
    expect(sponsorRequestFingerprint(FIXED_OP)).toBe(EXPECTED_SPONSOR_FINGERPRINT)
  })

  it("deployCanonicalHash matches the pinned vector", () => {
    expect(deployCanonicalHash(FIXED_DEPLOY)).toBe(EXPECTED_DEPLOY_CANONICAL_HASH)
  })
})
