import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { describe, expect, it } from "vitest"
import { accountSpendMetadataResolvers } from "../../src/obsidion/alpha/account/spendMetadata.js"

describe("accountSpendMetadataResolvers", () => {
  it("resolves the owner's preimage and nullifier hiding key, and refuses another account", async () => {
    const secretKey = Fr.random()
    const completeAddress = await CompleteAddress.fromSecretKeyAndPartialAddress(
      secretKey,
      Fr.random(),
    )
    const { masterNullifierHidingSecretKey } = await deriveKeys(secretKey)
    const { spend, deposit } = await accountSpendMetadataResolvers(secretKey, completeAddress)
    const creationTxHash = TxHash.random()
    const note = { owner: completeAddress.address, creationTxHash }

    const spent = await spend(note as never)
    expect(spent.creationTxHash).toBe(creationTxHash)
    expect(spent.ownerAddressPreimage).toBe(completeAddress)
    expect(spent.masterNullifierHidingKey.equals(masterNullifierHidingSecretKey)).toBe(true)
    expect(
      (await deposit(completeAddress.address)).masterNullifierHidingKey.equals(
        masterNullifierHidingSecretKey,
      ),
    ).toBe(true)

    const other = await AztecAddress.random()
    await expect(spend({ ...note, owner: other } as never)).rejects.toThrow(/Owner mismatch/)
    await expect(deposit(other)).rejects.toThrow(/Recipient mismatch/)
  })
})
