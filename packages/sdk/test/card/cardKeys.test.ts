import { Schnorr, SchnorrSignature } from "@aztec-labs/foundation/crypto/schnorr"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import { describe, expect, it } from "vitest"
import {
  RAIN_L2_ENCODING_TAG,
  cardCommitment,
  cardRequestId,
  publicKeyOf,
  recoveryKey,
  sessionKey,
  sessionMessage,
  signSessionChallenge,
  vaultSecrets,
} from "../../src/card/cardKeys"
import vectors from "./vectors.json"

const msk = Fr.fromString(vectors.msk)

describe("card keys against the Card System vectors", () => {
  it.each(vectors.vaults)("derives the secrets of Vault $index", async (v) => {
    const { secretKey, salt } = await vaultSecrets(msk, v.index)
    expect(secretKey.toString()).toBe(v.secretKey)
    expect(salt.toString()).toBe(v.salt)
  })

  it("derives the recovery key and its public key", async () => {
    const key = await recoveryKey(msk)
    expect(key.toString()).toBe(vectors.recoveryKey)
    const pub = await publicKeyOf(key)
    expect([pub.x.toString(), pub.y.toString()]).toEqual([
      vectors.recoveryPub.x,
      vectors.recoveryPub.y,
    ])
  })

  it("derives the session key and its public key", async () => {
    const key = await sessionKey(msk)
    expect(key.toString()).toBe(vectors.sessionKey)
    const pub = await publicKeyOf(key)
    expect([pub.x.toString(), pub.y.toString()]).toEqual([
      vectors.sessionPub.x,
      vectors.sessionPub.y,
    ])
  })

  it("commits a card under the services' provider tag", async () => {
    const salt = Fr.fromString(vectors.vaults[0]!.salt)
    expect((await cardCommitment(vectors.cardId, salt)).toString()).toBe(
      vectors.cardCommitmentServicesTag1,
    )
  })

  it("commits a card under the l2 encoding's tag when asked", async () => {
    const salt = Fr.fromString(vectors.vaults[0]!.salt)
    const commitment = await cardCommitment(vectors.cardId, salt, RAIN_L2_ENCODING_TAG)
    expect(commitment.toString()).toBe(vectors.cardCommitmentL2AsciiRain)
    expect(vectors.cardCommitmentL2AsciiRain).not.toBe(vectors.cardCommitmentServicesTag1)
  })

  it("hashes the session challenge as the services do", async () => {
    expect((await sessionMessage(BigInt(vectors.sessionNonce))).toString()).toBe(
      vectors.sessionMessage,
    )
  })

  it("signs the session challenge so the Card API's Schnorr check passes", async () => {
    const key = await sessionKey(msk)
    const { s, e } = await signSessionChallenge(key, vectors.sessionNonce)
    expect(s).toMatch(/^[0-9a-f]{64}$/)
    expect(e).toMatch(/^[0-9a-f]{64}$/)
    const pub = new Point(
      Fr.fromString(vectors.sessionPub.x),
      Fr.fromString(vectors.sessionPub.y),
      false,
    )
    const signature = new SchnorrSignature(
      Buffer.concat([Buffer.from(s, "hex"), Buffer.from(e, "hex")]),
    )
    const message = Fr.fromString(vectors.sessionMessage)
    expect(await new Schnorr().verifySignature(message, pub, signature)).toBe(true)
  })

  it("makes the same card request id for the same MSK, Vault and generation", async () => {
    const id = await cardRequestId(msk, 0, 0)
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(await cardRequestId(msk, 0, 0)).toBe(id)
    expect(await cardRequestId(msk, 0, 1)).not.toBe(id)
    expect(await cardRequestId(msk, 1, 0)).not.toBe(id)
  })
})
