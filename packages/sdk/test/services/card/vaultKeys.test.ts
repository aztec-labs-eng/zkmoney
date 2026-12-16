import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { loadCardVaultArtifact } from "@obsidion/contracts"
import { describe, expect, it } from "vitest"
import {
  deriveVaultKeys,
  MAX_VAULT_INDEXES,
  vaultConstructorArgs,
  vaultInstance,
  type VaultConfig,
} from "../../../src/services/card/vaultKeys.js"

const MSK = new Fr(0x0123456789abcdef0123456789abcdefn)
const address = (n: bigint) => new AztecAddress(new Fr(n))
const CONFIG: VaultConfig = {
  token: address(0x1111n),
  pca: address(0x2222n),
  registry: address(0x3333n),
  unitsPerCent: 10n ** 16n,
}

// Vectors from the Card System repo's own code (`vaultKeysOf` and `vaultInstance` of packages/l2) for the
// same master secret and config. They change when the Vault artifact changes: regenerate them with the
// refresh of `src/artifacts/card/vault-Vault.json` (packages/contracts/scripts/refresh-card-vault.sh).
const KEY_VECTORS = [
  {
    index: 0,
    secret: "0x238f6d3305403af0196e57a9f75752ef002be88b18e4cf8d6d7277be0583ad3b",
    salt: "0x017a9096585464b50437f1eba7a18d9f2a2d61ba914bac48a9f33ea7c7d58529",
  },
  {
    index: 1,
    secret: "0x076e2fb0dd72e2848f4d6d91426f09860a40ff86d1db864cef06e72af8e498ed",
    salt: "0x0691ebc7bca44f6cf30a6264e8b55d1be50be93a678dee4d02b0bd46e9bd0a13",
  },
  {
    index: 5,
    secret: "0x0e3e7be723dc09305d809d662c35ff5bb55c5e4056a3820f11e9d4cc1ee3da39",
    salt: "0x20d9fdd7443b609e683a5a5343cd0652f9c03d2cbc5ba6037f138323c45e379d",
  },
]

describe("Vault keys", () => {
  it.each(KEY_VECTORS)("match the Card System's key derivation at index $index", async (v) => {
    const keys = await deriveVaultKeys(MSK, v.index)
    expect(keys.secretKey.toString()).toBe(v.secret)
    expect(keys.salt.toString()).toBe(v.salt)
  })

  it("derive the same keys each time and different keys for each index", async () => {
    const a = await deriveVaultKeys(MSK, 2)
    const b = await deriveVaultKeys(MSK, 2)
    const c = await deriveVaultKeys(MSK, 3)
    expect(a.publicKeys.npkMHash.equals(b.publicKeys.npkMHash)).toBe(true)
    expect(a.secretKey.equals(c.secretKey)).toBe(false)
    expect(a.salt.equals(c.salt)).toBe(false)
  })

  it("derive different keys for another account secret", async () => {
    const other = await deriveVaultKeys(new Fr(7n), 0)
    expect(other.secretKey.toString()).not.toBe(KEY_VECTORS[0]!.secret)
  })

  it("refuse an index outside the recovery range", async () => {
    await expect(deriveVaultKeys(MSK, -1)).rejects.toThrow(/index/)
    await expect(deriveVaultKeys(MSK, MAX_VAULT_INDEXES)).rejects.toThrow(/index/)
    await expect(deriveVaultKeys(MSK, 1.5)).rejects.toThrow(/index/)
  })

  it("hand the Card System the privacy keys of the same secret", async () => {
    const keys = await deriveVaultKeys(MSK, 0)
    expect(keys.privacyKeys.masterNullifierHidingSecretKey).toBeDefined()
    expect(keys.privacyKeys.masterIncomingViewingSecretKey).toBeDefined()
    expect(keys.privacyKeys.masterOutgoingViewingSecretKey).toBeDefined()
    expect(keys.privacyKeys.masterTaggingSecretKey).toBeDefined()
    expect(keys.privacyKeys.masterMessageSigningPublicKey.toString()).toMatch(/^0x/)
    expect(keys.privacyKeys.masterFallbackPublicKey.toString()).toMatch(/^0x/)
  })
})

describe("Vault address", () => {
  it("passes the config and the recovery key as the constructor's five arguments", async () => {
    const keys = await deriveVaultKeys(MSK, 0)
    const args = vaultConstructorArgs(CONFIG, keys.recovery.publicKey)
    expect(args.slice(0, 4)).toEqual([CONFIG.token, CONFIG.pca, CONFIG.registry, 10n ** 16n])
    expect(args[4]).toMatchObject({ enabled: true })
  })

  it("derives the recovery key as the Card System does", async () => {
    const keys = await deriveVaultKeys(MSK, 0)
    expect(keys.recovery.publicKey.x.toString(16)).toBe(
      "a0352d2610df473f0dc6afa90d1ca66d408a5009f9dd827ca149c9b2fb655526",
    )
  })

  it("matches the address that the Card System computes for the same artifact", async () => {
    const artifact = await loadCardVaultArtifact()
    const keys = await deriveVaultKeys(MSK, 0)
    const instance = await vaultInstance(artifact, CONFIG, keys)
    expect(instance.address.toString()).toBe(
      "0x11cb9d566c6f8b085ef1eb1a27f820caad856021efde646d1c7100a0a237e5b5",
    )
    const second = await vaultInstance(artifact, CONFIG, await deriveVaultKeys(MSK, 1))
    expect(second.address.toString()).toBe(
      "0x2e741c44539918c88e540ecdd229424b896ecb30e736fbbd91b1d72835809b27",
    )
  })

  it("changes with any field of the config", async () => {
    const artifact = await loadCardVaultArtifact()
    const keys = await deriveVaultKeys(MSK, 0)
    const base = await vaultInstance(artifact, CONFIG, keys)
    for (const config of [
      { ...CONFIG, token: address(9n) },
      { ...CONFIG, pca: address(9n) },
      { ...CONFIG, registry: address(9n) },
      { ...CONFIG, unitsPerCent: 1n },
    ]) {
      const other = await vaultInstance(artifact, config, keys)
      expect(other.address.equals(base.address)).toBe(false)
    }
  })
})
