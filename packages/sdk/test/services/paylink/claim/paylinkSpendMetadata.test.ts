import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { computeContractAddressFromInstance } from "@aztec-labs/stdlib/contract"
import { deriveMasterNullifierHidingSecretKey } from "@aztec-labs/stdlib/keys"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { deriveDeterministicPaylinkKeys } from "../../../../src/services/paylink/escrow/paylinkKeys.js"
import { makePaylinkDepositSpendMetadataResolver } from "../../../../src/services/paylink/claim/paylinkSpendMetadata.js"

// pnpm test src/services/paylink/paylinkSpendMetadata.test.ts

describe("makePaylinkDepositSpendMetadataResolver", () => {
  it("resolves a deposit parked to the pot and refuses any other recipient", async () => {
    const keys = await deriveDeterministicPaylinkKeys(
      Fr.random(),
      20671,
      0,
      DEFAULT_CONTRACTS.paylinkSplit,
    )
    const classId = Fr.random()
    const preimage = {
      version: 2 as const,
      salt: Fr.ZERO,
      deployer: AztecAddress.ZERO,
      originalContractClassId: classId,
      initializationHash: Fr.ZERO,
      immutablesHash: Fr.random(),
      publicKeys: keys.publicKeys,
    }
    const instance = {
      ...preimage,
      currentContractClassId: classId,
      address: await computeContractAddressFromInstance(preimage),
    }
    const resolve = makePaylinkDepositSpendMetadataResolver(instance, keys)

    const metadata = await resolve(instance.address)
    expect(metadata.ownerAddressPreimage.address.equals(instance.address)).toBe(true)
    expect(
      metadata.masterNullifierHidingKey.equals(
        deriveMasterNullifierHidingSecretKey(keys.secretKey),
      ),
    ).toBe(true)
    await expect(resolve(await AztecAddress.random())).rejects.toThrow(/is not escrow/)
  })
})
