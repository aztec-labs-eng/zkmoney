// @vitest-environment node
import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import vectors from "../../fixtures/card/wallet.json"
import {
  cardHash,
  claimMessage,
  controllerCommitment,
  exitCommitment,
  profileCommitment,
  recoveryPublicKey,
  vaultSecrets,
  withdrawMessage,
} from "../../../src/engine/card/vaultKeys"

const fr = (hex: string) => Fr.fromHexString(hex)
const hex = (f: Fr) => f.toString()

describe("Vault keys against the shared vectors", () => {
  it("derives each secret of Vault 0 from the MSK", async () => {
    const s = await vaultSecrets(fr(vectors.msk), vectors.index)
    expect(hex(s.secretKey)).toBe(vectors.secrets.secretKey)
    expect(hex(s.deploySalt)).toBe(vectors.secrets.deploySalt)
    expect(hex(s.controllerSalt)).toBe(vectors.secrets.controllerSalt)
    expect(hex(s.profileSalt)).toBe(vectors.secrets.profileSalt)
    expect(hex(s.exitSalt)).toBe(vectors.secrets.exitSalt)
    expect(hex(new Fr(s.recoveryKey.toBigInt()))).toBe(vectors.secrets.recoveryKey)
  })

  it("derives the recovery public key", async () => {
    const s = await vaultSecrets(fr(vectors.msk), vectors.index)
    const key = await recoveryPublicKey(s)
    expect(hex(key.x)).toBe(vectors.secrets.recoveryPublicKey.x)
    expect(hex(key.y)).toBe(vectors.secrets.recoveryPublicKey.y)
  })

  it("gives another Vault index other secrets", async () => {
    const a = await vaultSecrets(fr(vectors.msk), 0)
    const b = await vaultSecrets(fr(vectors.msk), 1)
    expect(a.secretKey.equals(b.secretKey)).toBe(false)
    expect(a.deploySalt.equals(b.deploySalt)).toBe(false)
  })

  it("computes the controller commitment and the claim message", async () => {
    const s = await vaultSecrets(fr(vectors.msk), vectors.index)
    const controller = await controllerCommitment(fr(vectors.account), s.controllerSalt)
    expect(hex(controller)).toBe(vectors.controllerCommitment)
    expect(hex(await claimMessage(fr(vectors.vault), controller))).toBe(vectors.claimMessage)
  })

  it("computes the card hash and the profile commitment", async () => {
    expect(hex(await cardHash(vectors.profile.cards[0]!))).toBe(vectors.cardHash)
    const s = await vaultSecrets(fr(vectors.msk), vectors.index)
    const commitment = await profileCommitment(
      {
        perTxnCents: BigInt(vectors.profile.perTxnCents),
        perDayCents: BigInt(vectors.profile.perDayCents),
        cards: vectors.profile.cards,
      },
      s.profileSalt,
    )
    expect(hex(commitment)).toBe(vectors.profileCommitment)
  })

  it("computes the exit commitment and the withdraw message", async () => {
    const s = await vaultSecrets(fr(vectors.msk), vectors.index)
    const exit = await exitCommitment(5n * 10n ** 18n, new Fr(9n), s.exitSalt)
    expect(hex(exit)).toBe(vectors.exitCommitment)
    const msg = await withdrawMessage(
      fr(vectors.vault),
      fr(vectors.account),
      5n * 10n ** 18n,
      1_000_000n,
      new Fr(9n),
    )
    expect(hex(msg)).toBe(vectors.withdrawMessage)
  })
})
