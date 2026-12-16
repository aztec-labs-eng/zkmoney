// @vitest-environment node
import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import {
  DOMAIN_VAULT_SALT,
  DOMAIN_VAULT_SECRET,
  deriveVaultSeed,
} from "../../../src/engine/card/vaultKeys"

const ascii = (text: string): bigint => BigInt(`0x${Buffer.from(text).toString("hex")}`)

describe("Vault seed", () => {
  it("uses the domains that the contracts' client fixes, the ASCII of their names", () => {
    expect(DOMAIN_VAULT_SECRET).toBe(ascii("vault-secret"))
    expect(DOMAIN_VAULT_SALT).toBe(ascii("vault-salt"))
  })

  it("gives each index its own secret and salt, and the same ones on a second device", async () => {
    const msk = new Fr(0x1234567n)
    const first = await deriveVaultSeed(msk, 0)
    const again = await deriveVaultSeed(new Fr(0x1234567n), 0)
    const second = await deriveVaultSeed(msk, 1)
    expect(again.secret.equals(first.secret)).toBe(true)
    expect(again.salt.equals(first.salt)).toBe(true)
    expect(second.secret.equals(first.secret)).toBe(false)
    expect(first.secret.equals(first.salt)).toBe(false)
  })

  it("gives another account secret other Vaults", async () => {
    const mine = await deriveVaultSeed(new Fr(1n), 0)
    const theirs = await deriveVaultSeed(new Fr(2n), 0)
    expect(mine.secret.equals(theirs.secret)).toBe(false)
  })
})
