/**
 * oxide resolver-lib consumability + SIPA-resolution fixture parity — Node.
 *
 * Two facts: (1) `@oxide/resolver-lib` (`resolution.ts`) is consumable from
 * l1-bridge's Node test runtime — the import + invocation below IS the
 * workspace-graph smoke; (2) the consumed derivation reproduces the
 * `resolver_circuit` fixture byte-for-byte.
 *
 * NOTE: the pinned bytes are PROVISIONAL against this branch's vendored oxide
 * (594695e7) — a copy of the `valid()` fixture in
 * vendor/oxide/noir-projects/resolver_circuit/src/main.nr. If this suite fails
 * after an oxide bump, re-read that fixture rather than assuming a bug.
 */

import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { toBufferBE } from "@aztec/foundation/bigint-buffer"

import { MAX_NONCE } from "@oxide/oxide-lib/oxide_constants.gen.js"
import { computeSharedSecret, deriveRecoveryAddress } from "@oxide/resolver-lib/resolution.js"
import { computeRecipientHash } from "@oxide/oxide-lib/content_hash.js"
import { Secp256k1Point } from "@oxide/resolver-lib/secp256k1_point.js"

const FIXTURE = {
  day: 20000,
  nonce: 42,
  userPublicKey: new Secp256k1Point(
    0x88e2ddeb04657dbd0edadf9c1f98da3b3895faa1f00527934dd35d17542ffe9bn,
    0x1e7640d7737e24e36d208effb77e86affe670a9a497aa7fb52bf4e687a17fff4n,
  ),
  resolverPrivateKey: toBufferBE(
    0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdefn,
    32,
  ),
  userL2Address: 0x0ead00000000000000000000000000000000000000000000000000000000bee0n,
  expectedRecipientHash: 0x00bad08cfd16a87a055afdad9a391e990146b5b50fd279d125bc113570d2c724n,
  expectedRecoveryAddress: "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a",
} as const

describe("oxide resolver-lib consumability + fixture parity", () => {
  it("reproduces the resolver_circuit fixture recipientHash + recoveryAddress", () => {
    const sharedSecret = computeSharedSecret(
      FIXTURE.userPublicKey,
      FIXTURE.resolverPrivateKey,
      FIXTURE.day,
      FIXTURE.nonce,
    )

    const recipientHash = computeRecipientHash(
      sharedSecret,
      AztecAddress.fromBigIntUnsafe(FIXTURE.userL2Address),
    )
    expect(recipientHash.toBigInt()).toBe(FIXTURE.expectedRecipientHash)

    const recoveryAddress = deriveRecoveryAddress(FIXTURE.userPublicKey, sharedSecret)
    expect(recoveryAddress.toString()).toBe(FIXTURE.expectedRecoveryAddress)
  })

  it("rejects a nonce at MAX_NONCE, like the circuit", () => {
    expect(() =>
      computeSharedSecret(
        FIXTURE.userPublicKey,
        FIXTURE.resolverPrivateKey,
        FIXTURE.day,
        MAX_NONCE,
      ),
    ).toThrow("nonce out of range")
  })

  it("pins the recovery address byte-for-byte (a 1-nibble change would not match)", () => {
    const sharedSecret = computeSharedSecret(
      FIXTURE.userPublicKey,
      FIXTURE.resolverPrivateKey,
      FIXTURE.day,
      FIXTURE.nonce,
    )
    const recoveryAddress = deriveRecoveryAddress(FIXTURE.userPublicKey, sharedSecret)
    expect(recoveryAddress.toString()).not.toBe("0xfd9df8ea9d7350063da52e60e7e1b6d78449786b")
  })
})
