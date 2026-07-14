import { beforeAll, describe, expect, it } from "vitest"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { setupTest } from "../utils"
import { getCompressedProofFromFixture } from "../fixtures/zkPassport/zkPassportFixtures"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { IdentityRegistryService } from "../../src/services/IdentityRegistryService"
import { CompressedProofHelper, SubCircuitProof } from "../../src/identity"
import { BaseAccount } from "@aztec/aztec.js/account"
import { shouldProfile } from "../utils/testFlags.js"

const profile = shouldProfile()
const COMPRESSED_PROOF_VKEY_SIZE = 115
const COMPRESSED_PROOF_SIZE = 500
const COMPRESSED_PROOF_PUBLIC_INPUT_SIZE = 9

// Skipped alongside `identityRegistry.test.ts` -- zkPassport flow is not
// shipping in the initial release; revisit when the Aztec 4.3.0 simulate /
// revert-wording breakage is fixed in `IdentityRegistryService`.
describe.skip("ZkPassportHelper with IdentityRegistryService", () => {
  let identityRegistryAddress: AztecAddress
  let userAccount: BaseAccount
  let adminAccount: BaseAccount
  let identityRegistryService: IdentityRegistryService
  let formattedProofs: SubCircuitProof
  let zkID: bigint
  let wallet: ObsidionWalletTest

  beforeAll(async () => {
    const setup = await setupTest()
    wallet = setup.wallet

    adminAccount = setup.accounts[0]
    userAccount = setup.accounts[1]

    // Create the IdentityRegistryService with admin
    identityRegistryService = new IdentityRegistryService(wallet, adminAccount)
  })

  it("should deploy the identity registry contract", async () => {
    // Deploy the identity registry contract
    const deployed = await identityRegistryService.deployIdentityRegistry()
    identityRegistryAddress = deployed.address

    expect(identityRegistryAddress).toBeDefined()
    console.log("Deployed identity registry at:", identityRegistryAddress.toString())
  })

  it("should extract the vkeys from the fixture data", async () => {
    const proof = await getCompressedProofFromFixture()
    console.log("proof: ", proof.length)
    // Format proofs for contract
    const formattedProof = await CompressedProofHelper.formatCompressedProofForContract(proof)
    expect(formattedProof).toBeDefined()

    formattedProofs = formattedProof!

    expect(
      formattedProofs.vkey.length,
      "compressed proof vkey should match identity_registry ABI",
    ).toBe(COMPRESSED_PROOF_VKEY_SIZE)
    expect(
      formattedProofs.proof.length,
      "compressed proof should match identity_registry ABI",
    ).toBe(COMPRESSED_PROOF_SIZE)
    expect(
      formattedProofs.public_inputs.length,
      "compressed proof public inputs should match identity_registry ABI",
    ).toBe(COMPRESSED_PROOF_PUBLIC_INPUT_SIZE)
  })

  it("should add a zkID to the registry using IdentityRegistryService", async () => {
    // Extract the zkID
    zkID = formattedProofs.public_inputs[6]

    // Add zkID to registry - service uses getDefaultSendOptions internally
    const result = await identityRegistryService.addZkID(userAccount, formattedProofs, zkID, {
      profile,
    })
    const txResult = await result.txPromise

    expect(txResult).toBeDefined()
    expect(txResult.txHash).toBeDefined()
    console.log("Added zkID transaction hash:", txResult.txHash)

    // Verify the zkID was added correctly
    const isValid = await identityRegistryService.getIsValidZkID(zkID, adminAccount)

    expect(isValid).toBe(true)
    console.log("ZkID is valid in the registry:", isValid)

    // Verify address mapping
    const address = await identityRegistryService.getAddressFromZkID(zkID, adminAccount)

    expect(address.toString()).toEqual(userAccount.getAddress().toString())
    console.log("Address from zkID matches user address:", address.toString())

    // Verify zkID mapping
    const retrievedZkID = await identityRegistryService.getZkIDFromAddress(
      userAccount.getAddress(),
      adminAccount,
    )

    expect(retrievedZkID).toEqual(BigInt(zkID))
    console.log("ZkID from address matches expected zkID:", retrievedZkID.toString())
  })

  it("should remove a zkID from the registry using IdentityRegistryService", async () => {
    // First verify the zkID is still in the registry
    const isValidBefore = await identityRegistryService.getIsValidZkID(zkID, adminAccount)

    expect(isValidBefore).toBe(true)
    console.log("ZkID is valid before removal:", isValidBefore)

    // Remove using proof and zkID - service uses getDefaultSendOptions internally
    const result = await identityRegistryService.removeZkIDWithProof(
      userAccount,
      formattedProofs,
      zkID,
      { profile },
    )

    const txResult = await result.txPromise
    expect(txResult).toBeDefined()
    expect(txResult.txHash).toBeDefined()
    console.log("Removed zkID with proof - transaction hash:", txResult.txHash)

    // Verify the zkID was removed
    const isValidAfter = await identityRegistryService.getIsValidZkID(zkID, adminAccount)

    expect(isValidAfter).toBe(false)
    console.log("ZkID is valid after removal:", isValidAfter)
  })
})
