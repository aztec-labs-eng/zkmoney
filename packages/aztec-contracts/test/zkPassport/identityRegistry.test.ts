//need to add in some fixture data,
//will use my own originally
//can have a test later that includes the helper functions
//that process the data.

import { getDeployedTestAccountsWallets, deployFundedSchnorrAccount } from "@aztec/accounts/testing"
import { AccountWalletWithSecretKey, AztecAddress, AztecNode, ContractArtifact, createPXEClient, deriveKeys, Fr, PXE, SendMethodOptions } from "@aztec/aztec.js"
import { beforeAll, describe, expect, it } from "vitest"
import { IdentityRegistryContract } from "../../src/artifacts/IdentityRegistry"
import * as fs from 'fs'
import * as path from 'path'
import { getProofsFromFixture, getVkeysFromFixture } from "../fixtures/zkPassport/zkPassportFixtures"
import { ultraVkToFields, proofToFields } from "@zkpassport/utils"
import { ZKPassportHelper } from "../../src/identity/ZkPassportHelper"
import { getSponsoredFeePaymentMethod, SponsoredFeePaymentMethod } from "../../src/fee/sponsored_feepayment_method"
import { sendEmptyTxs } from "../../src/utils"
import { ContractService } from "../../src/artifacts/ContractService"
import { createAztecNode } from "../helper"
import { IdentityRegistryService } from "../../src/identity/identityRegistryService"
import { GasSettings } from "@aztec/stdlib/gas"


describe("ZkPassport Proof Verification", () => {
  let pxe: PXE
  let identityRegistryContract: IdentityRegistryContract
  let identityRegistryAddress: AztecAddress
  let identityRegistryDeployer: AccountWalletWithSecretKey
  let user: AccountWalletWithSecretKey
  let deployer: AccountWalletWithSecretKey
  let userContract: IdentityRegistryContract
  let passportId: bigint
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


  const SANDBOX_URL = "http://localhost:8080"

  beforeAll(async () => {
    pxe = await createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    user = (await getDeployedTestAccountsWallets(pxe))[1]
    contractService = ContractService.getInstance(node, pxe, "sandbox")

    deployer = (await getDeployedTestAccountsWallets(pxe))[0]
    deployerAddress = deployer.getAddress()

    //new identity registry service
    identityRegistryService = new IdentityRegistryService(
      deployer
    )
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
    const vkeys = await getVkeysFromFixture();
    console.log("vkeys: ", vkeys);
    vkey_a = vkeys.vkey_a;
    vkey_b = vkeys.vkey_b;
    vkey_c = vkeys.vkey_c;
    vkey_d = vkeys.vkey_d;

    expect(vkeys).toBeDefined();
    expect(vkeys.vkey_a).toHaveLength(128);
    expect(vkeys.vkey_b).toHaveLength(128);
    expect(vkeys.vkey_c).toHaveLength(128);
    expect(vkeys.vkey_d).toHaveLength(128);
  })

  it("should load and format the proof data correctly", async () => {
    // Get the proof data
    const { proofs, public_inputs } = await getProofsFromFixture();
    proofa = proofs.proof_a;
    proofb = proofs.proof_b;
    proofc = proofs.proof_c;
    proofd = proofs.proof_d;

    expect(proofa.length).toBe(456);
    expect(proofb.length).toBe(456);
    expect(proofc.length).toBe(456);
    expect(proofd.length).toBe(456);

    public_inputs_a = public_inputs.input_a;
    public_inputs_b = public_inputs.input_b;
    public_inputs_c = public_inputs.input_c;
    public_inputs_d = public_inputs.input_d;

    expect(public_inputs_a.length).toBe(2);
    expect(public_inputs_b.length).toBe(2);
    expect(public_inputs_c.length).toBe(2);
    expect(public_inputs_d.length).toBe(2);
    
  })

  it("remove_zkID fails when no zkID is found ", async () => {
    //get artifact
    artifact = await contractService.getArtifactForContract("identityRegistry")

    //get contract instance
    userContract = await contractService.getContractInstanceWithArtifactandAddress(identityRegistryAddress, user, artifact)

    await expect(userContract.methods.remove_zkID_with_address().send({ fee: { paymentMethod } }).wait()).rejects.toThrowError(/No zkID found for address/i)
  })

  it("should add a zkPassport ID to the registry", async () => {
    // Get the verification keys and proofs
    const vkeys = await getVkeysFromFixture()
    const { proofs, public_inputs, scopedNullifier } = await getProofsFromFixture()
    
    // Examine the raw proof file C directly
    const fixtureDir = path.resolve(__dirname, '..', 'fixtures', 'zkPassport')
    const proofCPath = path.join(fixtureDir, '3_data_check_integrity_sha256_proof.json')
    const proofCData = JSON.parse(fs.readFileSync(proofCPath, 'utf8'))
    
    console.log("Full raw public inputs for circuit C (integrity check):")
    console.log(proofCData.publicInputs)
    console.log("Raw length:", proofCData.publicInputs.length)
    
    // Examine the raw proof file D directly to get the scoped nullifier
    const proofDPath = path.join(fixtureDir, '4_disclose_some_bytes_proof.json')
    const proofDData = JSON.parse(fs.readFileSync(proofDPath, 'utf8'))
    const dPublicInputs = proofDData.publicInputs
    
    console.log("Full raw public inputs for circuit D (disclose):")
    console.log("Total inputs:", dPublicInputs.length)
    
    if (dPublicInputs.length > 0) {
      const lastElement = dPublicInputs[dPublicInputs.length - 1]
      console.log("Last element of proof D's publicInputs (should be scoped nullifier):", lastElement)
      
      // If there are at least 5 elements, show the last 5
      if (dPublicInputs.length >= 5) {
        console.log("Last 5 elements of D public inputs:")
        for (let i = dPublicInputs.length - 5; i < dPublicInputs.length; i++) {
          console.log(`Index ${i}: ${dPublicInputs[i]}`)
        }
      }
    }
    
    // Create a contract instance
    userContract = await contractService.getContractInstanceWithArtifactandAddress(identityRegistryAddress, user, artifact)
    
    // Define the passport ID - use the scoped nullifier from proof D
    // CRITICAL: The zk_id parameter MUST match the second element in public_inputs.input_d
    // According to contract: assert(circuitInputs.public_inputs.input_d[1] == zk_id, "scoped nullifier of proof_d does not match zk_id");
    passportId = public_inputs.input_d[1]; // This must be the scoped nullifier
    console.log("Using public_inputs.input_d[1] as passport ID:", passportId.toString())
    console.log("Passport ID in hex:", "0x" + passportId.toString(16))
    
    // Verify that passportId matches scopedNullifier (should be the same)
    console.log("Do passport ID and scoped nullifier match?", passportId === scopedNullifier);
    
    // Prepare the inputs for the add_zkID method
    const circuitInputs = {
      vkeys: {
        vkey_a: vkeys.vkey_a,
        vkey_b: vkeys.vkey_b,
        vkey_c: vkeys.vkey_c,
        vkey_d: vkeys.vkey_d
      },
      proofs: {
        proof_a: proofs.proof_a,
        proof_b: proofs.proof_b,
        proof_c: proofs.proof_c,
        proof_d: proofs.proof_d
      },
      public_inputs: {
        input_a: public_inputs.input_a,
        input_b: public_inputs.input_b,
        input_c: public_inputs.input_c,
        input_d: public_inputs.input_d
      }
    }
    
    console.log("Calling add_zkID with passport ID:", passportId.toString())
    
    // Print public inputs in hexadecimal format
    console.log("public inputs (hex): ", {
      input_a: public_inputs.input_a.map(v => "0x" + v.toString(16)),
      input_b: public_inputs.input_b.map(v => "0x" + v.toString(16)),
      input_c: public_inputs.input_c.map(v => "0x" + v.toString(16)),
      input_d: public_inputs.input_d.map(v => "0x" + v.toString(16))
    })
    
    // Verify that the contract check will pass:
    // assert(circuitInputs.public_inputs.input_a[1] == circuitInputs.public_inputs.input_b[0])
    // assert(circuitInputs.public_inputs.input_b[1] == circuitInputs.public_inputs.input_c[0])
    // assert(circuitInputs.public_inputs.input_c[1] == circuitInputs.public_inputs.input_d[0])
    // assert(circuitInputs.public_inputs.input_d[1] == zk_id)
    console.log("Contract assertion check 1:", public_inputs.input_a[1] === public_inputs.input_b[0]);
    console.log("Contract assertion check 2:", public_inputs.input_b[1] === public_inputs.input_c[0]);
    console.log("Contract assertion check 3:", public_inputs.input_c[1] === public_inputs.input_d[0]);
    console.log("Contract assertion check 4:", public_inputs.input_d[1] === passportId);

    const gasSettings = GasSettings.default({
      maxFeesPerGas: (await pxe.getCurrentBaseFees()),
    })

    options = {
      fee: {
        paymentMethod,
        gasSettings
      },
    }

    
    // Call the add_zkID method
    // const receipt = await userContract.methods.verify_zkID(circuitInputs, passportId, true, false).send({ fee: { paymentMethod } }).wait()
    const tx = await identityRegistryService.add_zkID(user, circuitInputs, passportId, options)

    await tx.txPromise



    await sendEmptyTxs(user, pxe, 1)
    
    // Verify the transaction was successful
    expect(tx.txPromise).toBeDefined()
    
    console.log("Transaction successful:", tx.txHash.toString())
  })

  it("should verify the zkPassport ID was added to the registry", async () => {
    const zkPassportID2= await identityRegistryService.is_valid_zkID(user, passportId)
    console.log("zkPassportID2: ", zkPassportID2)
    expect(zkPassportID2).toEqual(true)
    
    const addy = await identityRegistryService.get_address_from_zkID(user, passportId)
    console.log("addy: ", addy)
    expect(addy).toEqual(user.getAddress())

    const zkID = await identityRegistryService.get_zkID_from_address(user)
    console.log("zkID: ", zkID)
    expect(zkID).toEqual(passportId)
  })

  it("should remove the zkPassport ID from the registry", async () => {
    // const receipt = await userContract.methods.remove_zkID_with_address().send({ fee: { paymentMethod } }).wait()
    const tx = await identityRegistryService.remove_zkID_with_address(user, options)
    await tx.txPromise

    expect(tx.txPromise).toBeDefined()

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
    const randomAddress = AztecAddress.fromString("0x2e534437f0ed096274dbb46ce906d424e103bc5f78672f3dfbcf8cccd44d6668")
    const zkPassportID = await userContract.methods.is_valid_address(randomAddress).simulate();
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(false)
  })

  it.skip("should fail to check random zkPassport ID", async () => {
    const randomZkPassportID = Fr.fromString("11114995167492546879752369067573088086089180667191915329873468140916154542171")
    const zkPassportID = await userContract.methods.is_valid_zkID(randomZkPassportID).simulate();
    console.log("zkPassportID: ", zkPassportID)
    expect(zkPassportID).toEqual(false)
  })
})