import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { describe, expect, it } from "vitest"
import { authKeyHash } from "../../src/card/cardAuth.js"
import { CARD_KEY_SEPARATORS, deriveCardKeys, MAX_VAULT_INDEXES } from "../../src/card/cardKeys.js"

const MSK = new Fr(0x1234567890abcdefn)

describe("card key derivation", () => {
  it("freezes the domain separators", () => {
    expect(CARD_KEY_SEPARATORS).toEqual({
      vaultSecret: 0x4356534b, // "CVSK"
      vaultSalt: 0x4356534c, // "CVSL"
      recoverySecret: 0x43565253, // "CVRS"
      authKey: 0x4356414b, // "CVAK"
      cardHashSalt: 0x43564853, // "CVHS"
    })
  })

  it("derives the same keys from the same MSK and index", async () => {
    const a = await deriveCardKeys(MSK, 0)
    const b = await deriveCardKeys(MSK, 0)
    expect(b.vaultSecretKey.toString()).toBe(a.vaultSecretKey.toString())
    expect(b.authPublicKey).toBe(a.authPublicKey)
  })

  it("pins the outputs for a fixed MSK", async () => {
    const k = await deriveCardKeys(MSK, 0)
    expect({
      vaultSecretKey: k.vaultSecretKey.toString(),
      vaultSalt: k.vaultSalt.toString(),
      recoverySecret: k.recoverySecret.toString(),
      recoveryHash: k.recoveryHash.toString(),
      authPublicKey: k.authPublicKey,
      authKeyHash: k.authKeyHash.toString(),
      cardHashSalt: k.cardHashSalt.toString(),
    }).toEqual({
      authKeyHash: "0x0028e6669dd3499796fd613e83c8b3ef5ecaf0efcae026ea424ba0d23b0d76fa",
      authPublicKey:
        "04046ee7827495590974e542d5d7bf8aef4446b6639762969f9240afaefe80b5e8ca9566c4e0acdcb28d544c58afe607a64ebc499f11a6f63f9dd28dcfacb86c67",
      cardHashSalt: "0x2dd0b3d63dac37cbdfc6289d4d7bed5f03905c4cf9235d436cd273143109a6cf",
      recoveryHash: "0x0eea5f0bd769670c4a2de948addc6540c61f3f761234398e56540c9b48ee9eb5",
      recoverySecret: "0x03adae467c2240075507d890b052ed0ae24c42b38fefd1ce5c792b15e981c22b",
      vaultSalt: "0x1164414c1fe626b2112283fffa8ec3db13dcf9d39614fa0c7ae1e55bea624828",
      vaultSecretKey: "0x07cc7eed07ed5940df82adc0c11a542967f3c1a91c6618684b1767181f9dc0d7",
    })
  })

  it("makes the Vault's recovery hash from the recovery secret", async () => {
    const k = await deriveCardKeys(MSK, 3)
    expect(k.recoveryHash.toString()).toBe((await poseidon2Hash([k.recoverySecret])).toString())
  })

  it("makes the Vault's auth key hash from the account ID", async () => {
    const k = await deriveCardKeys(MSK, 1)
    expect(k.authKeyHash.toBigInt()).toBe(BigInt(authKeyHash(k.authPublicKey)))
  })

  it("separates each key, each index and each MSK", async () => {
    const k0 = await deriveCardKeys(MSK, 0)
    const k1 = await deriveCardKeys(MSK, 1)
    const other = await deriveCardKeys(new Fr(7), 0)
    const own = [k0.vaultSecretKey, k0.vaultSalt, k0.recoverySecret, k0.cardHashSalt].map(String)
    expect(new Set(own).size).toBe(own.length)
    expect(k1.vaultSecretKey.toString()).not.toBe(k0.vaultSecretKey.toString())
    expect(other.vaultSecretKey.toString()).not.toBe(k0.vaultSecretKey.toString())
    expect(other.authPublicKey).not.toBe(k0.authPublicKey)
  })

  it("refuses an index past the scan range", async () => {
    await expect(deriveCardKeys(MSK, MAX_VAULT_INDEXES)).rejects.toThrow(/Vault index/)
    await expect(deriveCardKeys(MSK, -1)).rejects.toThrow(/Vault index/)
  })
})
