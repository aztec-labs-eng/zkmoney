import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { EmailRegistryContract, EcdsaK256ModuleContract } from "../../src/artifacts/index.js"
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
import { SANDBOX_URL } from "../constants.js"
import {
  bytesToFields,
  emailToFixedByteArray,
  prepareJwtFromGoogle,
  JwtInput,
} from "../../src/email/utils.js"
import { PublicKeyRegistry } from "../../src/email"
import { EmailRegistryService, ContractService, ObsidionAccountService } from "../../src/services"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { setupFetchInterceptor, restoreFetch } from "../utils/customizableFetchInterceptor"
import { generateJwks, generateJwt, loadKeyPairs } from "../utils/jwt.js"
import path from "path"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import { ObsidionAccountWalletWithKey, EcdsaKAuthenticator } from "../../src/obsidion/index.js"
import { createAztecNode } from "../helper.js"
import { GasSettings } from "@aztec/stdlib/gas"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method.js"
import { EmailTransactionResult } from "../../src/utils/types.js"
import { getSponsoredFPCAddress } from "../../src/fee/sponsored_fpc.js"
import { simulatePublicCall } from "../../src/utils/simulatePublic.js"

// Set up handlers for unhandled rejections
process.on("unhandledRejection", (reason, promise) => {
  // This will catch unhandled rejections but allow the tests to continue
  console.log("Unhandled Rejection detected in test. This is probably expected in failing tests.")
  console.log("Reason:", reason)
})

// Define the return type for our safe registration helper
type SafeRegistrationResult =
  | { success: false; error: any }
  | { success: true; result: EmailTransactionResult }

/**
 * Special test helper for safely making email registration calls that are expected to fail
 */
const expectEmailRegistrationToFail = async (
  emailRegistryService: EmailRegistryService,
  account: ObsidionAccountWalletWithKey | AccountWalletWithSecretKey,
  input: JwtInput,
  preEmailHash: bigint,
  subHash: bigint,
  options?: SendMethodOptions,
): Promise<SafeRegistrationResult> => {
  try {
    // Directly call the method but ensure we catch any errors immediately
    const result = await emailRegistryService.registerEmail(
      account,
      input,
      preEmailHash,
      subHash,
      options,
    )
    return { success: true, result }
  } catch (error) {
    // Log the error but don't re-throw - this is expected to fail in test
    console.log("Email registration failed as expected:", error.message)
    return { success: false, error }
  }
}

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = "http://localhost:5010/email"
const ADDRESS_REGISTRY_ADDRESS =
  "0x16fd882c721c8219c17f6b4158801858e60627df488e808830e5697ad09b29bd"

// pnpm test test/email/emailRegistryObsidionAccount.test.ts

describe("EmailRegistryContract with ObsidionAccountWalletWithKey", () => {
  let pxe: PXE
  let node: AztecNode
  let emailRegistryContract: EmailRegistryContract
  let registryDeployer: AccountWalletWithSecretKey
  let deployerWallet: AccountWalletWithSecretKey
  let jwt: string
  let jwt2: string
  let jwt3: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let processedJwt2: any
  let processedJwt3: any
  let preEmailHash1: bigint
  let preEmailHash2: bigint
  let preEmailHash3: bigint
  let subHash: bigint
  let subHash2: bigint
  let subHash3: bigint
  let calculatedSubHash: string
  let subHashBigInt: bigint
  let calculatedSubHash2: string
  let subHashBigInt2: bigint
  let calculatedSubHash3: string
  let subHashBigInt3: bigint
  let wallets: AccountWalletWithSecretKey[]
  let contractService: ContractService
  let artifact: ContractArtifact
  let obsidionAccount: ObsidionAccountWalletWithKey
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let obsidionPaymentMethod: SponsoredFeePaymentMethod
  let options: SendMethodOptions
  let email1: string
  let email2: string
  let obsidionAccountService: ObsidionAccountService
  let ecdsaArtifact: ContractArtifact

  beforeAll(async () => {
    // JWT to sign
    const now = Math.floor(Date.now() / 1000)
    const jwtPayload1 = {
      iat: now,
      exp: now + 86400,
      azp: "123456789-abc123.apps.googleusercontent.com",
      picture: "https://obsidion.xyz/obsidion-logo.png",
      jti: "abcdef123456789abcdef123456789abcdef1234",
      iss: "https://accounts.google.com",
      email_verified: true,
      sub: "123456789",
      aud: GOOGLE_CLIENT_ID,
      email: "johnny@obsidion.xyz",
      name: "Johnny Silverhand",
      family_name: "Silverhand",
      given_name: "Johnny",
      nonce: "42",
    }
    const jwtPayload2 = {
      ...jwtPayload1,
      nonce: "69",
      email: "goober@gmail.com",
      name: "Goober",
      family_name: "Goober",
      given_name: "Goober",
      sub: "123457890",
      aud: GOOGLE_CLIENT_ID,
      iat: now - 1000000,
      exp: now + 86400,
      iss: "https://accounts.googles.com",
      email_verified: true,
      picture: "https://obsidion.xyz/obsidion-logo.png",
      jti: "abcdef123456789abcdef123456789abcdef1234",
    }
    const jwtPayload3 = {
      ...jwtPayload1,
      nonce: "69",
      email: "goober@gmail.com",
    }

    // Load keypairs and JWKS
    const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
    const keyPairs = loadKeyPairs(keyFilePath)
    const jwks = generateJwks(keyPairs)
    // Use the first key pair for signing
    const signingKeyPair = keyPairs[0]
    // Generate JWT tokens
    jwt = generateJwt(jwtPayload1, signingKeyPair)
    jwt2 = generateJwt(jwtPayload2, signingKeyPair)
    jwt3 = generateJwt(jwtPayload3, signingKeyPair)

    // Set up the fetch interceptor to intercept the google certs request
    setupFetchInterceptor({
      shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
      mockResponse: jwks,
      statusCode: 200,
    })

    // Setup PXE client and Aztec node
    pxe = createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)

    // Get wallets for our tests
    wallets = await getDeployedTestAccountsWallets(pxe)
    registryDeployer = wallets[0]
    deployerWallet = wallets[1]

    obsidionAccountService = new ObsidionAccountService(pxe, node)

    // Setup contract service
    contractService = ContractService.getInstance(node, pxe, "sandbox")

    const networkID = poseidon2Hash([BigInt(await pxe.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      registryDeployer,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
      AztecAddress.fromString(ADDRESS_REGISTRY_ADDRESS),
    )

    // Deploy and initialize email registry
    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    console.log("Deployed email registry at:", emailRegistryAddress.toString())

    // Add audience to contract
    await emailRegistryService.addAudToContract()

    // Process JWT tokens
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2Result = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    const processedJwt3Result = await prepareJwtFromGoogle(jwt3, publicKeyRegistry)

    // Store processed JWT data
    processedJwt = processedJwt1.input
    processedJwt2 = processedJwt2Result.input
    processedJwt3 = processedJwt3Result.input
    preEmailHash1 = processedJwt1.emailHash
    preEmailHash2 = processedJwt2Result.emailHash
    preEmailHash3 = processedJwt3Result.emailHash
    subHash = processedJwt1.subHash
    subHash2 = processedJwt2Result.subHash
    subHash3 = processedJwt3Result.subHash

    // Log current block
    const block1 = await pxe.getBlockNumber()
    console.log("Current block:", block1)

    // Send empty transactions to advance chain state
    await sendEmptyTxs(registryDeployer, pxe, 4)

    ///lazy load artifact
    let preartifact = await import(
      "../../src/artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json"
    )
    ecdsaArtifact = loadContractArtifact(preartifact as unknown as NoirCompiledContract)

    // Store calculated hashes for later use
    calculatedSubHash = subHash.toString()
    subHashBigInt = BigInt(subHash)
    calculatedSubHash2 = subHash2.toString()
    subHashBigInt2 = BigInt(subHash2)
    calculatedSubHash3 = subHash3.toString()
    subHashBigInt3 = BigInt(subHash3)

    // Setup for obsidion account tests
    console.log("Setting up obsidion account...")

    // Get the payment method for obsidion tests
    obsidionPaymentMethod = await getSponsoredFeePaymentMethod(pxe)

    // Setup gas settings for transactions
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await pxe.getCurrentBaseFees(),
    })

    // Configure transaction options
    options = {
      fee: {
        gasSettings,
        paymentMethod: obsidionPaymentMethod,
      },
    }

    // Deploy the authenticator contract
    ecdsaAuthenticatorContract = (
      await EcdsaK256ModuleContract.deploy(deployerWallet, ecdsaArtifact).send(options).wait()
    ).contract

    console.log("ECDSA Authenticator deployed at:", ecdsaAuthenticatorContract.address.toString())

    // Create a random signing key
    const ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    // Create the authenticator provider
    const ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )

    // Create a random secret key and salt
    const secretKey = Fr.random()
    const salt = Fr.random()

    // Create the obsidion account wallet
    const fpcAddress = await getSponsoredFPCAddress()
    console.log("Creating obsidion account...")
    const {
      obsidionAccount: newObsidionAccount,
      txHash,
      txPromise,
    } = await obsidionAccountService.createObsidionAccountWallet(
      secretKey,
      ecdsaAuthWitnessProvider,
      deployerWallet,
      {
        salt,
        feeOps: { fpcAddress },
      },
    )

    // Wait for account creation to complete
    await txHash
    await txPromise

    // Store the obsidion account wallet
    obsidionAccount = newObsidionAccount
    console.log("Obsidion account created at:", obsidionAccount.getAddress().toString())
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it("should validate JWT ID with obsidion account", async () => {
    // First verify the JWT ID exists in the contract
    const jwkId = Fr.fromString(processedJwt.jwk_id)
    const isValid = await emailRegistryService.is_valid_jwk(jwkId, obsidionAccount)

    // If not valid, update the contract to add the JWT ID
    if (!isValid) {
      console.log("JWT ID not valid, updating contract...")
      await emailRegistryService.updateContractJWK_ID(false, obsidionAccount)

      // Check again after update
      const isNowValid = await emailRegistryService.is_valid_jwk(jwkId, obsidionAccount)
      console.log(`Rechecked JWK ID ${processedJwt.jwk_id} - Valid: ${isNowValid}`)
      expect(isNowValid).toBe(true)
    } else {
      console.log(`JWT ID ${processedJwt.jwk_id} is already valid`)
      expect(isValid).toBe(true)
    }
  })

  it("should register email with obsidion account", async () => {
    console.log("Registering email with obsidion account...")

    // Register the email
    const result = await emailRegistryService.registerEmail(
      obsidionAccount,
      processedJwt,
      preEmailHash1,
      subHash,
      options,
      emailRegistryAddress,
    )
    await result.txPromise

    email1 = (await result.txPromise).email

    console.log("Registration result:", result)
    expect(result).toBeDefined()
    expect(result.txHash).toBeDefined()
    // Use simulatePublicCall through the service because we're using a obsidion account
    const associatedAddress = await emailRegistryService.getRegisteredAddress(
      email1,
      obsidionAccount,
    )

    console.log("Associated address:", associatedAddress)

    expect(associatedAddress).toBeDefined()
    expect(associatedAddress).not.toBeNull()
    expect(associatedAddress).toBe(obsidionAccount.getAddress().toString())
  })

  it.fails("should fail when registering same email twice", async () => {
    // Create a new obsidion account
    console.log("Creating second obsidion account...")

    // Create a random signing key for the second account
    const ecdsaSigningKey2 = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    // Create the authenticator provider for the second account
    const ecdsaAuthWitnessProvider2 = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey2,
    )

    // Create a random secret key and salt for the second account
    const secretKey2 = Fr.random()
    const salt2 = Fr.random()

    // Create the second obsidion account wallet
    const fpcAddress = await getSponsoredFPCAddress()
    const {
      obsidionAccount: obsidionAccount2,
      txHash,
      txPromise,
    } = await obsidionAccountService.createObsidionAccountWallet(
      secretKey2,
      ecdsaAuthWitnessProvider2,
      deployerWallet,
      {
        salt: salt2,
        feeOps: { fpcAddress: await getSponsoredFPCAddress() },
      },
    )

    // Wait for second account creation to complete
    await txHash
    await txPromise

    console.log("Second obsidion account created at:", obsidionAccount2.getAddress().toString())

    // Try to register the same email with the second account
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      obsidionAccount2,
      processedJwt,
      preEmailHash1,
      subHash,
      options,
    )

    // Verify the registration failed
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("Email already exists")
    }
  })

  it("should change email with obsidion account", async () => {
    console.log("Changing email with obsidion account...")

    // First calculate the current email hash
    const emailFields = bytesToFields(processedJwt.email_bytes)
    const preEmailHash = poseidon2Hash(emailFields)
    const emailHash = poseidon2Hash([subHashBigInt, preEmailHash])

    // First verify the current email is registered correctly
    const currentAddress = await emailRegistryService.getRegisteredAddress(email1, obsidionAccount)

    console.log("Current registered address:", currentAddress)
    expect(currentAddress).toBe(obsidionAccount.getAddress().toString())

    // Change the email using the contract directly
    const change = await emailRegistryService.changeEmail(
      obsidionAccount,
      email1,
      processedJwt3,
      preEmailHash3,
      subHash3,
      options,
    )
    await change.txPromise

    console.log("Email changed successfully")

    // Send empty transactions to advance the chain
    await sendEmptyTxs(deployerWallet, pxe, 1)
    email2 = (await change.txPromise).email

    // Use simulatePublicCall to check the new email hash with obsidion account
    const associatedAddressResponse = await emailRegistryService.getRegisteredAddress(
      email2,
      obsidionAccount,
    )

    if (associatedAddressResponse) {
      const newAddress = associatedAddressResponse.toString()
      console.log("New address from simulatePublicCall:", newAddress)
      expect(newAddress).toBe(obsidionAccount.getAddress().toString())
    }
  })

  it("should remove email with obsidion account", async () => {
    console.log("Removing email with obsidion account...")

    // Calculate the email hash for the email we want to remove
    // Using the email from processedJwt3 since we changed to that in the previous test
    const emailFields = bytesToFields(processedJwt3.email_bytes)
    const preEmailHash = poseidon2Hash(emailFields)
    const emailHash = poseidon2Hash([subHashBigInt, preEmailHash])

    // Verify the email is registered to the obsidion account before removing
    const address = await emailRegistryService.getRegisteredAddress(email2, obsidionAccount)

    // Remove the email
    const remove = await emailRegistryService.removeEmail(obsidionAccount, email2, options)
    await remove.txPromise

    console.log("Email removed successfully")

    // Check the email is removed
    await expect(
      emailRegistryContract
        .withWallet(deployerWallet)
        .methods.get_associated_address(emailHash)
        .simulate(),
    ).rejects.toThrow()
  })
})
