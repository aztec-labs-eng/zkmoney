// @vitest-environment node
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import { Schnorr, SchnorrSignature } from "@aztec-labs/foundation/crypto/schnorr"
import { cardHashOf, cosignHash, deriveVaultSecrets, fakeVaultAddress, recoveryHash, signRecovery } from "../../src/card/cardKeys"

describe("card keys", () => {
  it("derives the same secrets from the same MSK and index, and other secrets for another index", async () => {
    const a = await deriveVaultSecrets(12345n, 0)
    expect(await deriveVaultSecrets(12345n, 0)).toEqual(a)
    const b = await deriveVaultSecrets(12345n, 1)
    expect(b.secret).not.toBe(a.secret)
    expect(b.recoverySecret).not.toBe(a.recoverySecret)
    expect((await deriveVaultSecrets(12346n, 0)).secret).not.toBe(a.secret)
    expect(a.recoverySecret.toString(16)).not.toBe(a.secret.slice(2))
  })

  it("matches the Card System's hashes (drift vectors from the Card System's core/record.ts)", async () => {
    expect(await cardHashOf("rain", "card_1")).toBe(
      9498055626075105235924527405772126151682226021881601717760258182191262975445n,
    )
    expect((await cosignHash({ vault: 1n, amount: 2n, recipient: 3n, nonce: 4n, expiresAt: 5n })).toBigInt()).toBe(
      7145846257027343761887993532946485616328178076676767009880706249719072133300n,
    )
    expect((await recoveryHash(1n, 2n, 3n)).toBigInt()).toBe(
      166041226191992953385258292213752008181223556636997282977472515779144379468n,
    )
  })

  it("signs a recovery that the recovery public key verifies", async () => {
    const k = await deriveVaultSecrets(777n, 0)
    const sig = await signRecovery(k.recoverySecret, 1n, 2n, 3n)
    const ok = await new Schnorr().verifySignature(
      await recoveryHash(1n, 2n, 3n),
      new Point(new Fr(k.recoveryKey.x), new Fr(k.recoveryKey.y), false),
      new SchnorrSignature(Buffer.concat([sig.s, sig.e])),
    )
    expect(ok).toBe(true)
    expect(BigInt(fakeVaultAddress(k.secret)) < Fr.MODULUS).toBe(true)
  })
})
