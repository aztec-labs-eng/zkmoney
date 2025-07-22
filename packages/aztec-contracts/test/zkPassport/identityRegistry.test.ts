//need to add in some fixture data,
//will use my own originally
//can have a test later that includes the helper functions
//that process the data.

import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import {
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  ContractArtifact,
  createPXEClient,
  Fr,
  loadContractArtifact,
  NoirCompiledContract,
  PXE,
  SendMethodOptions,
} from "@aztec/aztec.js"
import { beforeAll, describe, expect, it } from "vitest"
import { IdentityRegistryContract } from "../../src/artifacts/IdentityRegistry"
import { ContractProofData, ContractService } from "../../src/services"
import { createAztecNode } from "../helper"
import { IdentityRegistryService } from "../../src/services"
import { GasSettings } from "@aztec/stdlib/gas"
import { bundleProofsFromFixture } from "../fixtures/zkPassport/zkPassportFixtures"
import { ZKPassportHelper } from "../../src/identity/ZkPassportHelper"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method"
import { sendEmptyTxs } from "../../src/utils"
import { assert } from "ts-essentials"
import dotenv from "dotenv"
dotenv.config()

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
  let paymentMethod: SponsoredFeePaymentMethod
  let contractService: ContractService
  let node: AztecNode
  let artifact: ContractArtifact
  let identityRegistryService: IdentityRegistryService
  let deployerAddress: AztecAddress
  let options: SendMethodOptions
  let formattedProofs: ContractProofData
  let gasSettings: GasSettings

  const SANDBOX_URL = "http://localhost:8080"

  beforeAll(async () => {
    pxe = await createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    user = (await getDeployedTestAccountsWallets(pxe))[1]

    const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"

    contractService = ContractService.getInstance(
      node,
      pxe,
      "sandbox",
      isLocalArtifact
        ? {
            useHardcodedArtifact: true,
            useLocalArtifactForToken: true,
          }
        : undefined,
    )

    deployer = (await getDeployedTestAccountsWallets(pxe))[0]
    deployerAddress = deployer.getAddress()

    //new identity registry service
    identityRegistryService = new IdentityRegistryService(deployer)
  })

  it("should deploy the contract", async () => {
    //check the network is sandbox
    const network = await contractService.getActiveNetwork()
    expect(network).toBe("sandbox")

    console.log("deployer address: ", deployerAddress)
    paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    //use identity registry service to deploy the contract
    const contract = await identityRegistryService.deployIdentityRegistry()
    console.log("Identity Registry artifact loaded")
    identityRegistryAddress = contract.address

    gasSettings = GasSettings.default({
      maxFeesPerGas: await pxe.getCurrentBaseFees(),
    })

    options = {
      fee: {
        paymentMethod,
        gasSettings,
      },
    }

    expect(identityRegistryAddress).toBeDefined()
  })

  it("should extract the vkeys from the fixture data", async () => {
    const { proof } = await bundleProofsFromFixture()
    console.log("proof: ", proof)

    //format proofs for contract
    const proofsArray = [proof.proof_a, proof.proof_b, proof.proof_c, proof.proof_d]
    console.log("proofsArray: ", proofsArray)
    const formattedProof = await ZKPassportHelper.formatProofsForContract(proofsArray)

    console.log("formattedProof: ", formattedProof)
    assert(formattedProof !== undefined, "Formatted proofs are undefined")
    formattedProofs = formattedProof
  })

  it("instanciates the contract to use", async () => {
    //this allows up to test the contract when it changes locally
    // if (contractService.getActiveNetwork() === "sandbox") {
    //   try {
    //     // const IdentityRegistryContractArtifactJson = await import(
    //     //   "../../src/artifacts/target/identity_registry/identity_registry-IdentityRegistry.json"
    //     // )
    //     // artifact = loadContractArtifact(
    //     //   IdentityRegistryContractArtifactJson as NoirCompiledContract,
    //     // )
    //     // console.log("artifact fetched locally")
    //   } catch (error) {
    //     console.error("Error loading artifact: ", error)
    //   }
    // } else {
    artifact = await contractService.getArtifactForContract("identityRegistry")
    // }

    userContract = await contractService.getContractWithArtifactAndAddress(
      identityRegistryAddress,
      user,
      artifact!,
    )

    expect(artifact).toBeDefined()
  })

  it.skip("remove_zkID fails when no zkID is found ", async () => {
    await expect(
      userContract.methods.remove_zkID_with_address().send({ fee: { paymentMethod } }).wait(),
    ).rejects.toThrowError(/No zkID found for address/i)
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

    passportId = formattedProofs.public_inputs.input_d[4]

    // Call the add_zkID method
    const receipt = await userContract.methods
      .verify_zkID(formattedProofs, passportId, true, false)
      .send({ fee: { paymentMethod } })
      .wait()

    // await sendEmptyTxs(user, pxe, 0)

    // Verify the transaction was successful
    expect(receipt.status).toBe("success")

    console.log("Transaction successful:", receipt.txHash.toString())
  })

  it("should verify the zkPassport ID was added to the registry", async () => {
    const zkPassportID2 = await identityRegistryService.is_valid_zkID(user, passportId)
    console.log("zkPassportID2: ", zkPassportID2)
    expect(zkPassportID2).toEqual(true)

    const addy = await identityRegistryService.get_address_from_zkID(user, passportId)
    console.log("addy: ", addy)
    expect(addy).toEqual(user.getAddress())

    const zkID = await identityRegistryService.get_zkID_from_address(user)
    console.log("zkID: ", zkID)
    expect(zkID).toEqual(BigInt(0)) //this is due to zkrepublic nullifier
  })

  it("should fail to add the same zkid for different addresse", async () => {
    const account2 = (await getDeployedTestAccountsWallets(pxe))[2]
    const user2Contract = await contractService.getContractWithArtifactAndAddress(
      identityRegistryAddress,
      account2,
      artifact,
    )

    await expect(
      user2Contract.methods
        .verify_zkID(formattedProofs, passportId, true, false)
        .send({ fee: { paymentMethod } })
        .wait(),
    ).rejects.toThrowError(/app_logic_reverted/i)
  })

  it.skip("should remove the zkPassport ID from the registry", async () => {
    //this will fail as we are using the fixture demo proofs where zkid is 0
    //so we are skipping

    // const receipt = await userContract.methods.remove_zkID_with_address().send({ fee: { paymentMethod } }).wait()
    // const tx = await identityRegistryService.remove_zkID_with_address(user, options)
    // await tx.txPromise

    // expect(tx.txPromise).toBeDefined()
    const receipt = await userContract.methods
      .remove_zkID_with_address()
      .send({ fee: { paymentMethod } })
      .wait()
    expect(receipt.status).toBe("success")

    // await sendEmptyTxs(user, pxe, 1)

    const addy = await identityRegistryService.get_address_from_zkID(user, passportId)
    console.log("addy: ", addy)
    expect(addy).toEqual(AztecAddress.ZERO)

    const zkID = await identityRegistryService.get_zkID_from_address(user)
    console.log("zkID: ", zkID)
    expect(zkID).toEqual(0n)

    const zkPassportID = await identityRegistryService.is_valid_zkID(user, passportId)
    console.log("zkPassportID: ", zkPassportID)

    expect(zkPassportID).toEqual(false)
  })

  it("should fail to check random address", async () => {
    const randomAddress = AztecAddress.fromString(
      "0x2e534437f0ed096274dbb46ce906d424e103bc5f78672f3dfbcf8cccd44d6668",
    )
    const zkPassportID = await userContract.methods.is_valid_address(randomAddress).simulate()
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(false)
  })

  it("should fail to check random zkPassport ID", async () => {
    const randomZkPassportID = Fr.fromString(
      "11114995167492546879752369067573088086089180667191915329873468140916154542171",
    )
    const zkPassportID = await userContract.methods.is_valid_zkID(randomZkPassportID).simulate()
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(false)
  })
})
