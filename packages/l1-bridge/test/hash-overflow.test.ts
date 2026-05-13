// Branch-coverage tests for the encoding helpers inside `src/hash.ts`. Each
// production hash function relies on `be32`, `u128Slot`, and address padding;
// the parity test fixture exercises the happy path. The tests here exercise the
// error branches so coverage stays above 80% once coverage gates land in Phase E.

import { describe, it, expect } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"

import {
  computeStealthTag,
  computeStealthRecipientHash,
  computeClaimContentHash,
  computeWithdrawContentHash,
  computeRegisterSignerContentHash,
} from "../src/hash.js"

const SAMPLE_RECIPIENT = AztecAddress.fromField(new Fr(1n))
const SAMPLE_PORTAL = "0x1111111111111111111111111111111111111111" as const
const SAMPLE_ADDR = "0x2222222222222222222222222222222222222222" as const

describe("hash.ts overflow / error branches", () => {
  it("computeStealthRecipientHash: negative chainId throws", () => {
    expect(() =>
      computeStealthRecipientHash(0n, SAMPLE_RECIPIENT, SAMPLE_PORTAL, -1n),
    ).toThrow(/non-negative/)
  })

  it("computeStealthRecipientHash: chainId overflowing 32 bytes throws", () => {
    const tooBig = 1n << 256n
    expect(() =>
      computeStealthRecipientHash(0n, SAMPLE_RECIPIENT, SAMPLE_PORTAL, tooBig),
    ).toThrow(/overflows 32 bytes/)
  })

  it("computeClaimContentHash: amount overflowing u128 throws", () => {
    const recipientHash =
      "0x0077adac31ebe52b0df629c303faf3c9d9f7db83ecc0a7efaa258456b370b675" as const
    expect(() => computeClaimContentHash(recipientHash, 1n << 128n)).toThrow(/overflows u128/)
  })

  it("computeWithdrawContentHash: amount overflowing u128 throws", () => {
    expect(() => computeWithdrawContentHash(SAMPLE_ADDR, 1n << 128n)).toThrow(/overflows u128/)
  })

  it("computeRegisterSignerContentHash: negative pubKey throws", () => {
    expect(() => computeRegisterSignerContentHash(SAMPLE_ADDR, -1n, 0n)).toThrow(/non-negative/)
  })

  it("computeStealthTag: reduces oversized sharedSecret via mod Fr", () => {
    // sharedSecret > Fr.MODULUS gets reduced — does NOT throw. Same input
    // mod Fr should produce the same tag, demonstrating the reduction path.
    const oversized = Fr.MODULUS + 7n
    const reduced = 7n
    expect(computeStealthTag(oversized, SAMPLE_RECIPIENT)).toBe(
      computeStealthTag(reduced, SAMPLE_RECIPIENT),
    )
  })
})
