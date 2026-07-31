/**
 * App-Attest preimage parity: the mobile client replicates the keccak fingerprint
 * the backend keeps un-exported (`sponsorRequestFingerprint`). The pinned vector is
 * asserted here AND in the front-core client test with the SAME fixed input, so a
 * change to either side's algorithm fails CI rather than on-device at the
 * App-Attest gate.
 *
 * This also cross-checks the two viem builds: the backend encodes with
 * @aztec/viem, the client with upstream viem.
 */

import { describe, expect, it } from "vitest"
import type { PackedUserOperation } from "@oxide/l1-contracts"

import { sponsorRequestFingerprint } from "../src/services/paymaster/router.js"

const EXPECTED_SPONSOR_FINGERPRINT =
  "0x0f63d8034a723ba3b141ed26eda7ab966e268c9ee54150f8f0a03a1a03606fc9"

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

describe("App-Attest preimage parity (backend ↔ mobile client)", () => {
  it("sponsorRequestFingerprint matches the pinned vector", () => {
    expect(sponsorRequestFingerprint(FIXED_OP)).toBe(EXPECTED_SPONSOR_FINGERPRINT)
  })
})
