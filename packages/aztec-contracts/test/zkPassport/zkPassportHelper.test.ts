import { beforeAll, describe, expect, it } from "vitest"
import { ContractService, ObsidionWalletTest } from "../../src"
import {
  createAccountWithoutSecretKey,
  createAztecNode,
  getContractService,
  getSponsoredFeePaymentMethod,
} from "../utils"
import { getCompressedProofFromFixture } from "../fixtures/zkPassport/zkPassportFixtures"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { IdentityRegistryService } from "../../src/services/IdentityRegistryService"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { CompressedProofHelper, SubCircuitProof } from "../../src/identity"
import { AztecNode } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { GasSettings } from "@aztec/stdlib/gas"

describe("ZkPassportHelper with IdentityRegistryService", () => {
  let identityRegistryAddress: AztecAddress
  let user: BaseAccount
  let admin: BaseAccount
  let identityRegistryService: IdentityRegistryService
  let paymentMethod: SponsoredFeePaymentMethod
  let formattedProofs: SubCircuitProof
  let zkID: bigint
  let contractService: ContractService
  let node: AztecNode
  let aztecWallet: ObsidionWalletTest
  let user2: BaseAccount
  let gasSettings: GasSettings
  let options: SendInteractionOptions

  const SANDBOX_URL = "http://localhost:8080"

  beforeAll(async () => {
    node = await createAztecNode(SANDBOX_URL)
    aztecWallet = await ObsidionWalletTest.create(node)
    const accountData = await getInitialTestAccountsData()

    user = await (
      await aztecWallet.createSchnorrAccount(accountData[0].secret, accountData[0].salt)
    ).getAccount()

    admin = await (
      await aztecWallet.createSchnorrAccount(accountData[1].secret, accountData[1].salt)
    ).getAccount()

    user2 = await (
      await aztecWallet.createSchnorrAccount(accountData[2].secret, accountData[2].salt)
    ).getAccount()

    contractService = await getContractService(aztecWallet)

    gasSettings = GasSettings.default({
      maxFeesPerGas: await aztecWallet.node.getCurrentBaseFees(),
    })

    paymentMethod = await getSponsoredFeePaymentMethod(aztecWallet.pxe)

    options = {
      from: admin.getAddress(),
      fee: {
        gasSettings,
        paymentMethod,
      },
    }
  })

  it("should deploy the identity registry contract", async () => {
    // Create the IdentityRegistryService
    identityRegistryService = new IdentityRegistryService(aztecWallet, admin)

    // Deploy the identity registry contract
    const deployed = await identityRegistryService.deployIdentityRegistry()
    identityRegistryAddress = deployed.address

    expect(identityRegistryAddress).toBeDefined()
    console.log("Deployed identity registry at:", identityRegistryAddress.toString())
  })

  it("should extract the vkeys from the fixture data", async () => {
    const proof = await getCompressedProofFromFixture()
    console.log("proof: ", proof.length)
    //format proofs for contract
    const formattedProof = await CompressedProofHelper.formatCompressedProofForContract(proof)
    formattedProofs = formattedProof!
  })

  it("should add a zkID to the registry using IdentityRegistryService", async () => {
    // Get formatted proof data

    // Simulate standard options for transaction
    const sendOptions: SendInteractionOptions = {
      from: user.getAddress(),
      fee: { paymentMethod },
    }

    // Extract the zkID
    zkID = formattedProofs.public_inputs[6]

    // Add zkID to registry
    const result = await identityRegistryService.add_zkID(user, formattedProofs, zkID, sendOptions)
    await result.txPromise

    expect(result).toBeDefined()
    expect(result.txHash).toBeDefined()
    console.log("Added zkID transaction hash:", result.txHash.toString())

    // Process some empty transactions to make state changes visible
    // await sendEmptyTxs(user, pxe, 4)
    //deploy token

    // Verify the zkID was added correctly
    const isValid = await identityRegistryService.is_valid_zkID(zkID)

    expect(isValid).toBe(true)
    console.log("ZkID is valid in the registry:", isValid)

    // Verify address mapping
    const address = await identityRegistryService.get_address_from_zkID(zkID)

    expect(address).toEqual(user.getAddress())
    console.log("Address from zkID matches user address:", address.toString())

    // Verify zkID mapping
    const retrievedZkID = await identityRegistryService.get_zkID_from_address(user.getAddress())

    expect(retrievedZkID).toEqual(BigInt(zkID))
    console.log("ZkID from address matches expected zkID:", retrievedZkID.toString())
  })

  it("should remove a zkID from the registry using IdentityRegistryService", async () => {
    // Simulate standard options for transaction
    const sendOptions: SendInteractionOptions = {
      from: user.getAddress(),
      fee: { paymentMethod },
    }

    // First verify the zkID is still in the registry
    const isValidBefore = await identityRegistryService.is_valid_zkID(zkID)

    expect(isValidBefore).toBe(true)
    console.log("ZkID is valid before removal:", isValidBefore)

    // Method 1: Remove using proof and zkID
    const result = await identityRegistryService.remove_zkID_with_proof(
      user,
      formattedProofs,
      zkID,
      sendOptions,
    )

    await result.txPromise
    expect(result).toBeDefined()
    expect(await result.txHash).toBeDefined()
    console.log("Removed zkID with proof - transaction hash:", result.txHash.toString())

    // Process some empty transactions to make state changes visible
    // await sendEmptyTxs(user, pxe, 3)

    // Verify the zkID was removed
    const isValidAfter = await identityRegistryService.is_valid_zkID(zkID)

    expect(isValidAfter).toBe(false)
    console.log("ZkID is valid after removal:", isValidAfter)
  })
})
