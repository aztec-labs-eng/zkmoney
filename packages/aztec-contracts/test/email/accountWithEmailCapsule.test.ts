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
import { serializeToFields } from "@aztec/foundation/serialize"
import { SANDBOX_URL, TIMEOUT } from "../constants.js"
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
import { EcdsaKEmailCapsuleAuthenticator } from "../../src/kernel/authenticators/emailCapsule/EcdsaKEmailCapsuleAuthenticator.js"
import { KernelEmailCapsuleContractClass } from "../../src/kernel/authenticators/emailCapsule/KernelEmailCapsuleContractClass.js"
import { KernelAccountWithEmailCapsule } from "../../src/kernel/authenticators/emailCapsule/KernelAccountWithEmailCapsule.js"
import { KernelAccountWithEmailCapsuleContract } from "../../src/artifacts/KernelAccountWithEmailCapsule.js"
import { KernelEmailContractClass } from "../../src/kernel/authenticators/email/KernelEmailContractClass.js"
import { KernelAccountWithEmail } from "../../src/kernel/authenticators/email/KernelAccounttWithEmail.js"
import { GasSettings } from "@aztec/circuits.js"
import { EmailAuthenticatorInterface } from "../../src/kernel/authenticators/email/interfaces.js"
import { EmailCapsuleAuthenticatorInterface } from "../../src/kernel/authenticators/emailCapsule/interfaces.js"
import { KernelAccountWalletWithKey } from "../../src/kernel/KernelAccountWalletWithKey.js"
dotenv.config()

describe("deploy email in account constructor", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let user: AccountWalletWithSecretKey
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let ecdsaAuthWitnessProvider: EmailAuthenticatorInterface
  let ecdsaAuthWitnessProviderEmail: EmailAuthenticatorInterface
  let ecdsaAuthWitnessProviderEmailCapsule: EmailCapsuleAuthenticatorInterface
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
  let calculatedSubHash: string
  let subHashBigInt: bigint
  let calculatedSubHash2: string
  let subHashBigInt2: bigint

  beforeAll(async () => {
    pxe = createPXEClient(SANDBOX_URL)
    registryDeployer = await createAccount(pxe)
    user = await createAccount(pxe)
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
    subHash = processedJwt1.subHash
    subHash2 = processedJwt2Result.subHash

    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    await sendEmptyTxs(registryDeployer!, 4)

    deployedAccount = await createAccount(pxe)
    deployedAddress = deployedAccount.getAddress()

    calculatedSubHash = subHash
    subHashBigInt = BigInt(subHash)
    calculatedSubHash2 = subHash2
    subHashBigInt2 = BigInt(subHash2)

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

  it.skip("should deploy the account without using email capsules", async () => {
    deployer = (await getDeployedTestAccountsWallets(pxe))[0]
    console.log("\n=== Test: Account Deployment Without Email Capsules ===")
    console.log("Deployer address:", deployer.getAddress().toString())

    ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
      .contract
    console.log("ECDSA Authenticator deployed at:", ecdsaAuthenticatorContract.address.toString())

    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    // Create the authenticator with addingEmail explicitly set to false
    ecdsaAuthWitnessProviderEmailCapsule = new EcdsaKEmailCapsuleAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
      false, // Set addingEmail to false to skip capsule usage
    )
    console.log("Email Capsule Auth Witness Provider created with addingEmail=false")

    // Create the contract class with the authenticator
    const contractClass = new KernelEmailCapsuleContractClass(
      ecdsaAuthWitnessProviderEmailCapsule,
      false, // Explicitly set addingEmail to false in the contract class
    )
    console.log("Contract class created with addingEmail=false")

    const secretKey = Fr.random()
    const SALT = Fr.random()

    const accountManager = await AccountManager.create(pxe, secretKey, contractClass, SALT)
    console.log("Account manager created")

    // Create a KernelAccountWithEmailCapsule instance
    const kernelAccountWithEmailCapsule = new KernelAccountWithEmailCapsule(
      ecdsaAuthWitnessProviderEmailCapsule,
      await accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
    )
    console.log("KernelAccountWithEmailCapsule instance created")

    const deployedAddress = await (await accountManager.getCompleteAddress()).address
    const deployedAccount = await accountManager.getWallet()

    console.log("Deployed Address:", deployedAddress.toString())

    expect(deployedAccount).toBeDefined()
    expect(deployedAddress).toBeDefined()

    // Register the account
    console.log("Registering account...")
    await accountManager.register()
    console.log("Account registered successfully")

    // Verify the account was deployed correctly
    const contract = await KernelAccountWithEmailCapsuleContract.at(
      deployedAddress,
      deployedAccount,
    )
    expect(contract).toBeDefined()
    console.log("Contract instance created successfully")

    //deploy with public keys
    const args = await ecdsaAuthWitnessProviderEmailCapsule.getDeploymentArgs()
    if (!args) throw new Error("Failed to get deployment args")
    console.log("Deployment args:", args)

    let options: SendMethodOptions | undefined = undefined
    const fees = await pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })
    const paymentMethod = new NoFeePaymentMethod()
    options = { fee: { gasSettings, paymentMethod } }

    const deployTx = await KernelAccountWithEmailCapsuleContract.deployWithPublicKeys(
      accountManager.getInstance().publicKeys,
      deployer,
      args[0],
      args[1],
      args[2],
    )
      .send({
        ...options,
        contractAddressSalt: SALT,
        universalDeploy: true,
      })
      .wait()
    console.log("Deploy transaction successful!")
    expect(deployTx.txHash).toBeDefined()
    expect(deployTx.txHash.toString()).not.toBe("")
    await sendEmptyTxs(deployer!, 5)
  })

  it(
    "should deploy the account with email capsule",
    async () => {
      deployer = (await getDeployedTestAccountsWallets(pxe))[0]
      console.log("\n=== Test: Email Capsule Deployment ===")
      console.log("Deployer address:", deployer.getAddress().toString())

      ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
        .contract
      console.log("ECDSA Authenticator deployed at:", ecdsaAuthenticatorContract.address.toString())

      ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

      // Create the authenticator with addingEmail set to true from the start
      ecdsaAuthWitnessProviderEmailCapsule = new EcdsaKEmailCapsuleAuthenticator(
        ecdsaAuthenticatorContract.address,
        ecdsaSigningKey,
        true, // Set addingEmail to true from the start
      )

      // Now serialize the flattened array
      const serializedJwtCapsule = serializeJwtForCapsule(processedJwt)

      console.log("Serialized JWT capsule:", serializedJwtCapsule)

      // Add the structured JWT capsule to the PXE

      // For backward compatibility
      if (typeof globalThis.capsules === "undefined") {
        globalThis.capsules = []
      }

      // Store the capsules in the global variable
      const emailRegistryCapsule = [emailRegistryAddress.toField()]
      globalThis.capsules = [emailRegistryCapsule, serializedJwtCapsule]
      console.log("Added capsules to global store for backward compatibility")

      console.log("Added capsule data to authenticator")

      // Create the contract class with the authenticator
      const contractClass = new KernelEmailCapsuleContractClass(
        ecdsaAuthWitnessProviderEmailCapsule,
      )

      const secretKey = Fr.random()
      const SALT = Fr.random()

      // Add capsules in the correct order: first email registry address, then JWT data
      // This matches the order in which the contract pops them
      await deployer.addCapsule(serializedJwtCapsule)
      console.log("✅ Successfully added JWT data capsule to PXE")

      await deployer.addCapsule([emailRegistryAddress.toField()])
      console.log("✅ Successfully added email registry address capsule to PXE")

      const accountManager = await AccountManager.create(pxe, secretKey, contractClass, SALT)

      // Create a KernelAccountWithEmailCapsule instance
      const kernelAccountWithEmailCapsule = new KernelAccountWithEmailCapsule(
        ecdsaAuthWitnessProviderEmailCapsule,
        await accountManager.getCompleteAddress(),
        await pxe.getNodeInfo(),
      )

      const deployedAddress2 = await (await accountManager.getCompleteAddress()).address
      const deployedAccount2 = await accountManager.getWallet()
      console.log("Deployed Address:", deployedAddress2.toString())

      await deployedAccount2.addCapsule(serializedJwtCapsule)
      console.log("✅ Successfully added JWT data capsule to PXE")

      await deployedAccount2.addCapsule([emailRegistryAddress.toField()])
      console.log("✅ Successfully added email registry address capsule to PXE")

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

      const args = await ecdsaAuthWitnessProviderEmailCapsule.getDeploymentArgs()
      if (!args) throw new Error("Failed to get deployment args")

      const deployTx = await KernelAccountWithEmailCapsuleContract.deployWithPublicKeys(
        accountManager.getInstance().publicKeys,
        deployer,
        args[0],
        args[1],
        args[2],
      )
        .send({
          ...options,
          contractAddressSalt: SALT,
          universalDeploy: true,
        })
        .wait()

      console.log("Deploy transaction successful!")

      expect(deployTx.txHash).toBeDefined()
      expect(deployTx.txHash.toString()).not.toBe("")
    },
    TIMEOUT,
  )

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

export function serializeJwtForCapsule(jwtInput: JwtInput): Fr[] {
  // Create a flat array of values that matches the JWTInput structure's deserialization
  const jwtFields: any[] = []

  // For BoundedVec, first add the length
  jwtFields.push(jwtInput.header_and_payload.len)

  // Then add the storage array
  for (let i = 0; i < jwtInput.header_and_payload.storage.length; i++) {
    jwtFields.push(Number(jwtInput.header_and_payload.storage[i] || 0))
  }

  // Add payload_json
  for (let i = 0; i < jwtInput.payload_json.length; i++) {
    jwtFields.push(Number(jwtInput.payload_json[i] || 0))
  }

  // Add signature_limbs
  for (let i = 0; i < jwtInput.signature_limbs.length; i++) {
    jwtFields.push(BigInt(jwtInput.signature_limbs[i] || "0"))
  }

  // Add jwt_iat
  jwtFields.push(jwtInput.jwt_iat)

  // Add public_key_e
  jwtFields.push(BigInt(jwtInput.public_key_e))

  // Add public_key_limbs
  for (let i = 0; i < jwtInput.public_key_limbs.length; i++) {
    jwtFields.push(BigInt(jwtInput.public_key_limbs[i] || "0"))
  }

  // Add public_key_redc_limbs
  for (let i = 0; i < jwtInput.public_key_redc_limbs.length; i++) {
    jwtFields.push(BigInt(jwtInput.public_key_redc_limbs[i] || "0"))
  }

  // Add jwk_id
  const jwkId = jwtInput.jwk_id.startsWith("0x")
    ? BigInt(jwtInput.jwk_id)
    : BigInt(`0x${jwtInput.jwk_id}`)
  jwtFields.push(jwkId)

  // Add jwt_nonce
  for (let i = 0; i < jwtInput.jwt_nonce.length; i++) {
    jwtFields.push(Number(jwtInput.jwt_nonce[i] || 0))
  }

  // Add email_bytes
  for (let i = 0; i < jwtInput.email_bytes.length; i++) {
    jwtFields.push(Number(jwtInput.email_bytes[i] || 0))
  }

  // Use the Aztec serialization helper on the flat array
  return serializeToFields(jwtFields)
}
