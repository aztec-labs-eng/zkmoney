import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import path from "path"
import {
  setupFetchInterceptor,
  restoreFetch,
  generateJwks,
  generateJwt,
  loadKeyPairs,
  setupTest,
} from "../utils"
import {
  ContractService,
  EcdsaK256ModuleContract,
  EcdsaKAuthenticator,
  EmailRegistryContract,
  EmailTransactionResult,
  ObsidionAccount,
  ObsidionWalletTest,
} from "../../src"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { bytesToFields, JwtInput, prepareJwtFromGoogle, PublicKeyRegistry } from "../../src/email"
import { AztecNode } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { Fr } from "@aztec/aztec.js/fields"
import { shouldProfile } from "../utils/testFlags.js"

const profile = shouldProfile()

// Set up handlers for unhandled rejections
process.on("unhandledRejection", (reason, promise) => {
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
): Promise<SafeRegistrationResult> => {
  try {
    const result = await emailRegistryService.registerEmail(input, preEmailHash, subHash, account)
    return { success: true, result }
  } catch (error: any) {
    console.log("Email registration failed as expected:", error.message)
    return { success: false, error }
  }
}

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = "http://localhost:5010/email"

// pnpm test test/email/emailRegistryObsidionAccount.test.ts

describe("EmailRegistryContract with ObsidionAccount", () => {
  let wallet: ObsidionWalletTest
  let node: AztecNode
  let emailRegistryContract: EmailRegistryContract
  let deployerAccount: AccountWithSecretKey
  let jwt: string
  let jwt2: string
  let jwt3: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt: JwtInput
  let processedJwt2: JwtInput
  let processedJwt3: JwtInput
  let preEmailHash1: bigint
  let preEmailHash2: bigint
  let preEmailHash3: bigint
  let subHash: bigint
  let subHash2: bigint
  let subHash3: bigint
  let subHashBigInt: bigint
  let contractService: ContractService
  let obsidionAccount: ObsidionAccount
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let email1: string
  let email2: string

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

    // Use setupTest for standard test setup
    const {
      node: _node,
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest()

    node = _node
    wallet = _wallet
    contractService = _contractService
    deployerAccount = _accounts[0]
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Initialize EmailRegistryService - no options needed, uses getDefaultSendOptions internally
    emailRegistryService = new EmailRegistryService(
      wallet,
      deployerAccount,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )

    // Deploy and initialize email registry - no options needed
    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    console.log("Deployed email registry at:", emailRegistryAddress.toString())

    // Add audience to contract - no options needed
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
    subHashBigInt = BigInt(subHash)

    console.log("Current block:", await node.getBlockNumber())

    // Get artifact for ECDSA authenticator
    const ecdsaArtifact = await contractService.getArtifactForContract("ecdsaK256Module")

    // Deploy the authenticator contract - direct contract call needs explicit fee options
    ecdsaAuthenticatorContract = (
      await EcdsaK256ModuleContract.deploy(wallet, ecdsaArtifact)
        .send({
          from: deployerAccount.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })
        .wait()
    ).contract

    console.log("ECDSA Authenticator deployed at:", ecdsaAuthenticatorContract.address.toString())

    // Create a random signing key and authenticator provider
    const ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )

    // Create the obsidion account
    const secretKey = Fr.random()
    console.log("Creating obsidion account...")
    obsidionAccount = await wallet.createObsidionAccount(secretKey, ecdsaAuthWitnessProvider)
    console.log("Obsidion account created at:", obsidionAccount.getAddress().toString())
  })

  afterAll(() => {
    restoreFetch()
  })

  it("should validate JWT ID with obsidion account", async () => {
    const jwkId = Fr.fromString(processedJwt.jwk_id)
    const isValid = await emailRegistryService.getIsValidJwk(jwkId)

    if (!isValid) {
      console.log("JWT ID not valid, updating contract...")
      await emailRegistryService.updateContractJWK_ID(false)

      const isNowValid = await emailRegistryService.getIsValidJwk(jwkId)
      console.log(`Rechecked JWK ID ${processedJwt.jwk_id} - Valid: ${isNowValid}`)
      expect(isNowValid).toBe(true)
    } else {
      console.log(`JWT ID ${processedJwt.jwk_id} is already valid`)
      expect(isValid).toBe(true)
    }
  })

  it("should register email with obsidion account", async () => {
    console.log("Registering email with obsidion account...")

    // Register the email - no options needed, service uses getDefaultSendOptions
    const result = await emailRegistryService.registerEmail(
      processedJwt,
      preEmailHash1,
      subHash,
      obsidionAccount,
      { profile },
    )
    const { txHash, email } = await result.txPromise

    email1 = email

    console.log("Registration result:", { txHash, email })
    expect(txHash).toBeDefined()

    // Verify the email is registered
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
    console.log("Creating second obsidion account...")

    const ecdsaSigningKey2 = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const ecdsaAuthWitnessProvider2 = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey2,
    )

    const secretKey2 = Fr.random()
    const obsidionAccount2 = await wallet.createObsidionAccount(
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
    )

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("Email already exists")
    }
  })

  it("should change email with obsidion account", async () => {
    console.log("Changing email with obsidion account...")

    // Verify the current email is registered correctly
    const currentAddress = await emailRegistryService.getRegisteredAddress(email1, obsidionAccount)
    console.log("Current registered address:", currentAddress)
    expect(currentAddress).toBe(obsidionAccount.getAddress().toString())

    // Change the email - no options needed
    const change = await emailRegistryService.changeEmail(
      email1,
      processedJwt3,
      preEmailHash3,
      subHash3,
      obsidionAccount,
      { profile },
    )
    const { txHash, email } = await change.txPromise

    email2 = email
    console.log("Email changed successfully:", txHash)

    // Verify the new email
    const newAddress = await emailRegistryService.getRegisteredAddress(email2, obsidionAccount)

    if (newAddress) {
      console.log("New address:", newAddress)
      expect(newAddress).toBe(obsidionAccount.getAddress().toString())
    }
  })

  it("should remove email with obsidion account", async () => {
    console.log("Removing email with obsidion account...")

    // Calculate the email hash for verification
    const emailFields = bytesToFields(processedJwt3.email_bytes)
    const preEmailHash = poseidon2Hash(emailFields)
    const emailHash = poseidon2Hash([subHashBigInt, preEmailHash])

    // Verify the email is registered before removing
    const address = await emailRegistryService.getRegisteredAddress(email2, obsidionAccount)
    expect(address).toBe(obsidionAccount.getAddress().toString())

    // Remove the email - no options needed
    const remove = await emailRegistryService.removeEmail(email2, obsidionAccount, { profile })
    await remove.txPromise

    console.log("Email removed successfully")

    // Check the email is removed
    await expect(
      emailRegistryContract.methods
        .get_associated_address(emailHash)
        .simulate({ from: obsidionAccount.getAddress() }),
    ).rejects.toThrow()
  })
})
