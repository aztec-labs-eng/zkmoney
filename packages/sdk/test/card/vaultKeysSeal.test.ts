import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { describe, expect, it } from "vitest"
import { vaultSecrets } from "../../src/card/cardKeys"
import { vaultInstance } from "../../src/card/vaultInstance"
import {
  openKeyBox,
  sealKeyBox,
  sealVaultKeys,
  vaultKeyPlaintext,
} from "../../src/card/vaultKeysSeal"
import vectors from "./vectors.json"

/** PKCS#8 prefix of an X25519 private key, as the Card System's `managerPrivateKeyFromRaw`. */
const PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex")

const managerKey = (rawHex: string) =>
  crypto.subtle.importKey(
    "pkcs8",
    Buffer.concat([PKCS8_PREFIX, Buffer.from(rawHex, "hex")]),
    { name: "X25519" },
    false,
    ["deriveBits"],
  )

describe("the Vault key box", () => {
  it("opens a box that the Card System's seal made", async () => {
    const { managerPrivateRaw, box, plaintext } = vectors.keybox
    expect(await openKeyBox(await managerKey(managerPrivateRaw), box)).toEqual(plaintext)
  })

  it("makes a box that opens to the Vault's keys, and holds no secret key", async () => {
    const { managerPrivateRaw, managerPublicRaw } = vectors.keybox
    const { secretKey, salt } = await vaultSecrets(Fr.fromString(vectors.msk), 0)
    const instance = await vaultInstance(secretKey, salt)
    const sealed = await sealVaultKeys(instance, secretKey, managerPublicRaw)
    const opened = await openKeyBox(await managerKey(managerPrivateRaw), sealed)
    expect(opened).toEqual(await vaultKeyPlaintext(instance, secretKey))
    expect(opened.address).toBe(vectors.vaults[0]!.address)
    expect(Object.keys(opened).sort()).toEqual(Object.keys(vectors.keybox.plaintext).sort())
    expect(JSON.stringify(opened)).not.toContain(secretKey.toString())
  })

  it("does not open for another Manager key", async () => {
    const sealed = await sealKeyBox(vectors.keybox.managerPublicRaw, vectors.keybox.plaintext)
    await expect(openKeyBox(await managerKey("09".repeat(32)), sealed)).rejects.toThrow()
  })

  it("refuses a Manager key that is not 32 bytes of hex", async () => {
    await expect(sealKeyBox("abcd", vectors.keybox.plaintext)).rejects.toThrow("32 bytes")
  })
})
