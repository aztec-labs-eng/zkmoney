//This is a test with a modified kernal account to have the option to add the email during creation of the account.

import { beforeAll, it, describe, expect, beforeEach } from "vitest"
import { EcdsaK256ModuleContract, EmailRegistryContract } from "../../src/artifacts/index.js"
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

import { KernelEmailContractClass } from "../../src/kernel/authenticators/email/KernelEmailContractClass.js"
import { KernelAccountWithEmail } from "../../src/kernel/authenticators/email/KernelAccounttWithEmail.js"
import {
  KernelAccountWithEmailContract,
  KernelAccountWithEmailContractArtifact,
} from "../../src/artifacts/KernelAccountWithEmail.js"
import { GasSettings } from "@aztec/circuits.js"
import { EmailAuthenticatorInterface } from "../../src/kernel/authenticators/email/interfaces.js"
import { KernelAccountWalletWithKey } from "../../src/kernel/KernelAccountWalletWithKey.js"
dotenv.config()

describe("deploy email in account constructor", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let user: AccountWalletWithSecretKey
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let ecdsaAuthWitnessProvider: EmailAuthenticatorInterface
  let ecdsaAuthWitnessProviderEmail: EmailAuthenticatorInterface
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
    // Store subHash directly as it's already in the correct format
    subHash = processedJwt1.subHash
    subHash2 = processedJwt2Result.subHash

    // Calculate email hashes for backend storage
    const emailFields = bytesToFields(processedJwt.email_bytes)
    preEmailHash = await poseidon2Hash(emailFields)
    const emailFields2 = bytesToFields(processedJwt2.email_bytes)
    preEmailHash2 = await poseidon2Hash(emailFields2)

    // Store sub hashes in backend
    console.log("\n=== Storing SubHashes in beforeAll ===")
    console.log("preEmailHash:", preEmailHash.toString())
    console.log("subHash to store:", subHash)
    await sendSubHashToBackend(preEmailHash, subHash)
    await sendSubHashToBackend(preEmailHash2, subHash2)

    const storedSubHash = await getSubHashFromBackend(preEmailHash)
    console.log("Verified stored subHash:", storedSubHash)
    console.log("=== SubHash Storage Complete ===\n")

    // await advanceBlockBy2(pxe)
    await sendEmptyTxs(registryDeployer!, 3)
  })

  it.skip("should deploy the account without email", async () => {
    deployer = (await getDeployedTestAccountsWallets(pxe))[0]
    console.log("\n=== Test 1: No Email Deployment ===")
    console.log("Deployer address:", deployer.getAddress().toString())

    ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
      .contract
    console.log("ECDSA Authenticator deployed at:", ecdsaAuthenticatorContract.address.toString())

    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const ecdsaAuthWitnessProvider = new EcdsaKEmailAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )
    console.log("Auth Witness Provider created with authenticator")

    secretKey = Fr.random()
    const SALT = Fr.random()

    const kernelAccountWithEmailContractClass = new KernelEmailContractClass(
      ecdsaAuthWitnessProvider,
    )

    const accountManager = await AccountManager.create(
      pxe,
      secretKey,
      kernelAccountWithEmailContractClass,
      SALT,
    )
    console.log("Account Manager created")

    const completeAddress = await accountManager.getCompleteAddress()
    console.log("Complete Address:", {
      address: completeAddress.address.toString(),
      partialAddress: completeAddress.partialAddress.toString(),
    })

    const kernelAccountWithEmail = new KernelAccountWithEmail(
      ecdsaAuthWitnessProvider,
      await accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
    )
    console.log("Kernel Account Wallet created at:", kernelAccountWithEmail.getAddress().toString())

    const deployedAddress2 = await (await accountManager.getCompleteAddress()).address
    const deployedAccount2 = await accountManager.getWallet()
    console.log("Deployed Address:", deployedAddress2.toString())

    expect(deployedAccount2).toBeDefined()
    expect(deployedAddress2).toBeDefined()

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

      const deployMethod = new DeployMethod(
        accountManager.getInstance().publicKeys,
        deployer,
        KernelAccountWithEmailContractArtifact,
        KernelAccountWithEmailContract.at,
        [args[0] as AztecAddress, args[1] as Fr[]],
        "constructor_no_email",
      )

      const deployTx = await deployMethod
        .send({
          ...options,
          contractAddressSalt: SALT,
          universalDeploy: true,
        })
        .wait()

      console.log("Deploy transaction successful!")

      expect(deployTx).toBeDefined()
      console.log("=== Account Deployment Without Email Completed ===\n")
    } catch (error) {
      console.error("\n=== Deployment Failed ===")
      console.error("Error type:", error.constructor.name)
      console.error("Error message:", error.message)
      console.error("Full error object:", JSON.stringify(error, null, 2))
      if (error.response) {
        console.error("Response status:", error.response.status)
        console.error("Response data:", error.response.data)
      }
      if (error.stack) {
        console.error("Stack trace:", error.stack)
      }

      // Try to get more details about any contract-related errors
      try {
        console.log("\n=== Contract States at Error ===")
        const registryContract = await EmailRegistryContract.at(emailRegistryAddress, deployer)
        console.log("Email Registry Contract is still accessible")
        const authContract = await EcdsaK256ModuleContract.at(
          ecdsaAuthenticatorContract.address,
          deployer,
        )
        console.log("ECDSA Authenticator Contract is still accessible")
      } catch (e) {
        console.log("Failed to check contract states:", e.message)
      }

      throw error
    }
  })

  it("should deploy the account and register the email in one transaction", async () => {
    let deployer = (await getDeployedTestAccountsWallets(pxe))[0]
    console.log("\n=== Test 2: Email Account Deployment ===")
    console.log("Deployer address:", deployer.getAddress().toString())
    console.log("Email Registry Contract address:", emailRegistryAddress.toString())

    let ecdsaAuthenticatorContract2 = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
      .contract
    console.log("ECDSA Authenticator deployed at:", ecdsaAuthenticatorContract2.address.toString())

    let ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    let ecdsaAuthWitnessProviderEmail = new EcdsaKEmailAuthenticator(
      ecdsaAuthenticatorContract2.address,
      ecdsaSigningKey,
      emailRegistryAddress,
      processedJwt,
    )

    let secretKey2 = Fr.random()
    const SALT2 = Fr.random()

    const kernelAccountWithEmailContractClass2 = new KernelEmailContractClass(
      ecdsaAuthWitnessProviderEmail,
      emailRegistryAddress,
      processedJwt,
    )

    //ISSUE: the issue here is that this uses the default account constructor, this is not what we want.

    const accountManager2 = await AccountManager.create(
      pxe,
      secretKey2,
      kernelAccountWithEmailContractClass2,
      SALT2,
    )
    console.log("Account Manager created")
    const completeAddress2 = await accountManager2.getCompleteAddress()
    console.log("Complete Address:", {
      address: completeAddress2.address.toString(),
      partialAddress: completeAddress2.partialAddress.toString(),
    })

    const kernelAccountWithEmail = new KernelAccountWithEmail(
      ecdsaAuthWitnessProviderEmail,
      await accountManager2.getCompleteAddress(),
      await pxe.getNodeInfo(),
      emailRegistryAddress,
      processedJwt,
    )
    console.log("Kernel Account Wallet created at:", kernelAccountWithEmail.getAddress().toString())

    deployedAddress = await (await accountManager2.getCompleteAddress()).address
    deployedAccount = await accountManager2.getWallet()

    await pxe.registerAccount(secretKey2, completeAddress2.partialAddress)
    await pxe.registerContract({ instance: await accountManager2.getInstance() })
    await sendEmptyTxs(deployer, 3)

    expect(deployedAccount).toBeDefined()
    expect(deployedAddress).toBeDefined()

    console.log("\n=== Registering Account ===")
    await accountManager2.register()
    console.log("Account registered with Account Manager")

    let options: SendMethodOptions | undefined = undefined
    const fees = await pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })
    const paymentMethod = new NoFeePaymentMethod()
    options = {
      fee: { gasSettings, paymentMethod },
    }
    console.log("Deployment options configured")

    console.log("\n=== Creating Deploy Method ===")
    const deployArgs = await ecdsaAuthWitnessProviderEmail.getDeploymentArgs()

    try {
      const deployMethod = new DeployMethod(
        accountManager2.getInstance().publicKeys,
        deployer,
        KernelAccountWithEmailContractArtifact,
        KernelAccountWithEmailContract.at,
        [deployArgs[0], deployArgs[1], emailRegistryAddress, processedJwt],
        "constructor_email",
      )

      console.log("\n=== Executing Deployment ===")
      const deployTx = await deployMethod.send().wait()

      console.log("Deploy transaction completed:", deployTx.txHash.toString())

      expect(deployTx).toBeDefined()
    } catch (error) {
      console.error("Deployment failed:", error)
      throw error
    }
  })

  it.skip("checks the email in the registry is linked to the correct address", async () => {
    console.log("\n=== Checking Email Registry Linkage ===")

    // Before checking email in registry
    if (!deployedAddress) {
      throw new Error("Account not deployed successfully in previous test")
    }
    console.log("Deployed address to check:", deployedAddress.toString())

    // Get the email bytes from the processed JWT
    const emailBytes = processedJwt.email_bytes
    console.log("Email bytes present:", !!emailBytes)

    // Convert email bytes to fields for hashing
    const emailFields = bytesToFields(emailBytes)
    console.log("Email fields converted")

    // Hash the email fields using Poseidon
    const preEmailHash = await poseidon2Hash(emailFields)
    console.log("Pre-email hash calculated:", preEmailHash.toString())

    // Get the subHash from the backend
    const retrievedSubHash = await getSubHashFromBackend(preEmailHash)
    console.log("\n=== SubHash Verification ===")
    console.log("Retrieved subHash:", retrievedSubHash)
    console.log("Expected subHash:", subHash)
    console.log("Original processedJwt.subHash:", processedJwt.subHash)
    console.log("Original BigInt(processedJwt.subHash):", BigInt(processedJwt.subHash).toString(16))
    console.log("=== SubHash Verification Complete ===\n")
    expect(retrievedSubHash).toBe(subHash)

    // Calculate final email hash using retrieved subHash
    const emailHash = await poseidon2Hash([BigInt(retrievedSubHash), preEmailHash])
    console.log("Final email hash calculated:", emailHash.toString())

    console.log("\n=== Checking Registry Contract ===")

    // Get the associated address from the registry
    console.log("Getting associated address for email hash...")
    const registryWallet = await getDeployedTestAccountsWallets(pxe)
    const registryContract = await EmailRegistryContract.at(emailRegistryAddress, registryWallet[0])

    const associatedAddress = await registryContract.methods
      .get_associated_address(emailHash)
      .simulate()
    console.log("Associated address from registry:", associatedAddress.toString())

    // Get the kernel account's address that we just deployed
    const expectedAddress = await deployedAddress.toString()
    console.log("Expected address:", expectedAddress)

    //make sure it is not the deployer address
    expect(associatedAddress.toString()).not.toBe(deployer.getAddress().toString())
    // Check that they match
    expect(associatedAddress.toString()).to.equal(expectedAddress.toString())

    console.log("=== Email Registry Check Complete ===\n")
  })

  it.skip("changes the email", async () => {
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

  it.skip("removes the email", async () => {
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

  // Add test to verify Google public key management
  it.skip("has valid Google public keys", async () => {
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
