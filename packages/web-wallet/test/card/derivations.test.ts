// @vitest-environment node
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { secp256k1 } from "@noble/curves/secp256k1"
import { describe, expect, it } from "vitest"
import { deriveVaultSecrets, idField } from "../../src/card/derivations"

const MSK = new Fr(123456789n)

describe("card derivations", () => {
  it("derives the same secrets from the same account secret and index", async () => {
    const a = await deriveVaultSecrets(MSK, 0)
    const b = await deriveVaultSecrets(MSK, 0)
    expect(a.vaultSecret.equals(b.vaultSecret)).toBe(true)
    expect(a.authKey.privateKey).toBe(b.authKey.privateKey)
  })

  it("gives each value its own label, so no value derives another", async () => {
    const s = await deriveVaultSecrets(MSK, 0)
    const all = [s.vaultSecret, s.vaultSalt, s.controllerSalt, s.cardSalt, s.recoverySecret].map(
      (f) => f.toString(),
    )
    expect(new Set(all).size).toBe(5)
  })

  it("changes every value with the Vault index and with the account secret", async () => {
    const [i0, i1, other] = await Promise.all([
      deriveVaultSecrets(MSK, 0),
      deriveVaultSecrets(MSK, 1),
      deriveVaultSecrets(new Fr(987654321n), 0),
    ])
    for (const x of [i1, other]) {
      expect(x.vaultSecret.equals(i0.vaultSecret)).toBe(false)
      expect(x.vaultSalt.equals(i0.vaultSalt)).toBe(false)
      expect(x.recoverySecret.equals(i0.recoverySecret)).toBe(false)
      expect(x.authKey.privateKey).not.toBe(i0.authKey.privateKey)
    }
  })

  it("stores poseidon2 of the auth key's 128-bit limbs and of the recovery secret", async () => {
    const s = await deriveVaultSecrets(MSK, 2)
    const point = secp256k1.ProjectivePoint.fromHex(`04${s.authKey.publicKey}`).toAffine()
    const mask = (1n << 128n) - 1n
    const limbs = [point.x >> 128n, point.x & mask, point.y >> 128n, point.y & mask]
    expect(s.authKey.limbs.map((l) => l.toBigInt())).toEqual(limbs)
    expect((await poseidon2Hash(s.authKey.limbs)).equals(s.authKey.hash)).toBe(true)
    expect((await poseidon2Hash([s.recoverySecret])).equals(s.recoveryHash)).toBe(true)
  })

  it("makes a valid secp256k1 key whose public key is x || y, as the Card API takes it", async () => {
    const { authKey } = await deriveVaultSecrets(MSK, 0)
    const pub = secp256k1.getPublicKey(authKey.privateKey, false)
    expect(Buffer.from(pub).toString("hex").slice(2)).toBe(authKey.publicKey)
    expect(authKey.publicKey).toMatch(/^[0-9a-f]{128}$/)
  })

  it("refuses an index outside 32 bits", async () => {
    await expect(deriveVaultSecrets(MSK, -1)).rejects.toMatchObject({ code: "card.notReady" })
    await expect(deriveVaultSecrets(MSK, 2 ** 32)).rejects.toMatchObject({ code: "card.notReady" })
  })

  it("matches the Card System's id field: first 31 bytes of sha256", () => {
    // sha256("a") = ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb
    expect(idField("a").toBigInt()).toBe(
      BigInt("0xca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48"),
    )
  })
})
