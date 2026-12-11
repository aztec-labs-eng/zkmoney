import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import { describe, expect, it } from "vitest"
import { publicKeyOf, vaultSecrets } from "../../src/card/cardKeys"
import { openFromManager, sealVaultKeys, vaultPrivacyKeys } from "../../src/card/vaultKeysSeal"
import vectors from "./vectors.json"

describe("sealed Vault keys", () => {
  it("opens with the Manager's key to the Vault's privacy keys", async () => {
    const manager = GrumpkinScalar.random()
    const { secretKey } = await vaultSecrets(Fr.fromString(vectors.msk), 0)
    const sealed = await sealVaultKeys(secretKey, await publicKeyOf(manager))
    expect(sealed.startsWith("v1.")).toBe(true)
    const opened = JSON.parse(new TextDecoder().decode(await openFromManager(sealed, manager)))
    expect(opened).toEqual(await vaultPrivacyKeys(secretKey))
    expect(Object.keys(opened)).toContain("masterNullifierHidingSecretKey")
  })

  it("does not open with another key, and never holds the Vault's secret key", async () => {
    const { secretKey } = await vaultSecrets(Fr.fromString(vectors.msk), 0)
    const sealed = await sealVaultKeys(secretKey, await publicKeyOf(GrumpkinScalar.random()))
    await expect(openFromManager(sealed, GrumpkinScalar.random())).rejects.toThrow()
    expect(JSON.stringify(await vaultPrivacyKeys(secretKey))).not.toContain(secretKey.toString())
  })
})
