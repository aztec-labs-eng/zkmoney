import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { deriveVaultSecrets, vaultKeysPayload } from "../src/vaultKeys"
import { baseToCents, cardKey, centsToBase, idField, txnKey } from "../src/fields"
import { PROVIDER_NO } from "../src/constants"

const MSK = new Fr(12345n)

describe("Vault key derivation", () => {
  it("derives the pinned secret, salt and recovery key for index 0", async () => {
    const v = await deriveVaultSecrets(MSK, 0)
    expect(v.secret.toString()).toBe(
      "0x08b0f0297d7c407f5a1ac897e3d09254e9b10f1511ae1d1bf489f9114830f882",
    )
    expect(v.salt.toString()).toBe(
      "0x23f50207d4eee261e30ce606f49d31915ed969489e35fb822d420f2eb2ef5664",
    )
    expect(v.recovery.pub).toEqual({
      x: "0x00e42a81a38bce82135e3436044cb2e807925d4d41e560837b9ef4cc619d8798",
      y: "0x243dfbaf94281e9fb502711af0c41142b51b267cfac2cb79ace9d6cd69031ada",
    })
  })

  it("gives each index and each account its own Vault", async () => {
    const [a, b, c] = await Promise.all([
      deriveVaultSecrets(MSK, 0),
      deriveVaultSecrets(MSK, 1),
      deriveVaultSecrets(new Fr(999n), 0),
    ])
    expect(new Set([a.secret.toString(), b.secret.toString(), c.secret.toString()]).size).toBe(3)
    expect(new Set([a.salt.toString(), b.salt.toString(), c.salt.toString()]).size).toBe(3)
  })

  it("lists the four privacy keys for the Card System and no signing key", async () => {
    const p = vaultKeysPayload(await deriveVaultSecrets(MSK, 0))
    expect(Object.keys(p).sort()).toEqual(["fsk", "ivsk", "mssk", "nhk", "ovsk", "tsk"])
  })
})

describe("field encodings", () => {
  it("hashes a provider ID as the notes say", async () => {
    expect((await idField("card_123")).toString()).toBe(
      "0x1e6a2f06785c8a02cf1fd3d6feb8e2755e8bb4706567c07f04da35258d0f2de5",
    )
    expect((await cardKey(PROVIDER_NO.sim, "card_123")).toString()).toBe(
      "0x1ba19701f5dbc8b1e5c4592c61560721a45a07e9e2f14b655b7510483c266c8a",
    )
    expect((await txnKey(PROVIDER_NO.sim, "card_123")).toString()).not.toBe(
      (await cardKey(PROVIDER_NO.sim, "card_123")).toString(),
    )
  })

  it("converts cents and base units", () => {
    expect(centsToBase(150n, 6)).toBe(1_500_000n)
    expect(baseToCents(1_559_999n, 6)).toBe(155n)
  })
})

describe("application and bind hashes", () => {
  it("changes when any committed field changes", async () => {
    const { applicationHash, bindHash } = await import("../src/fields")
    const a = await applicationHash("0x01", "a@b.co", "+5255123456", "v1")
    expect((await applicationHash("0x01", "a@b.co", "+5255123456", "v1")).equals(a)).toBe(true)
    expect((await applicationHash("0x02", "a@b.co", "+5255123456", "v1")).equals(a)).toBe(false)
    expect((await applicationHash("0x01", "a@b.co", "+5255123456", "v2")).equals(a)).toBe(false)
    const b = await bindHash({ x: "0x01", y: "0x02" }, "0x03")
    expect((await bindHash({ x: "0x01", y: "0x03" }, "0x03")).equals(b)).toBe(false)
  })
})
