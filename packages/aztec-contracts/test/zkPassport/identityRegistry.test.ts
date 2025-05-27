//need to add in some fixture data,
//will use my own originally
//can have a test later that includes the helper functions
//that process the data.

import { getDeployedTestAccountsWallets, deployFundedSchnorrAccount } from "@aztec/accounts/testing"
import {
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  ContractArtifact,
  createPXEClient,
  deriveKeys,
  Fr,
  PXE,
  SendMethodOptions,
} from "@aztec/aztec.js"
import { beforeAll, describe, expect, it } from "vitest"
import { IdentityRegistryContract } from "../../src/artifacts/IdentityRegistry"
// import * as fs from "fs"
// import * as path from "path"
// import {
//   getProofsFromFixture,
//   getVkeysFromFixture,
// } from "../fixtures/zkPassport/zkPassportFixtures"
// import {
//   getSponsoredFeePaymentMethod,
//   SponsoredFeePaymentMethod,
// } from "../../src/fee/sponsored_feepayment_method"
// import { sendEmptyTxs } from "../../src/utils"
import { ContractService } from "../../src/services"
import { createAztecNode } from "../helper"
import { IdentityRegistryService } from "../../src/services"
import { GasSettings } from "@aztec/stdlib/gas"
import * as fs from "fs"
import * as path from "path"
import { bundleProofsFromFixture } from "../fixtures/zkPassport/zkPassportFixtures"
import { ultraVkToFields, proofToFields } from "@zkpassport/utils"
import { ZKPassportHelper } from "../../src/identity/ZkPassportHelper"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method"
import { sendEmptyTxs } from "../../src/utils"
import { ContractProofData } from "../../src/identity/identityRegistryService"
import assert from "assert"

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
  let contractService: ContractService
  let node: AztecNode
  let artifact: ContractArtifact
  let identityRegistryService: IdentityRegistryService
  let deployerAddress: AztecAddress
  let options: SendMethodOptions
  let formattedProofs: ContractProofData

  const SANDBOX_URL = "http://localhost:8080"

  beforeAll(async () => {
    pxe = await createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    user = (await getDeployedTestAccountsWallets(pxe))[1]
    contractService = ContractService.getInstance(node, pxe, "sandbox")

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
    //get artifact
    artifact = await contractService.getArtifactForContract("identityRegistry")

    //get contract instance
    userContract = await contractService.getContractWithArtifactAndAddress(
      identityRegistryAddress,
      user,
      artifact,
    )

    await expect(
      userContract.methods.remove_zkID_with_address().send({ fee: { paymentMethod } }).wait(),
    ).rejects.toThrowError(/No zkID found for address/i)
  })

  it("should add a zkPassport ID to the registry", async () => {
    // Get the verification keys and proofs
    const vkeys = await getVkeysFromFixture()
    const { proofs, public_inputs, scopedNullifier } = await getProofsFromFixture()

    // Examine the raw proof file C directly
    const fixtureDir = path.resolve(__dirname, "..", "fixtures", "zkPassport")
    const proofCPath = path.join(fixtureDir, "3_data_check_integrity_sha256_proof.json")
    const proofCData = JSON.parse(fs.readFileSync(proofCPath, "utf8"))

    console.log("Full raw public inputs for circuit C (integrity check):")
    console.log(proofCData.publicInputs)
    console.log("Raw length:", proofCData.publicInputs.length)

    // Examine the raw proof file D directly to get the scoped nullifier
    const proofDPath = path.join(fixtureDir, "4_disclose_some_bytes_proof.json")
    const proofDData = JSON.parse(fs.readFileSync(proofDPath, "utf8"))
    const dPublicInputs = proofDData.publicInputs

    console.log("Full raw public inputs for circuit D (disclose):")
    console.log("Total inputs:", dPublicInputs.length)

    if (dPublicInputs.length > 0) {
      const lastElement = dPublicInputs[dPublicInputs.length - 1]
      console.log(
        "Last element of proof D's publicInputs (should be scoped nullifier):",
        lastElement,
      )

      // If there are at least 5 elements, show the last 5
      if (dPublicInputs.length >= 5) {
        console.log("Last 5 elements of D public inputs:")
        for (let i = dPublicInputs.length - 5; i < dPublicInputs.length; i++) {
          console.log(`Index ${i}: ${dPublicInputs[i]}`)
        }
      }
    }

    // Create a contract instance
    userContract = await contractService.getContractWithArtifactAndAddress(
      identityRegistryAddress,
      user,
      artifact,
    )

    // Define the passport ID - use the scoped nullifier from proof D
    // CRITICAL: The zk_id parameter MUST match the second element in public_inputs.input_d
    // According to contract: assert(circuitInputs.public_inputs.input_d[1] == zk_id, "scoped nullifier of proof_d does not match zk_id");
    passportId = public_inputs.input_d[1] // This must be the scoped nullifier
    console.log("Using public_inputs.input_d[1] as passport ID:", passportId.toString())
    console.log("Passport ID in hex:", "0x" + passportId.toString(16))

    // Verify that passportId matches scopedNullifier (should be the same)
    console.log("Do passport ID and scoped nullifier match?", passportId === scopedNullifier)

    // Prepare the inputs for the add_zkID method
    const circuitInputs = {
      vkeys: {
        vkey_a: vkeys.vkey_a,
        vkey_b: vkeys.vkey_b,
        vkey_c: vkeys.vkey_c,
        vkey_d: vkeys.vkey_d,
      },
      proofs: {
        proof_a: proofs.proof_a,
        proof_b: proofs.proof_b,
        proof_c: proofs.proof_c,
        proof_d: proofs.proof_d,
      },
      public_inputs: {
        input_a: public_inputs.input_a,
        input_b: public_inputs.input_b,
        input_c: public_inputs.input_c,
        input_d: public_inputs.input_d,
      },
    }

    console.log("Calling add_zkID with passport ID:", passportId.toString())

    // Print public inputs in hexadecimal format
    console.log("public inputs (hex): ", {
      input_a: public_inputs.input_a.map((v) => "0x" + v.toString(16)),
      input_b: public_inputs.input_b.map((v) => "0x" + v.toString(16)),
      input_c: public_inputs.input_c.map((v) => "0x" + v.toString(16)),
      input_d: public_inputs.input_d.map((v) => "0x" + v.toString(16)),
    })

    // Verify that the contract check will pass:
    // assert(circuitInputs.public_inputs.input_a[1] == circuitInputs.public_inputs.input_b[0])
    // assert(circuitInputs.public_inputs.input_b[1] == circuitInputs.public_inputs.input_c[0])
    // assert(circuitInputs.public_inputs.input_c[1] == circuitInputs.public_inputs.input_d[0])
    // assert(circuitInputs.public_inputs.input_d[1] == zk_id)
    console.log(
      "Contract assertion check 1:",
      public_inputs.input_a[1] === public_inputs.input_b[0],
    )
    console.log(
      "Contract assertion check 2:",
      public_inputs.input_b[1] === public_inputs.input_c[0],
    )
    console.log(
      "Contract assertion check 3:",
      public_inputs.input_c[1] === public_inputs.input_d[0],
    )
    console.log("Contract assertion check 4:", public_inputs.input_d[1] === passportId)

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await pxe.getCurrentBaseFees(),
    })

    options = {
      fee: {
        paymentMethod,
        gasSettings,
      },
    }

    // Call the add_zkID method
    // const receipt = await userContract.methods.verify_zkID(circuitInputs, passportId, true, false).send({ fee: { paymentMethod } }).wait()
    const tx = await identityRegistryService.add_zkID(user, circuitInputs, passportId, options)

    await tx.txPromise

    await sendEmptyTxs(user, pxe, 1)

    await expect(
      userContract.methods.remove_zkID_with_address().send({ fee: { paymentMethod } }).wait(),
    ).rejects.toThrowError(/app_logic_reverted/i)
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
    const receipt = await userContract.methods
      .verify_zkID(formattedProofs, passportId, true, false)
      .send({ fee: { paymentMethod } })
      .wait()

    // await sendEmptyTxs(user, pxe, 0)

    // Verify the transaction was successful
    expect(tx.txPromise).toBeDefined()

    console.log("Transaction successful:", tx.txHash.toString())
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

  it("should remove the zkPassport ID from the registry", async () => {
    // const receipt = await userContract.methods.remove_zkID_with_address().send({ fee: { paymentMethod } }).wait()
    const tx = await identityRegistryService.remove_zkID_with_address(user, options)
    await tx.txPromise

    expect(tx.txPromise).toBeDefined()
    const receipt = await userContract.methods
      .remove_zkID_with_address()
      .send({ fee: { paymentMethod } })
      .wait()
    //this will fail as the passport id is going to be 0
    expect(receipt.status).toBe("success")

    await sendEmptyTxs(user, pxe, 1)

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

  it.skip("should fail to check random address", async () => {
    const randomAddress = AztecAddress.fromString(
      "0x2e534437f0ed096274dbb46ce906d424e103bc5f78672f3dfbcf8cccd44d6668",
    )
    const zkPassportID = await userContract.methods.is_valid_address(randomAddress).simulate()
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(false)
  })

  it.skip("should fail to check random zkPassport ID", async () => {
    const randomZkPassportID = Fr.fromString(
      "11114995167492546879752369067573088086089180667191915329873468140916154542171",
    )
    const zkPassportID = await userContract.methods.is_valid_zkID(randomZkPassportID).simulate()
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(false)
  })
})
