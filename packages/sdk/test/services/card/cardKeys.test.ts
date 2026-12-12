import { readFileSync } from "node:fs"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Schnorr, SchnorrSignature } from "@aztec-labs/foundation/crypto/schnorr"
import { sha256 } from "@aztec-labs/foundation/crypto/sha256"
import { describe, expect, it } from "vitest"
import {
  cardKeyOf,
  cardRefOf,
  cardVaultKeysOf,
  exitIdOf,
} from "../../../src/services/card/cardKeys.js"
import { cardRequestText, signCardRequest } from "../../../src/services/card/cardSystemClient.js"
import { cardVaultOf } from "../../../src/services/card/CardVaultService.js"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"

// Written by the Card System's @zkmoney-card/vault-client (test/gen_vectors.ts). A mismatch means the wallet and the
// Card System derive different Vaults or card keys for one account.
const file = JSON.parse(readFileSync(new URL("./cardVectors.json", import.meta.url), "utf8"))

describe("card keys", () => {
  it("derives the Card System's vectors from the account secret", async () => {
    for (const vector of file.vectors) {
      const msk = Fr.fromString(vector.msk)
      const keys = await cardVaultKeysOf(msk, 0)
      expect(keys.vaultSecret.toString()).toBe(vector.vault0.vaultSecret)
      expect(keys.salt.toString()).toBe(vector.vault0.salt)
      expect(keys.ownerSecret.toString()).toBe(vector.vault0.ownerSecret)
      expect(keys.ownerHash.toString()).toBe(vector.vault0.ownerHash)
      const card = await cardKeyOf(msk)
      expect(card.publicKey.x.toString()).toBe(vector.cardKey.x)
      expect(card.keyHash.toString()).toBe(vector.cardKey.keyHash)
      expect((await exitIdOf(msk, 0)).toString()).toBe(vector.exitId0)
    }
    expect(cardRefOf(file.cardRef.cardId).toString()).toBe(file.cardRef.ref)
  })

  it("signs the request text that the Card System verifies", async () => {
    const [method, path, time, body] = file.requestText.input
    expect(cardRequestText(method, path, time, body)).toBe(file.requestText.text)
    const key = await cardKeyOf(Fr.fromString(file.vectors[0].msk))
    const headers = await signCardRequest(key, method, path, body, Number(time))
    const message = Fr.fromBufferReduce(sha256(Buffer.from(file.requestText.text, "utf8")))
    const signature = new SchnorrSignature(Buffer.from(headers["x-card-sig"], "hex"))
    expect(await new Schnorr().verifySignature(message, key.publicKey, signature)).toBe(true)
    expect(headers["x-card-key"]).toBe(`${file.vectors[0].cardKey.x}:${file.vectors[0].cardKey.y}`)
  })

  it("computes the Card System's Vault address for an account (same artifact, same config)", async () => {
    const { program } = file
    const cosigner = (await cardKeyOf(Fr.fromString(program.cosignerOfMsk))).publicKey
    const config = {
      cosigner,
      payer: AztecAddress.fromStringUnsafe(Fr.fromString(program.payer).toString()),
      settlement: AztecAddress.fromStringUnsafe(Fr.fromString(program.settlement).toString()),
      token: AztecAddress.fromStringUnsafe(Fr.fromString(program.token).toString()),
      dailyPayCap: BigInt(program.dailyPayCap),
    }
    for (const vector of file.vectors) {
      const msk = Fr.fromString(vector.msk)
      const card = await cardKeyOf(msk)
      const vault = await cardVaultOf(await cardVaultKeysOf(msk, 0), card.keyHash, config)
      expect(vault.instance.address.toString()).toBe(vector.vaultAddress)
    }
  })
})
