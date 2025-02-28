//This is a test with a modified kernal account to have the option to add the email during creation of the account.

import { beforeAll, it, describe, expect, beforeEach } from "vitest"
import {
  EcdsaK256ModuleContract,
  EmailRegistryContract,
  KernelAccountContract,
  KernelAccountContractArtifact,
} from "../../src/artifacts/index.js"
import {
  AccountManager,
  AccountWalletWithSecretKey,
  AztecAddress,
  BatchCall,
  createPXEClient,
  Fr,
  NoFeePaymentMethod,
  PXE,
  SendMethodOptions,
  DeployOptions,
  FunctionCall,
  DeployMethod,
} from "@aztec/aztec.js"
// import { DeployAccountMethod } from "@aztec/aztec.js/account_manager/deploy_account_method"
import { SANDBOX_URL } from "../constants.js"
import { createAccount, getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import {
  bytesToFields,
  emailToFixedByteArray,
  JwtInput,
  prepareJwtFromGoogle,
  registerEmail,
  sendSubHashToBackend,
  getSubHashFromBackend,
} from "../../src/email/emailRegistrytest.js"
import { PublicKeyRegistry } from "../../src/email/PublicKeyRegistrytest.js"
import { EmailRegistryService } from "../../../backend/src/services/EmailRegistryService"
import { fetchGooglePublicKeys } from "../../../backend/src/utils/helpers"
import dotenv from "dotenv"
import { sendEmptyTxs } from "../../src/kernel/utils/helper.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EcdsaKEmailAuthenticator } from "../../src/kernel/authenticators/email/EcdsaKEmailAuthenticator.js"
import { KernelAccountWalletWithKey } from "../../src/kernel/KernelAccountWalletWithKey.js"
import { KernelEmailContractClass } from "../../src/kernel/authenticators/email/KernelEmailContractClass.js"
import { KernelAccountWithEmail } from "../../src/kernel/authenticators/email/KernelAccounttWithEmail.js"
import {
  KernelAccountWithEmailContract,
  KernelAccountWithEmailContractArtifact,
} from "../../src/artifacts/KernelAccountWithEmail.js"
import { GasSettings } from "@aztec/circuits.js"
import { EmailAuthenticatorInterface } from "../../src/kernel/authenticators/email/interfaces.js"
import { skaleTitan } from "viem/chains"
dotenv.config()

describe("deploy email in account constructor", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let user: AccountWalletWithSecretKey
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let ecdsaAuthWitnessProvider: EmailAuthenticatorInterface
  let kernelAccount: KernelAccountWalletWithKey
  let kernelAccountContract: KernelAccountContract
  let jwt: string
  let jwt2: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let processedJwt2: any
  let zeroJWT: any
  let ecdsaSigningKey: Buffer
  let secretKey: Fr
  let accountManager: AccountManager
  const SALT = Fr.random()
  let registryDeployer: AccountWalletWithSecretKey
  let deployedAddress: AztecAddress
  let deployer: AccountWalletWithSecretKey
  let deployedAccount: AccountWalletWithSecretKey
  let subHash: string
  let subHash2: string
  let preEmailHash: bigint
  let preEmailHash2: bigint

  beforeAll(async () => {
    pxe = createPXEClient(SANDBOX_URL)
    registryDeployer = await createAccount(pxe)
    user = await createAccount(pxe)
    //For this test you will have to put in your own JWT.
    jwt = process.env.JWT!
    jwt2 = process.env.JWT2!
    zeroJWT = {
      header_and_payload: {
        // Changed from 863 to 864 to account for zero-based indexing
        storage: new Array(864).fill(1),
        len: 863, // Keep len at 863 as that's the expected length
      },
      // For payload_json, we use 716 elements
      payload_json: new Array(716).fill(1),
      signature_limbs: new Array(18).fill("1"),
      jwt_iat: 0,
      public_key_e: "0",
      public_key_limbs: new Array(18).fill("0"),
      public_key_redc_limbs: new Array(18).fill("0"),
      jwk_id: "0x0000000000000000000000000000000000000000000000000000000000000000",
      jwt_nonce: new Array(64).fill(0),
      email_bytes: new Uint8Array(64).fill(0),
    }

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService()
    await emailRegistryService.initialize()
    emailRegistryContract = await emailRegistryService.getOrDeployContract()
    emailRegistryAddress = emailRegistryContract.address

    // Update Google public keys using the service
    await emailRegistryService.updateContractJWK_ID(emailRegistryContract)

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2Result = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    processedJwt = processedJwt1.input
    processedJwt2 = processedJwt2Result.input
    // Convert subHash to hex string format for storage
    subHash = "0x" + BigInt(processedJwt1.subHash).toString(16)
    subHash2 = "0x" + BigInt(processedJwt2Result.subHash).toString(16)

    // Calculate email hashes for backend storage
    const emailFields = bytesToFields(processedJwt.email_bytes)
    preEmailHash = await poseidon2Hash(emailFields)
    const emailFields2 = bytesToFields(processedJwt2.email_bytes)
    preEmailHash2 = await poseidon2Hash(emailFields2)

    // Store sub hashes in backend
    await sendSubHashToBackend(preEmailHash, subHash)
    await sendSubHashToBackend(preEmailHash2, subHash2)

    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    // await advanceBlockBy2(pxe)
    await sendEmptyTxs(registryDeployer!, 4)
  })

  it("should deploy the account and register the email in one transaction", async () => {
    deployer = (await getDeployedTestAccountsWallets(pxe))[0]
    console.log("deployer address: ", deployer.getAddress())

    // deploy Validators
    ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
      .contract

    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    ecdsaAuthWitnessProvider = new EcdsaKEmailAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
      true,
      emailRegistryAddress,
      processedJwt,
    )

    secretKey = Fr.random()
    console.log("secretKey: ", secretKey.toString())

    //need to make the kernel account and batch with the email registry
    const SALT = Fr.random()

    const kernelAccountWithEmailContractClass = new KernelEmailContractClass(
      ecdsaAuthWitnessProvider,
      true,
      emailRegistryAddress,
      processedJwt,
    )

    const accountManager = await AccountManager.create(
      pxe,
      secretKey,
      kernelAccountWithEmailContractClass,
      SALT,
    )

    const kernelAccountWithEmail = new KernelAccountWalletWithKey(
      pxe,
      new KernelAccountWithEmail(
        ecdsaAuthWitnessProvider,
        await accountManager.getCompleteAddress(),
        true,
        await pxe.getNodeInfo(),
        emailRegistryAddress,
        processedJwt,
      ),
      secretKey,
      SALT,
    )

    deployedAddress = await (await accountManager.getCompleteAddress()).address
    deployedAccount = await accountManager.getWallet()

    console.log(
      "KernelAccountWalletWithKey instantiated: ",
      kernelAccountWithEmail.getAddress().toString(),
    )

    await accountManager.register()

    let options: SendMethodOptions | undefined = undefined
    const fees = await pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })
    const paymentMethod = new NoFeePaymentMethod()
    options = {
      fee: { gasSettings, paymentMethod },
    }

    try {
      const args = await ecdsaAuthWitnessProvider.getDeploymentArgs()
      if (!args) throw new Error("Failed to get deployment args")

      console.log("Deployment args in test:", args)

      // Following the same pattern as createKernelAccountWallet
      const deployTx = await KernelAccountWithEmailContract.deployWithPublicKeys(
        accountManager.getInstance().publicKeys,
        deployer,
        args[0] as AztecAddress, // authenticator_address
        args[1] as Fr[], // signing_pubkeys
        true, // addingEmail
        emailRegistryAddress,
        processedJwt,
      )
        .send({
          ...options,
          contractAddressSalt: SALT,
          universalDeploy: true,
        })
        .wait()

      console.log("deployTx: ", deployTx.txHash.toString())

      // just to make sure shared mutable state is updated for testing in local sandbox
      await sendEmptyTxs(deployer, 5)

      expect(deployTx.txHash).toBeDefined()
    } catch (error) {
      console.error("Deploy failed with error:", error)
      if (error.response) {
        console.error("Response details:", error.response)
      }
      throw error
    }
  })

  it("checks the email in the registry is linked to the correct address", async () => {
    // Get the email bytes from the processed JWT
    const emailBytes = processedJwt.email_bytes

    // Convert email bytes to fields for hashing
    const emailFields = bytesToFields(emailBytes)

    // Hash the email fields using Poseidon
    const preEmailHash = await poseidon2Hash(emailFields)

    // Get the subHash from the backend
    const retrievedSubHash = await getSubHashFromBackend(preEmailHash)
    expect(retrievedSubHash).toBe(subHash) // subHash is already in the correct format

    // Calculate final email hash using retrieved subHash
    const emailHash = await poseidon2Hash([BigInt(retrievedSubHash), preEmailHash])

    // Get the associated address from the registry
    const associatedAddress = await emailRegistryContract
      .withWallet(deployer)
      .methods.get_associated_address(emailHash)
      .simulate()
    console.log("Associated address: ", associatedAddress.toString())

    // Get the kernel account's address that we just deployed
    const expectedAddress = await deployedAddress.toString()

    //make sure it is not the deployer address
    expect(associatedAddress.toString()).not.toBe(deployer.getAddress().toString())
    // Check that they match
    expect(associatedAddress.toString()).to.equal(expectedAddress.toString())
  })

  it("changes the email", async () => {
    // Calculate old email hash using stored subHash
    const emailBytes = processedJwt.email_bytes
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = await poseidon2Hash(emailFields)
    const retrievedSubHash = await getSubHashFromBackend(preEmailHash)
    const emailHash = await poseidon2Hash([BigInt(retrievedSubHash), preEmailHash])

    const intentAction = {
      caller: deployedAddress,
      action: emailRegistryContract.methods.change_email(emailHash, processedJwt2),
    }

    await deployedAccount.createAuthWit(intentAction)

    console.log("Sending empty transactions...")
    await sendEmptyTxs(deployedAccount, 4)

    console.log("Attempting to change email...")
    const update = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.change_email(emailHash, processedJwt2)
      .send()
      .wait()
    expect(update).toBeDefined()

    console.log("Sending post-update empty transactions...")
    await sendEmptyTxs(deployedAccount, 4)

    // Check the new email is registered
    const newEmailBytes = processedJwt2.email_bytes
    const newEmailFields = bytesToFields(newEmailBytes)
    const newPreEmailHash = await poseidon2Hash(newEmailFields)
    const newRetrievedSubHash = await getSubHashFromBackend(newPreEmailHash)
    const newEmailHash = await poseidon2Hash([BigInt(newRetrievedSubHash), newPreEmailHash])

    const newAddress = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.get_associated_address(newEmailHash)
      .simulate()
    console.log("New Address: ", newAddress.toString())
    expect(newAddress.toString()).toBe(deployedAddress.toString())

    console.log("Deployed Account Address:", deployedAccount.getAddress().toString())
    console.log("Email Registry Address:", emailRegistryContract.address.toString())
    console.log("Auth Witness Provider Address:", ecdsaAuthenticatorContract.address.toString())
  })

  it("removes the email", async () => {
    // Calculate email hash using stored subHash
    const emailBytes = processedJwt2.email_bytes
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = await poseidon2Hash(emailFields)
    const retrievedSubHash = await getSubHashFromBackend(preEmailHash)
    const emailHash = await poseidon2Hash([BigInt(retrievedSubHash), preEmailHash])

    console.log("Email hash to remove:", emailHash.toString())
    console.log("Deployed account address:", deployedAddress.toString())

    // Verify ownership before attempting removal
    console.log("Checking current owner...")
    const currentOwner = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.get_associated_address(emailHash)
      .simulate()
    console.log("Current owner:", currentOwner.toString())

    // Create intent action for removal
    const intentAction = {
      caller: deployedAddress,
      action: emailRegistryContract.methods.remove_email(emailHash),
    }

    console.log("Creating auth witness...")
    await deployedAccount.createAuthWit(intentAction)

    const result = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.remove_email(emailHash)
      .send()
      .wait()
    expect(result).toBeDefined()

    //check the address
    await expect(
      emailRegistryContract!
        .withWallet(deployedAccount)
        .methods.get_associated_address(emailHash)
        .simulate(),
    ).rejects.toThrow()
  })

  it("should deploy the account without email", async () => {
    // deployer = (await getDeployedTestAccountsWallets(pxe))[0]
    // console.log("deployer address: ", deployer.getAddress())

    // deploy Validators
    // console.log("Deploying ECDSA authenticator contract...")
    // ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
    //   .contract
    // console.log("ECDSA authenticator deployed at:", ecdsaAuthenticatorContract.address.toString())

    console.log("Creating ECDSA Email Authenticator...")
    const ecdsaAuthWitnessProvider2 = new EcdsaKEmailAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
      false,
      emailRegistryAddress,
      processedJwt,
    )

    secretKey = Fr.random()
    console.log("secretKey: ", secretKey.toString())

    const SALT = Fr.random()

    console.log("Creating Kernel Account Contract Class...")
    const kernelAccountWithEmailContractClass = new KernelEmailContractClass(
      ecdsaAuthWitnessProvider2,
      false,
      emailRegistryAddress,
      processedJwt,
    )

    console.log("Creating Account Manager...")
    const accountManager = await AccountManager.create(
      pxe,
      secretKey,
      kernelAccountWithEmailContractClass,
      SALT,
    )
    console.log("Account Manager created")

    console.log("Creating Kernel Account Wallet...")
    const kernelAccountWithEmail = new KernelAccountWalletWithKey(
      pxe,
      new KernelAccountWithEmail(
        ecdsaAuthWitnessProvider2,
        await accountManager.getCompleteAddress(),
        false,
        await pxe.getNodeInfo(),
        emailRegistryAddress,
        processedJwt,
      ),
      secretKey,
      SALT,
    )

    const deployedAddress2 = await (await accountManager.getCompleteAddress()).address
    const deployedAccount2 = await accountManager.getWallet()

    expect(deployedAccount2).toBeDefined()
    expect(deployedAddress2).toBeDefined()

    console.log(
      "Kernel Account Wallet instantiated at:",
      kernelAccountWithEmail.getAddress().toString(),
    )
    await accountManager.register()

    console.log("Setting up deployment options...")
    let options: SendMethodOptions | undefined = undefined
    const fees = await pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })
    const paymentMethod = new NoFeePaymentMethod()
    options = {
      fee: { gasSettings, paymentMethod },
    }

    try {
      console.log("Getting deployment arguments...")
      const args = await ecdsaAuthWitnessProvider.getDeploymentArgs()
      if (!args) throw new Error("Failed to get deployment args")

      console.log("Deploying Kernel Account Contract...")
      const deployTx = await KernelAccountWithEmailContract.deployWithPublicKeys(
        accountManager.getInstance().publicKeys,
        deployer,
        args[0] as AztecAddress,
        args[1] as Fr[],
        false,
        emailRegistryAddress,
        processedJwt,
      )
        .send({
          ...options,
          contractAddressSalt: SALT,
          universalDeploy: true,
        })
        .wait()

      console.log("Deploy transaction successful!")

      expect(deployTx.txHash).toBeDefined()
      console.log("=== Account Deployment Without Email Completed ===\n")
    } catch (error) {
      console.error("\n=== Deployment Failed ===")
      console.error("Error type:", error.constructor.name)
      console.error("Error message:", error.message)
      if (error.response) {
        console.error("Response status:", error.response.status)
        console.error("Response data:", error.response.data)
      }
      if (error.stack) {
        console.error("Stack trace:", error.stack)
      }
      throw error
    }
  })

  // Add test to verify Google public key management
  it("has valid Google public keys", async () => {
    // Get the current Google public keys
    const hashFields = await fetchGooglePublicKeys()

    // Verify each key is valid in the contract
    for (const hash of hashFields) {
      const isValid = await emailRegistryContract!
        .withWallet(deployer)
        .methods.is_valid_jwk(hash)
        .simulate()
      expect(isValid).toBe(true)
    }
  })
})

//TODO: pass in a fake processedJWT,
