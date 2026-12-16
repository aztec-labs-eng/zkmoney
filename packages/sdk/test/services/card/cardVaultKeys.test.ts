import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import {
  cardVaultResolver,
  vaultConstructorArgs,
  type CardVaultHandle,
} from "../../../src/services/card/cardVaultKeys"

const address = (n: bigint) => new AztecAddress(new Fr(n))

describe("Vault constructor arguments", () => {
  it("lists the token, the PCA, both registries and the rate cap, in the contract's order", () => {
    const constants = {
      token: address(1n),
      pca: address(2n),
      recordRegistry: address(3n),
      cosignerRegistry: address(4n),
      rateCap: 5n,
    }
    expect(vaultConstructorArgs(constants)).toEqual([
      constants.token,
      constants.pca,
      constants.recordRegistry,
      constants.cosignerRegistry,
      5n,
    ])
  })
})

describe("spend metadata of a batch", () => {
  const vault = { address: address(7n) } as CardVaultHandle
  const nullified = (owner: AztecAddress) =>
    ({ owner, creationTxHash: { toString: () => "0xtx" } } as never)

  it("sends a note of the user to the user's resolver", async () => {
    const mine = { masterNullifierHidingKey: "user" }
    const resolver = cardVaultResolver(vault, async () => mine as never)
    await expect(resolver(nullified(address(9n)))).resolves.toBe(mine)
  })

  it("refuses a note that is not the Vault's when the batch has no user resolver", async () => {
    const resolver = cardVaultResolver(vault, undefined)
    await expect(resolver(nullified(address(9n)))).rejects.toThrow()
  })
})
