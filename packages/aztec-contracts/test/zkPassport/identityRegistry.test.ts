//need to add in some fixture data,
//will use my own originally
//can have a test later that includes the helper functions
//that process the data.
import { beforeAll, describe, expect, it } from "vitest"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { GasSettings } from "@aztec/stdlib/gas"
import { IdentityRegistryContract, ContractService, ObsiidonWallet } from "../../src/index.js"
import {
  createAztecNode,
  getContractService,
  profile,
  shouldProfile,
  getSponsoredFeePaymentMethod,
} from "../utils"
import {
  bundleProofsFromFixture,
  getCompressedProofFromFixture,
} from "../fixtures/zkPassport/zkPassportFixtures"
import { assert } from "ts-essentials"
import { AztecNode } from "@aztec/aztec.js/node"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { IdentityRegistryService } from "../../src/services/IdentityRegistryService.js"
import {
  CompressedProofHelper,
  SubCircuitProof,
  ZKPassportHelper,
} from "../../src/identity/ZkPassportHelper.js"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { Fr } from "@aztec/foundation/fields"
//or maybe can grab from the packaged circuit on the server

describe("ZkPassport Proof Verification", () => {
  let node: AztecNode
  // let pxe: PXE
  let identityRegistryAddress: AztecAddress
  let aztecWallet: ObsiidonWallet
  let userAccount: AccountWithSecretKey
  let userAccount2: AccountWithSecretKey
  let deployerAccount: AccountWithSecretKey
  let userContract: IdentityRegistryContract
  let passportId: bigint
  let paymentMethod: SponsoredFeePaymentMethod
  let contractService: ContractService
  let artifact: ContractArtifact
  let identityRegistryService: IdentityRegistryService
  let deployerAddress: AztecAddress
  let options: SendInteractionOptions
  let formattedProofs: SubCircuitProof
  let gasSettings: GasSettings

  const SANDBOX_URL = "http://localhost:8080"

  beforeAll(async () => {
    // pxe = await createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    aztecWallet = await ObsiidonWallet.create(node)
    const accountData = await getInitialTestAccountsData()
    userAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[0].secret, accountData[0].salt)
    ).getAccount()

    deployerAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[1].secret, accountData[1].salt)
    ).getAccount()

    userAccount2 = await (
      await aztecWallet.createSchnorrAccount(accountData[2].secret, accountData[2].salt)
    ).getAccount()

    contractService = getContractService(aztecWallet)

    //new identity registry service
    identityRegistryService = new IdentityRegistryService(aztecWallet, undefined, aztecWallet)

    gasSettings = GasSettings.default({
      maxFeesPerGas: await aztecWallet.node.getCurrentBaseFees(),
    })

    paymentMethod = await getSponsoredFeePaymentMethod(aztecWallet.pxe)

    options = {
      from: deployerAccount.getAddress(),
      fee: {
        gasSettings,
        paymentMethod,
      },
    }
  })

  it("should deploy the contract", async () => {
    //check the network is sandbox
    const network = contractService.getActiveNetwork()
    expect(network).toBe("sandbox")

    console.log("deployer address: ", deployerAccount.getAddress())

    //use identity registry service to deploy the contract
    const contract = await identityRegistryService.deployIdentityRegistry()
    console.log("Identity Registry artifact loaded")
    identityRegistryAddress = contract.address

    expect(identityRegistryAddress).toBeDefined()
  })

  it.skip("should extract the vkeys from the fixture data", async () => {
    const { proof } = await bundleProofsFromFixture()
    console.log("proof: ", proof)

    //format proofs for contract
    const proofsArray = [proof.proof_a, proof.proof_b, proof.proof_c, proof.proof_d]
    const formattedProof = await ZKPassportHelper.formatProofsForContract(proofsArray)

    assert(formattedProof !== undefined, "Formatted proofs are undefined")
    // formattedProofs = formattedProof!
  })

  it("should extract the vkeys from the fixture data", async () => {
    const proof = await getCompressedProofFromFixture()
    console.log("proof: ", proof.length)
    //format proofs for contract
    const formattedProof = await CompressedProofHelper.formatCompressedProofForContract(proof)
    formattedProofs = formattedProof!
  })

  it("instanciates the contract to use", async () => {
    //this allows up to test the contract when it changes locally
    artifact = await contractService.getArtifactForContract("identityRegistry")

    userContract = await contractService.getContractWithArtifactAndAddress(
      identityRegistryAddress,
      aztecWallet,
      artifact!,
    )

    expect(artifact).toBeDefined()
  })

  it("remove_zkID fails when no zkID is found ", async () => {
    await expect(
      userContract.methods
        .remove_zkID_with_address()
        .send({ fee: { paymentMethod }, from: userAccount.getAddress() })
        .wait(),
    ).rejects.toThrow(/app_logic_reverted/)
  })

  it.skip("chained inputs should match", async () => {
    console.log("formattedProofs: ", formattedProofs.public_inputs)
    const chainConnections = [
      formattedProofs.public_inputs[1] === formattedProofs.public_inputs[2],
      formattedProofs.public_inputs[2] === formattedProofs.public_inputs[3],
      formattedProofs.public_inputs[3] === formattedProofs.public_inputs[4],
    ]

    console.log("chainConnections: ", chainConnections)
    expect(chainConnections).toEqual([true, true, true])
  })

  it("should add a zkPassport ID to the registry", async () => {
    // // Create a contract instance

    passportId = formattedProofs.public_inputs[6]

    // Call the add_zkID method
    // const receipt = await userContract.methods
    //   .verify_zkID(formattedProofs, passportId, true, false)
    //   .send({ fee: { paymentMethod }, from: user.getAddress() })
    //   .wait()

    const method = userContract.methods.verify_zkID(formattedProofs, passportId, true, false)

    if (shouldProfile())
      await profile(method, {
        from: userAccount.getAddress(),
        fee: {
          paymentMethod,
          gasSettings,
        },
      })

    const receipt = await method
      .send({ fee: { paymentMethod }, from: userAccount.getAddress() })
      .wait()

    // await sendEmptyTxs(user, pxe, 0)

    // Verify the transaction was successful
    expect(receipt.status).toBe("success")

    console.log("Transaction successful:", receipt.txHash.toString())
  })

  it("should verify the zkPassport ID was added to the registry", async () => {
    const zkPassportID2 = await identityRegistryService.is_valid_zkID(aztecWallet, passportId)
    console.log("zkPassportID2: ", zkPassportID2)
    expect(zkPassportID2).toEqual(true)

    const addy = await identityRegistryService.get_address_from_zkID(aztecWallet, passportId)
    console.log("addy: ", addy)
    expect(addy).toEqual(userAccount.getAddress())

    const zkID = await identityRegistryService.get_zkID_from_address(userAccount)
    console.log("zkID: ", zkID)
    expect(zkID).toEqual(BigInt(1))
  })

  it("should fail to add the same zkid for different addresse", async () => {
    const user2Contract = await contractService.getContractWithArtifactAndAddress(
      identityRegistryAddress,
      aztecWallet,
      artifact,
    )

    await expect(
      user2Contract.methods
        .verify_zkID(formattedProofs, passportId, true, false)
        .send({ fee: { paymentMethod }, from: userAccount2.getAddress() })
        .wait(),
    ).rejects.toThrowError(/app_logic_reverted/i)
  })

  it("should remove the zkPassport ID from the registry", async () => {
    //this will fail as we are using the fixture demo proofs where zkid is 0
    //so we are skipping

    // expect(tx.txPromise).toBeDefined()
    const receipt = await userContract.methods
      .remove_zkID_with_address()
      .send({ fee: { paymentMethod }, from: userAccount.getAddress() })
      .wait()
    expect(receipt.status).toBe("success")

    // await sendEmptyTxs(user, pxe, 1)

    const addy = await identityRegistryService.get_address_from_zkID(aztecWallet, passportId)
    console.log("addy: ", addy)
    expect(addy).toEqual(AztecAddress.ZERO)

    const zkID = await identityRegistryService.get_zkID_from_address(userAccount)
    console.log("zkID: ", zkID)
    expect(zkID).toEqual(0n)

    const zkPassportID = await identityRegistryService.is_valid_zkID(aztecWallet, passportId)
    console.log("zkPassportID: ", zkPassportID)

    expect(zkPassportID).toEqual(false)
  })

  it("should fail to check random address", async () => {
    const randomAddress = AztecAddress.fromString(
      "0x2e534437f0ed096274dbb46ce906d424e103bc5f78672f3dfbcf8cccd44d6668",
    )
    const zkPassportID = await userContract.methods
      .is_valid_address(randomAddress)
      .simulate({ from: userAccount.getAddress() })
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(false)
  })

  it("should fail to check random zkPassport ID", async () => {
    const randomZkPassportID = Fr.fromString(
      "11114995167492546879752369067573088086089180667191915329873468140916154542171",
    )
    const zkPassportID = await userContract.methods
      .is_valid_zkID(randomZkPassportID)
      .simulate({ from: userAccount.getAddress() })
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(false)
  })
})
