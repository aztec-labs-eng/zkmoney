import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { describe, expect, it } from "vitest"
import { loadVaultArtifact, vaultOfAccount } from "../../src/card/vaultInstance"
import pin from "../../src/card/artifact/vault-Vault.pin.json"
import vectors from "./vectors.json"

describe("the pinned Vault artifact", () => {
  it("loads, and its class id is the pinned one", async () => {
    const { getContractClassFromArtifact } = await import("@aztec-labs/stdlib/contract")
    const artifact = await loadVaultArtifact()
    expect(artifact.name).toBe("Vault")
    const cls = await getContractClassFromArtifact(artifact)
    expect(cls.id.toString()).toBe(pin.contractClassId)
  })

  it("gives the Vault address of the Card System's vector from the MSK alone", async () => {
    const msk = Fr.fromString(vectors.msk)
    for (const v of vectors.vaults) {
      const { instance } = await vaultOfAccount(msk, v.index)
      expect(instance.address.toString()).toBe(v.address)
      expect(instance.deployer.isZero()).toBe(true)
    }
  })
})
