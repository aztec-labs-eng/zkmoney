import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { AccountWalletWithSecretKey, AztecAddress, createPXEClient, deriveKeys, Fr, PXE, SendMethodOptions } from "@aztec/aztec.js"
import { beforeAll, describe, expect, it } from "vitest"
import { bundleProofsFromFixture } from "../fixtures/zkPassport/zkPassportFixtures"
import { ContractProofData, IdentityRegistryService } from "../../src/identity/identityRegistryService"
import { sendEmptyTxs } from "../../src/utils"
import { getSponsoredFeePaymentMethod, SponsoredFeePaymentMethod } from "../../src/fee/sponsored_feepayment_method"
import { ZKPassportHelper } from "../../src/identity/ZkPassportHelper"
import assert from "assert"
import { createAccountWithoutSecretKey, deployToken } from "../helper"


describe("ZkPassportHelper with IdentityRegistryService", () => {
  let pxe: PXE
  let identityRegistryAddress: AztecAddress
  let user: AccountWalletWithSecretKey
  let admin: AccountWalletWithSecretKey
  let identityRegistryService: IdentityRegistryService
  let passportId: bigint
  let paymentMethod: SponsoredFeePaymentMethod
  let formattedProofs: ContractProofData
  let zkID: bigint

  const SANDBOX_URL = "http://localhost:8080"
  const NETWORK_ID = "localhost"

  beforeAll(async () => {
    pxe = await createPXEClient(SANDBOX_URL)
    user = (await getDeployedTestAccountsWallets(pxe))[1]
    admin = (await getDeployedTestAccountsWallets(pxe))[0]
    paymentMethod = await getSponsoredFeePaymentMethod(pxe)
  })

  it("should deploy the identity registry contract", async () => {
    // Create the IdentityRegistryService
    identityRegistryService = new IdentityRegistryService(
      admin,
    )

    // Deploy the identity registry contract
    const deployed = await identityRegistryService.deployIdentityRegistry()
    identityRegistryAddress = deployed.address

    expect(identityRegistryAddress).toBeDefined()
    console.log("Deployed identity registry at:", identityRegistryAddress.toString())
  })

  it("should extract the vkeys from the fixture data", async () => {
    const { proof } = await bundleProofsFromFixture()
    
    const vkey_a = await ZKPassportHelper.getCircuitVerificationKey(proof.proof_a)
    const vkey_b = await ZKPassportHelper.getCircuitVerificationKey(proof.proof_b)
    const vkey_c = await ZKPassportHelper.getCircuitVerificationKey(proof.proof_c)
    const vkey_d = await ZKPassportHelper.getCircuitVerificationKey(proof.proof_d)
    
    console.log("vkey_a: ", vkey_a)
    console.log("vkey_b: ", vkey_b)
    console.log("vkey_c: ", vkey_c)
    console.log("vkey_d: ", vkey_d)
    
    expect(vkey_a).toBeDefined()
    expect(vkey_b).toBeDefined()
    expect(vkey_c).toBeDefined()
    expect(vkey_d).toBeDefined()

    //format proofs for contract
    const proofsArray = [proof.proof_a, proof.proof_b, proof.proof_c, proof.proof_d]
    const formattedProof = await ZKPassportHelper.formatProofsForContract(proofsArray)
    assert(formattedProof)
    formattedProofs = formattedProof
  })


  // it("should get formatted proof data using helper function", async () => {
  //   // Use helper function to get formatted proof data
  //   const contractProofData = await getContractProofDataFromFixture()
    
  //   expect(contractProofData).toBeDefined()
    
  //   // Extract zkID directly
  //   const zkID = contractProofData.public_inputs.input_d[1]
    
  //   expect(zkID).toBeDefined()
    
  //   // Should match previously extracted zkID
  //   expect(zkID).toEqual(passportId)
  // })

  it("should add a zkID to the registry using IdentityRegistryService", async () => {
    // Get formatted proof data
    
    // Simulate standard options for transaction
    const sendOptions: SendMethodOptions = {
      fee: { paymentMethod },
      nonce: Fr.random(),
      cancellable: true,
    }
    
    // Extract the zkID
    zkID = formattedProofs.public_inputs.input_d[4]
    
    // Add zkID to registry
    const result = await identityRegistryService.add_zkID(
      user,
      formattedProofs,
      zkID,
      sendOptions
    )
    
    expect(result).toBeDefined()
    expect(result.txHash).toBeDefined()
    console.log("Added zkID transaction hash:", result.txHash.toString())
    
    // Process some empty transactions to make state changes visible
    // await sendEmptyTxs(user, pxe, 4)
    //deploy token
    const user2 = await createAccountWithoutSecretKey(pxe)
    
    // Verify the zkID was added correctly
    const isValid = await identityRegistryService.is_valid_zkID(
      user,
      zkID
    )
    
    expect(isValid).toBe(true)
    console.log("ZkID is valid in the registry:", isValid)
    
    // Verify address mapping
    const address = await identityRegistryService.get_address_from_zkID(
      user,
      zkID
    )
    
    expect(address).toEqual(user.getAddress())
    console.log("Address from zkID matches user address:", address.toString())
    
    // Verify zkID mapping
    const retrievedZkID = await identityRegistryService.get_zkID_from_address(
      user
    )
    
    expect(retrievedZkID).toEqual(zkID)
    console.log("ZkID from address matches expected zkID:", retrievedZkID.toString())
  })

  it("should remove a zkID from the registry using IdentityRegistryService", async () => {
    
    // Simulate standard options for transaction
    const sendOptions: SendMethodOptions = {
      fee: { paymentMethod },
      nonce: Fr.random(),
      cancellable: true,
    }

    
    // First verify the zkID is still in the registry
    const isValidBefore = await identityRegistryService.is_valid_zkID(
      user,
      zkID
    )
    
    expect(isValidBefore).toBe(true)
    console.log("ZkID is valid before removal:", isValidBefore)
    
    // Method 1: Remove using proof and zkID
    const result = await identityRegistryService.remove_zkID_with_proof(
      user,
      formattedProofs,
      zkID,
      sendOptions
    )
    
    expect(result).toBeDefined()
    expect(result.txHash).toBeDefined()
    console.log("Removed zkID with proof - transaction hash:", result.txHash.toString())
    
    // Process some empty transactions to make state changes visible
    // await sendEmptyTxs(user, pxe, 3)
    
    // Verify the zkID was removed
    const isValidAfter = await identityRegistryService.is_valid_zkID(
      user,
      zkID
    )
    
    expect(isValidAfter).toBe(false)
    console.log("ZkID is valid after removal:", isValidAfter)
  })
}) 