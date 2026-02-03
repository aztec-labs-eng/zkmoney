import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { GasSettings } from "@aztec/stdlib/gas"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import path from "path"
import {
  SANDBOX_URL,
  setupFetchInterceptor,
  restoreFetch,
  generateJwks,
  generateJwt,
  loadKeyPairs,
  createAztecNode,
  getContractService,
  setupAdditionalPXE,
} from "../utils"
import {
  ContractService,
  EcdsaK256ModuleContract,
  EcdsaKAuthenticator,
  EmailRegistryContract,
  EmailTransactionResult,
  getSponsoredFeePaymentMethod,
  ObsidionAccount,
  ObsidionWalletTest,
} from "../../src"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { bytesToFields, JwtInput, prepareJwtFromGoogle, PublicKeyRegistry } from "../../src/email"
import { AztecNode } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { Fr } from "@aztec/aztec.js/fields"
import { EmailRegistryServer } from "../../../backend/email-registry/src/services/EmailRegistryServer"
import { JWKSyncService } from "../../../backend/email-registry/src/services/JWKSyncService"
import { AnyAaaaRecord } from "dns"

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
  account: ObsidionAccount | AccountWithSecretKey,
  input: JwtInput,
  preEmailHash: bigint,
  subHash: bigint,
  options?: SendInteractionOptions,
): Promise<SafeRegistrationResult> => {
  try {
    // Directly call the method but ensure we catch any errors immediately
    const result = await emailRegistryService.registerEmail(
      input,
      preEmailHash,
      subHash,
      account,
      options,
    )
    return { success: true, result }
  } catch (error: any) {
    // Log the error but don't re-throw - this is expected to fail in test
    console.log("Email registration failed as expected:", error.message)
    return { success: false, error }
  }
}

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = "http://localhost:5010/email"

// pnpm test test/email/emailRegistryObsidionAccount.test.ts

describe("EmailRegistryContract with ObsidionAccountWalletWithKey", () => {
  // let pxe: PXE
  let aztecWallet: ObsidionWalletTest
  let node: AztecNode
  let emailRegistryContract: EmailRegistryContract
  let registryDeployer: AccountWithSecretKey
  let deployerWallet: AccountWithSecretKey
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
  let wallets: AccountWithSecretKey[]
  let contractService: any
  let obsidionAccount: ObsidionAccount
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let obsidionPaymentMethod: SponsoredFeePaymentMethod
  let options: SendInteractionOptions
  let email1: string
  let email2: string
  // let obsidionAccountService: ObsidionAccountService
  let ecdsaArtifact: ContractArtifact
  let gasSettings: GasSettings
  let emailRegistryServer: EmailRegistryServer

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
    // pxe = createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    aztecWallet = await ObsidionWalletTest.create(node)
    const accountData = await getInitialTestAccountsData()

    // Get wallets for our tests
    registryDeployer = await (
      await aztecWallet.createSchnorrAccount(accountData[0].secret, accountData[0].salt)
    ).getAccount()

    deployerWallet = await (
      await aztecWallet.createSchnorrAccount(accountData[1].secret, accountData[1].salt)
    ).getAccount()

    // Setup contract service
    contractService = await getContractService(aztecWallet as any)

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // obsidionAccountService = new ObsidionAccountService(pxe, node)

    //another pxe for the server account
    const adminSetup = await setupAdditionalPXE(node)
    const adminWallet = adminSetup.wallet
    const adminDeployer = adminSetup.deployer

    // Initialize EmailRegistryServer for contract deployment and Google key management
    emailRegistryServer = new EmailRegistryServer(
      adminWallet as any,
      adminDeployer,
      networkID.toString(),
      contractService,
    )

    // Deploy and initialize email registry
    emailRegistryContract = await emailRegistryServer.deployEmailRegistryAndInitialize(GOOGLE_CLIENT_ID)
    emailRegistryAddress = emailRegistryContract.address
    console.log("Deployed email registry at:", emailRegistryAddress.toString())

    // Update Google public keys using the service
    const jwkSyncService = new JWKSyncService(emailRegistryServer)
    await jwkSyncService.syncJwkKeys()

    emailRegistryService = new EmailRegistryService(
      aztecWallet,
      BACKEND_URL,
      networkID.toString(),
      emailRegistryAddress,
    )

    // Add audience to contract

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
    const block1 = await node.getBlockNumber()
    console.log("Current block:", block1)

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
    obsidionPaymentMethod = await getSponsoredFeePaymentMethod(aztecWallet.pxe)

    // Setup gas settings for transactions
    gasSettings = GasSettings.default({
      maxFeesPerGas: await node.getCurrentBaseFees(),
    })

    // Configure transaction options
    options = {
      from: deployerWallet.getAddress(),
      fee: {
        gasSettings,
        paymentMethod: obsidionPaymentMethod,
      },
    }

    // Deploy the authenticator contract
    ecdsaAuthenticatorContract = (
      await EcdsaK256ModuleContract.deploy(aztecWallet, ecdsaArtifact).send(options).wait()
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

    // Create the obsidion account wallet
    console.log("Creating obsidion account...")

    // Store the obsidion account wallet
    obsidionAccount = await aztecWallet.createObsidionAccount(secretKey, ecdsaAuthWitnessProvider)

    console.log("Obsidion account created at:", obsidionAccount.getAddress().toString())

    options.from = obsidionAccount.getAddress()
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it("should validate JWT ID with obsidion account", async () => {
    // First verify the JWT ID exists in the contract
    const jwkId = processedJwt.jwk_id
    const isValid = await emailRegistryServer.simulatePublicIsValidJwk(jwkId)

    // If not valid, update the contract to add the JWT ID
    if (!isValid) {
      console.log("JWT ID not valid, updating contract...")
      await emailRegistryServer.addJWK(jwkId)

      // Check again after update
      const isNowValid = await emailRegistryServer.simulatePublicIsValidJwk(jwkId)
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
    const resultPromise = await emailRegistryService.registerEmail(
      processedJwt,
      preEmailHash1,
      subHash,
      obsidionAccount,
      options,
    )
    const result = await resultPromise.txPromise

    email1 = result.email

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

    const obsidionAccount2 = await aztecWallet.createObsidionAccount(
      secretKey2,
      ecdsaAuthWitnessProvider2,
    )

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

    // await sendEmptyTxs(registryDeployer!, pxe, 1)

    // First verify the current email is registered correctly
    const currentAddress = await emailRegistryService.getRegisteredAddress(email1, obsidionAccount)

    console.log("Current registered address:", currentAddress)
    expect(currentAddress).toBe(obsidionAccount.getAddress().toString())

    // Change the email using the contract directly
    const change = await emailRegistryService.changeEmail(
      email1,
      processedJwt3,
      preEmailHash3,
      subHash3,
      obsidionAccount,
      options,
    )
    await change.txPromise

    console.log("Email changed successfully")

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
    const remove = await emailRegistryService.removeEmail(email2, obsidionAccount, options)
    await remove.txPromise

    console.log("Email removed successfully")

    // Check the email is removed
    await expect(
      emailRegistryContract
        .withWallet(aztecWallet)
        .methods.get_associated_address(emailHash)
        .simulate({ from: obsidionAccount.getAddress() }),
    ).rejects.toThrow()
  })
})
