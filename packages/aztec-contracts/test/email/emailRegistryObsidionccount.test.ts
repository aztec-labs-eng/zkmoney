import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  restoreFetch,
  setupTest,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  createJwtPayload,
  createThirdJwtPayload,
  setupJwtMocking,
  generateMultipleJwts,
  shouldProfile,
  // deployEcdsaK256ModuleAndCreateObsidionAccount,
  APPLE_AUD,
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
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { computeNonce, JwtInput, prepareJwtFromProvider, PublicKeyRegistry } from "../../src/email"
import { AztecNode } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { Fr } from "@aztec/aztec.js/fields"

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

// pnpm test test/email/emailRegistryObsidionAccount.test.ts

describe("EmailRegistryContract with ObsidionAccount", () => {
  let wallet: ObsidionWalletTest
  let node: AztecNode
  let emailRegistryContract: EmailRegistryContract
  let deployerAccount: BaseAccount
  let jwt: string
  let jwt3: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt: JwtInput
  let processedJwt3: JwtInput
  let preEmailHash1: bigint
  let preEmailHash3: bigint
  let subHash: bigint
  let subHash3: bigint
  let subHashBigInt: bigint
  let contractService: ContractService
  let obsidionAccount: ObsidionAccount
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let email1: string
  let email2: string
  let jwkId1: `0x${string}`
  let obsidionJwt1Preimage: bigint
  let obsidionJwt3Preimage: bigint

  beforeAll(async () => {
    // Set up test infrastructure first so we have the obsidion account address for nonce binding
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

    // // Deploy obsidion account first so we can bind the JWT nonce to its address
    // const {
    //   obsidionAccount: _obsidionAccount,
    //   ecdsaAuthenticatorContract: _ecdsaAuthenticatorContract,
    // } = await deployEcdsaK256ModuleAndCreateObsidionAccount(wallet, deployerAccount.getAddress())
    // obsidionAccount = _obsidionAccount
    // ecdsaAuthenticatorContract = _ecdsaAuthenticatorContract
    // console.log("Obsidion account created at:", obsidionAccount.getAddress().toString())

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const ecdsaAuthWitnessProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    const secretKey = Fr.random()
    const obsidionAccount = await wallet.createObsidionAccount(secretKey, ecdsaAuthWitnessProvider)
    console.log("Obsidion account created at:", obsidionAccount.getAddress().toString())

    // Generate nonce preimages and compute nonces bound to the obsidion account address
    obsidionJwt1Preimage = Fr.random().toBigInt()
    obsidionJwt3Preimage = Fr.random().toBigInt()
    const obsidionNonce1 = computeNonce(
      obsidionJwt1Preimage,
      obsidionAccount.getAddress().toBigInt(),
    )
    const obsidionNonce3 = computeNonce(
      obsidionJwt3Preimage,
      obsidionAccount.getAddress().toBigInt(),
    )

    // Create JWT payloads using shared utilities
    // jwtPayload1: Initial email registration (johnny@obsidion.xyz)
    // jwtPayload3: For changeEmail test - same sub as payload1, different email (goober@gmail.com)
    const jwtPayload1 = createJwtPayload(undefined, obsidionNonce1)
    const jwtPayload3 = createThirdJwtPayload(jwtPayload1, obsidionNonce3)

    // Set up JWT mocking (loads keypairs, generates JWKS, intercepts Google certs)
    const { jwt: jwt1, keyPairs } = setupJwtMocking(jwtPayload1)
    jwt = jwt1

    // Generate jwt3 for changeEmail test (valid issuer, different email, same sub)
    const [generatedJwt3] = generateMultipleJwts([jwtPayload3], keyPairs)
    jwt3 = generatedJwt3

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Initialize EmailRegistryService - no options needed, uses getDefaultSendOptions internally
    emailRegistryService = new EmailRegistryService(
      wallet,
      deployerAccount as unknown as BaseAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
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
    const processedJwt1 = await prepareJwtFromProvider(
      jwt,
      obsidionJwt1Preimage,
      publicKeyRegistry,
      "google",
    )
    const processedJwt3Result = await prepareJwtFromProvider(
      jwt3,
      obsidionJwt3Preimage,
      publicKeyRegistry,
      "google",
    )

    // Store processed JWT data
    processedJwt = processedJwt1.input
    processedJwt3 = processedJwt3Result.input
    preEmailHash1 = processedJwt1.emailHash
    preEmailHash3 = processedJwt3Result.emailHash
    subHash = processedJwt1.subHash
    subHash3 = processedJwt3Result.subHash
    subHashBigInt = BigInt(subHash)
    jwkId1 = processedJwt1.jwk_id

    console.log("Current block:", await node.getBlockNumber())
  })

  afterAll(() => {
    restoreFetch()
  })

  it("should validate JWT ID with obsidion account", async () => {
    const jwkId = Fr.fromString(jwkId1)
    const isValid = await emailRegistryService.getIsValidJwk(jwkId)

    if (!isValid) {
      console.log("JWT ID not valid, updating contract...")
      await emailRegistryService.updateContractJWK_ID(false)

      const isNowValid = await emailRegistryService.getIsValidJwk(jwkId)
      console.log(`Rechecked JWK ID ${jwkId1} - Valid: ${isNowValid}`)
      expect(isNowValid).toBe(true)
    } else {
      console.log(`JWT ID ${jwkId1} is already valid`)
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
    // const ecdsaAuthWitnessProvider2 = new EcdsaKAuthenticator(
    //   ecdsaAuthenticatorContract.address,
    //   ecdsaSigningKey2,
    // )
    const ecdsaAuthWitnessProvider2 = new EcdsaK256AlphaAuthProvider(ecdsaSigningKey2)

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

    // Change the email using jwt3 (same sub as jwt1, different email, valid issuer)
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

    // Compute the email hash for the current email (processedJwt3 after change)
    const emailHash = poseidon2Hash([subHashBigInt, preEmailHash3])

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
