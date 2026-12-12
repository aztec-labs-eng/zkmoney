import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"
import { VAULT_SOURCE } from "../../src/vault/vaultSource.js"
import { loadVaultArtifact } from "../../src/vault/loadVault.js"

// The artifact is a 5 MB JSON, slow to load on a busy host.
vi.setConfig({ testTimeout: 60_000 })

describe("card Vault artifact", () => {
  it("is the file its source pin names", () => {
    const bytes = readFileSync(new URL("../../src/vault/Vault.json", import.meta.url))
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(VAULT_SOURCE.sha256)
  })

  it("loads with the functions the wallet calls", async () => {
    const artifact = await loadVaultArtifact()
    const names = artifact.functions.map((f) => f.name)
    for (const name of [
      "constructor",
      "deposit",
      "add_card",
      "set_caps",
      "withdraw",
      "request_exit",
      "complete_exit",
      "change_owner",
      "recover_owner",
      "get_state",
      "get_config",
      "get_cards",
    ])
      expect(names).toContain(name)
  })

  it("takes the constructor arguments the address depends on", async () => {
    const artifact = await loadVaultArtifact()
    const init = artifact.functions.find((f) => f.name === "constructor")
    expect(init?.parameters.map((p) => p.name)).toEqual([
      "token",
      "card_config",
      "settlement_account",
      "rate_cap",
      "recovery_hash",
      "auth_key_hash",
      "caps_txn",
      "caps_day",
    ])
  })
})
