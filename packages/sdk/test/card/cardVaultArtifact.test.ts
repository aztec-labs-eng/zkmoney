/**
 * Checks the wallet's Vault layer against the compiled Vault of the card repo. It reads the artifact from
 * `CARD_VAULT_ARTIFACT`, or from the card repo's `contracts/target`, and skips when neither exists.
 */
import { existsSync, readFileSync } from "node:fs"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { describe, expect, it } from "vitest"
import { deriveCardVault, loadCardVaultArtifact } from "../../src/card/cardVault.js"

const path =
  process.env.CARD_VAULT_ARTIFACT ??
  "/data/worktrees/zkmoney-card/c4-signer-2/contracts/target/vault-Vault.json"
const present = existsSync(path)

/** The functions the wallet calls, with the number of arguments it passes (`cardVaultService.ts`). */
const CALLS: Record<string, number> = {
  constructor: 9,
  claim: 5,
  add_card: 7,
  end_card: 7,
  set_caps: 2,
  set_controller: 6,
  request_exit: 1,
  complete_exit: 1,
  withdraw: 6,
  repay: 2,
}
const STORAGE = ["control", "caps", "images", "purse", "cards", "txns"]

describe.skipIf(!present)("the compiled Vault", () => {
  const artifact = loadCardVaultArtifact(present ? JSON.parse(readFileSync(path, "utf8")) : {})
  const config = {
    artifact,
    token: new AztecAddress(new Fr(11n)),
    settlement: new AztecAddress(new Fr(12n)),
    signerRegistry: new AztecAddress(new Fr(13n)),
    cosignerKeyHash: new Fr(14n),
    signerImage: new Fr(15n),
    caps: { txn: 100n, day: 500n },
  }
  const msk = new Fr(0x1234n)

  it("has each function the wallet calls, with the arguments it passes", () => {
    // Fails if the contract changes a signature and the wallet's call would send the wrong arguments.
    for (const [name, count] of Object.entries(CALLS)) {
      const fn = artifact.functions.find((f) => f.name === name)
      expect(fn, name).toBeDefined()
      expect(fn!.parameters.length, name).toBe(count)
    }
  })

  it("keeps the notes the wallet reads in storage", () => {
    for (const name of STORAGE) expect(artifact.storageLayout[name]?.slot, name).toBeDefined()
  })

  it("derives the same Vault address for the same secret and index", async () => {
    const a = await deriveCardVault(msk, 0, config)
    const b = await deriveCardVault(msk, 0, config)
    const other = await deriveCardVault(msk, 1, config)
    expect(a.address.equals(b.address)).toBe(true)
    expect(a.address.equals(other.address)).toBe(false)
    expect(a.instance.deployer.equals(AztecAddress.ZERO)).toBe(true)
  })

  it("changes the address when the Vault's public settings change", async () => {
    const a = await deriveCardVault(msk, 0, config)
    const b = await deriveCardVault(msk, 0, { ...config, caps: { txn: 101n, day: 500n } })
    expect(a.address.equals(b.address)).toBe(false)
  })

  it("deploys to the address the wallet derived", async () => {
    // Fails if the deploy path (universal deploy, salt, keys) computes another address than `deriveCardVault`.
    const vault = await deriveCardVault(msk, 0, config)
    const deploy = Contract.deploy({} as Wallet, artifact, vault.constructorArgs, "constructor", {
      salt: vault.instance.salt,
      publicKeys: vault.publicKeys,
      universalDeploy: true,
    })
    expect((await deploy.getInstance()).address.equals(vault.address)).toBe(true)
  })
})
