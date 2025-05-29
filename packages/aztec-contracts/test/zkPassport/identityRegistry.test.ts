//need to add in some fixture data,
//will use my own originally
//can have a test later that includes the helper functions
//that process the data.

import { getDeployedTestAccountsWallets, deployFundedSchnorrAccount } from "@aztec/accounts/testing"
import { AccountWalletWithSecretKey, AztecAddress, createPXEClient, deriveKeys, Fr, PXE } from "@aztec/aztec.js"
import { beforeAll, describe, expect, it } from "vitest"
import { IdentityRegistryContract, IdentityRegistryContractArtifact } from "../../src/artifacts/IdentityRegistry"
import * as fs from 'fs'
import * as path from 'path'
import { bundleProofsFromFixture } from "../fixtures/zkPassport/zkPassportFixtures"
import { ultraVkToFields, proofToFields } from "@zkpassport/utils"
import { ZKPassportHelper } from "../../src/identity/ZkPassportHelper"
import { getSponsoredFeePaymentMethod, SponsoredFeePaymentMethod } from "../../src/fee/sponsored_feepayment_method"
import { sendEmptyTxs } from "../../src/utils"
import { ContractProofData } from "../../src/identity/identityRegistryService"
import assert from "assert"
import { computeArtifactHash } from "@aztec/stdlib/contract"


//or maybe can grab from the packaged circuit on the server

describe("ZkPassport Proof Verification", () => {
  let pxe: PXE
  let identityRegistryContract: IdentityRegistryContract
  let identityRegistryAddress: AztecAddress
  let identityRegistryDeployer: AccountWalletWithSecretKey
  let user: AccountWalletWithSecretKey
  let deployer: AccountWalletWithSecretKey
  let userContract: IdentityRegistryContract
  let passportId: bigint
  let proofs: any
  let proofa: any
  let proofb: any
  let proofc: any
  let proofd: any
  let vkey_a: any
  let vkey_b: any
  let vkey_c: any
  let vkey_d: any
  let public_inputs_a: any
  let public_inputs_b: any
  let public_inputs_c: any
  let public_inputs_d: any
  let paymentMethod: SponsoredFeePaymentMethod
  let formattedProofs: ContractProofData


  const SANDBOX_URL = "http://localhost:8080"

  beforeAll(async () => {
    pxe = await createPXEClient(SANDBOX_URL)
    user = (await getDeployedTestAccountsWallets(pxe))[1]
  })

  it.only("should deploy the contract", async () => {

    const deployer = (await getDeployedTestAccountsWallets(pxe))[0]
    const deployerAddress = deployer.getAddress()
    console.log("deployer address: ", deployerAddress)
    paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    const artifactHash = await computeArtifactHash(IdentityRegistryContractArtifact)
    console.log("artifactHash: ", artifactHash)

    const secretKey = Fr.random()
    const pubKeys = (await deriveKeys(secretKey)).publicKeys

    const contract = IdentityRegistryContract.deployWithPublicKeys(
      pubKeys,
      deployer,
      deployerAddress
    )

    const deployed = await contract.send({ fee: { paymentMethod } }).deployed()
    identityRegistryAddress = deployed.address

    expect(identityRegistryAddress).toBeDefined()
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

  it("remove_zkID fails when no zkID is found ", async () => {
   userContract = await IdentityRegistryContract.at(identityRegistryAddress, user)

    await expect(userContract.methods.remove_zkID_with_address().send({ fee: { paymentMethod } }).wait()).rejects.toThrowError(/app_logic_reverted/i)
  })

  it("chained inputs should match", async () => {
    console.log("formattedProofs: ", formattedProofs.public_inputs)
    const chainConnections = [
      formattedProofs.public_inputs.input_a[1] === formattedProofs.public_inputs.input_b[0],
      formattedProofs.public_inputs.input_b[1] === formattedProofs.public_inputs.input_c[8],
      formattedProofs.public_inputs.input_c[9] === formattedProofs.public_inputs.input_d[0],
    ]

    console.log("chainConnections: ", chainConnections)
    expect(chainConnections).toEqual([true, true, true])
  })

  it("should add a zkPassport ID to the registry", async () => {
    // // Create a contract instance
    userContract = await IdentityRegistryContract.at(identityRegistryAddress, user)
    
    passportId = formattedProofs.public_inputs.input_d[4]
    
    // Call the add_zkID method
    const receipt = await userContract.methods.verify_zkID(formattedProofs, passportId, true, false).send({ fee: { paymentMethod } }).wait()

    // await sendEmptyTxs(user, pxe, 0)
    
    // Verify the transaction was successful
    expect(receipt.status).toBe('success')
    
    console.log("Transaction successful:", receipt.txHash.toString())
  })

  it("should verify the zkPassport ID was added to the registry", async () => {
   
    //check that the zkPassport ID was added to the registry
    const zkPassportID = await userContract.methods.is_valid_zkID(passportId).simulate();
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(true)
    
    // Define the passport ID that was added in the previous test 
    const addy = await userContract.methods.get_address_from_zkID(passportId).simulate();
    console.log("addy: ", addy)
    console.log("user address: ", user.getAddress())

    expect(addy).toEqual(user.getAddress())

    const zkID = await userContract.methods.get_zkID_from_address(user.getAddress()).simulate();
    console.log("zkID: ", zkID)
    expect(zkID).toEqual( BigInt(0)) //this is due to zkrepublic nullifier
  })

  it("cannot add the same zkID for another accountt ", async () => {
    const user2 = (await getDeployedTestAccountsWallets(pxe))[2]
    const userContract2 = await IdentityRegistryContract.at(identityRegistryAddress, user2)
    await expect(userContract2.methods.verify_zkID(formattedProofs, passportId, true, false).send({ fee: { paymentMethod } }).wait()).rejects.toThrowError(/app_logic_reverted/i)
  })

  it("other account removes the zkID with valid proof", async () => {
    const user2 = (await getDeployedTestAccountsWallets(pxe))[2]
    const userContract2 = await IdentityRegistryContract.at(identityRegistryAddress, user2)
    await userContract2.methods.verify_zkID(formattedProofs, passportId, false, true).send({ fee: { paymentMethod } }).wait()
  })

  it("should remove the zkPassport ID from the registry", async () => {
    const receipt = await userContract.methods.remove_zkID_with_address().send({ fee: { paymentMethod } }).wait()
    //this will fail as the passport id is going to be 0, this is just the case for the removing with address
    expect(receipt.status).toBe('success')

    await sendEmptyTxs(user, pxe, 0)

    const addy = await userContract.methods.get_address_from_zkID(passportId).simulate();
    console.log("addy: ", addy)

    const id = await userContract.methods.get_zkID_from_address(user.getAddress()).simulate();
    console.log("id: ", id)

    const zkPassportID = await userContract.methods.is_valid_zkID(passportId).simulate();
    console.log("zkPassportID: ", zkPassportID)

    expect(zkPassportID).toEqual(false)
  })

  it("should fail to check random address", async () => {
    const randomAddress = AztecAddress.fromString("0x2e534437f0ed096274dbb46ce906d424e103bc5f78672f3dfbcf8cccd44d6668")
    const zkPassportID = await userContract.methods.is_valid_address(randomAddress).simulate();
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(false)
  })

  it("should fail to check random zkPassport ID", async () => {
    const randomZkPassportID = Fr.fromString("11114995167492546879752369067573088086089180667191915329873468140916154542171")
    const zkPassportID = await userContract.methods.is_valid_zkID(randomZkPassportID).simulate();
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(false)
  })
})