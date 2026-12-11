import { ed25519 } from "@noble/curves/ed25519"
import { hexToBytes } from "@noble/hashes/utils"
import { describe, expect, it } from "vitest"
import {
  CARD_SESSION_LABEL,
  cardAuthKey,
  cardAuthSeed,
  cardBindingDigest,
  deriveVaultSecret,
  signCardChallenge,
} from "../../src/card/cardCrypto.js"

describe("card crypto", () => {
  // Shared with the card services (zkmoney-card packages/core/test/binding.test.ts).
  it("matches the shared vectors of the card services", () => {
    expect(
      Buffer.from(cardBindingDigest("11".repeat(32), `0x${"22".repeat(20)}`)).toString("hex"),
    ).toBe("ea4270b3d574eead1b125f61f9cb4e30168b4f079c3d1dbb9c70460cbe3bfac4")
    expect(Buffer.from(cardAuthSeed(BigInt(`0x${"33".repeat(32)}`))).toString("hex")).toBe(
      "ba7a0dcfa6ca76d2859b16cb473e38b4cc9f17383cc9f1eff1318d6c9107d27b",
    )
  })

  it("signs a challenge that the card auth public key verifies", () => {
    const msk = 0x1234n
    const { seed, publicKey } = cardAuthKey(msk)
    const sig = signCardChallenge(seed, "abc")
    expect(
      ed25519.verify(
        hexToBytes(sig),
        new TextEncoder().encode(`${CARD_SESSION_LABEL}|abc`),
        hexToBytes(publicKey),
      ),
    ).toBe(true)
  })

  it("derives a different Vault secret per index, and the same one on every device", () => {
    const a = deriveVaultSecret(7n, 0)
    expect(deriveVaultSecret(7n, 0)).toEqual(a)
    expect(deriveVaultSecret(7n, 1).secretKey).not.toBe(a.secretKey)
    expect(a.salt).not.toBe(a.secretKey)
    expect(() => deriveVaultSecret(7n, -1)).toThrow(/natural/)
  })

  it("refuses a binding input of the wrong length", () => {
    expect(() => cardBindingDigest("11", "22".repeat(20))).toThrow(/32 bytes/)
  })
})
