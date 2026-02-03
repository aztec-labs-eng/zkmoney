import { AztecNode } from "@aztec/aztec.js/node"
import { bytesToFields, ContractService, EmailRegistryContract, EmailRegistryService, EmailTransactionResult, JwtInput, ObsidionAccount, ObsidionWallet, ObsidionWalletTest, prepareJwtFromGoogle, PublicKeyRegistry } from "../../src"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { DeployOptions, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { EmailRegistryServer } from "../../../backend/email-registry/src/services/EmailRegistryServer"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { JWKSyncService } from "../../../backend/email-registry/src/services/JWKSyncService"
import path from "path"
import { generateJwks, generateJwt, loadKeyPairs, restoreFetch, setupAdditionalPXE, setupFetchInterceptor, type TestSetupResult } from "../utils"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { GasSettings } from "@aztec/stdlib/gas"

export interface EmailRegistryTestSetup {
  // Test infrastructure
  node: AztecNode
  wallet: ObsidionWalletTest
  adminWallet: ObsidionWalletTest
  userAccount: AccountWithSecretKey
  deployerAccount: AccountWithSecretKey
  adminDeployer: AccountWithSecretKey
  contractService: ContractService
  paymentMethod: SponsoredFeePaymentMethod
  deployOptions: DeployOptions
  userOptions: SendInteractionOptions
  gasSettings: GasSettings

  // Email registry contracts and services
  emailRegistryServer: EmailRegistryServer
  emailRegistryContract: EmailRegistryContract
  emailRegistryAddress: AztecAddress
  emailRegistryService: EmailRegistryService
  jwkSyncService: JWKSyncService
  publicKeyRegistry: PublicKeyRegistry

  // JWT data (3 JWTs)
  jwt1: string
  jwt2: string
  jwt3: string
  processedJwt1: any
  processedJwt2: any
  processedJwt3: any
  subHash1: bigint
  subHash2: bigint
  subHash3: bigint
  preEmailHash1: bigint
  preEmailHash2: bigint
  preEmailHash3: bigint
  emailHash1: bigint
  emailHash2: bigint
  emailHash3: bigint

  // Network info
  networkId: string
}

export interface SetupEmailRegistryOptions {
  /**
   * Google client ID for testing
   * @default "obsidion-wallet.apps.googleusercontent.com"
   */
  googleClientId?: string

  /**
   * Backend URL for EmailRegistryService
   * @default "http://localhost:5010/email"
   */
  backendUrl?: string

  /**
   * Whether to deploy the email registry contract
   * @default true
   */
  deployContract?: boolean

  /**
   * Whether to sync JWK keys after deployment
   * @default true
   */
  syncKeys?: boolean

  /**
   * Custom JWT payloads (if not provided, defaults will be used)
   */
  customJwtPayloads?: {
    payload1?: Record<string, any>
    payload2?: Record<string, any>
    payload3?: Record<string, any>
  }
}

/**
 * Sets up a complete email registry testing environment with:
 * - 3 JWTs (jwt1, jwt2, jwt3) with processed data
 * - EmailRegistryServer and EmailRegistryContract
 * - EmailRegistryService
 * - JWKSyncService
 * - All necessary accounts and wallets
 *
 * @param testSetup - The result from setupTest() to ensure the same ContractService instance is used
 * @param options - Configuration options for the email registry setup
 */
export async function setupEmailRegistryTest(
  testSetup: TestSetupResult,
  options: SetupEmailRegistryOptions = {},
): Promise<EmailRegistryTestSetup> {
  const {
    googleClientId = "obsidion-wallet.apps.googleusercontent.com",
    backendUrl = "http://localhost:5010/email",
    deployContract = true,
    syncKeys = true,
    customJwtPayloads = {},
  } = options

  // 1. Generate JWT payloads
  const nine_hours = 9 * 60 * 60; // i stg if this is the reason this failed
  const now = Math.floor(Date.now() / 1000)
  const jwtPayload1 = customJwtPayloads.payload1 || {
    iat: now - nine_hours,
    exp: now + 86400,
    azp: "123456789-abc123.apps.googleusercontent.com",
    picture: "https://obsidion.xyz/obsidion-logo.png",
    jti: "abcdef123456789abcdef123456789abcdef1234",
    iss: "https://accounts.google.com",
    email_verified: true,
    sub: "123456789",
    aud: googleClientId,
    email: "johnny@obsidion.xyz",
    name: "Johnny Silverhand",
    family_name: "Silverhand",
    given_name: "Johnny",
    nonce: "42",
  }

  const jwtPayload2 = customJwtPayloads.payload2 || {
    ...jwtPayload1,
    nonce: "69",
    email: "goober@gmail.com",
    name: "Goober",
    family_name: "Goober",
    given_name: "Goober",
    sub: "123457890",
  }

  const jwtPayload3 = customJwtPayloads.payload3 || {
    ...jwtPayload1,
    nonce: "420",
    email: "test@obsidion.xyz",
    name: "Test User",
    family_name: "User",
    given_name: "Test",
    sub: "987654321",
  }

  // 2. Load keypairs and generate JWKS
  const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
  const keyPairs = loadKeyPairs(keyFilePath)
  const jwks = generateJwks(keyPairs)
  const signingKeyPair = keyPairs[0]

  // 3. Generate JWT tokens
  const jwt1 = generateJwt(jwtPayload1, signingKeyPair)
  const jwt2 = generateJwt(jwtPayload2, signingKeyPair)
  const jwt3 = generateJwt(jwtPayload3, signingKeyPair)

  // 4. Set up fetch interceptor for Google certs
  setupFetchInterceptor({
    shouldIntercept: (url: string) => url === "https://www.googleapis.com/oauth2/v3/certs",
    mockResponse: jwks,
    statusCode: 200,
  })

  // 5. Use the provided test setup to ensure the same ContractService instance
  const {
    node,
    pxe,
    wallet,
    accounts,
    contractService,
    feePaymentMethod: paymentMethod,
    deployOptions,
  } = testSetup

  const userAccount = accounts[0]
  const deployerAccount = accounts[1]

  // 6. Set up additional PXE for admin operations
  const adminSetup = await setupAdditionalPXE(node)
  const adminWallet = adminSetup.wallet
  const adminDeployer = adminSetup.deployer

  // 7. Generate network ID
  const networkId = poseidon2Hash([BigInt(await node.getBlockNumber())]).toString()

  // 8. Initialize EmailRegistryServer
  const emailRegistryServer = new EmailRegistryServer(
    adminWallet as unknown as ObsidionWalletTest | ObsidionWallet,
    adminDeployer,
    networkId,
    contractService
  )

  // 9. Initialize JWKSyncService
  const jwkSyncService = new JWKSyncService(emailRegistryServer)

  // 10. Deploy email registry contract (if enabled)
  let emailRegistryContract: EmailRegistryContract
  if (deployContract) {
    emailRegistryContract = await emailRegistryServer.deployEmailRegistryAndInitialize(googleClientId)
  } else {
    // If not deploying, just deploy without initialization for basic setup
    emailRegistryContract = await emailRegistryServer.deployEmailRegistry()
  }
  const emailRegistryAddress = emailRegistryContract.address

  // 11. Sync JWK keys (if enabled)
  if (syncKeys && deployContract) {
    await jwkSyncService.syncJwkKeys()
  }

  // 12. Initialize EmailRegistryService
  const emailRegistryService = new EmailRegistryService(
    wallet as any,
    backendUrl,
    networkId,
    emailRegistryAddress,
  )

  // 13. Set up PublicKeyRegistry and process JWTs
  const publicKeyRegistry = new PublicKeyRegistry()

  const processed1 = await prepareJwtFromGoogle(jwt1, publicKeyRegistry)
  const processed2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
  const processed3 = await prepareJwtFromGoogle(jwt3, publicKeyRegistry)

  const processedJwt1 = processed1.input
  const processedJwt2 = processed2.input
  const processedJwt3 = processed3.input

  const subHash1 = processed1.subHash
  const subHash2 = processed2.subHash
  const subHash3 = processed3.subHash

  // 14. Calculate preEmailHash for each JWT
  const emailFields1 = bytesToFields(processedJwt1.email_bytes)
  const emailFields2 = bytesToFields(processedJwt2.email_bytes)
  const emailFields3 = bytesToFields(processedJwt3.email_bytes)

  const preEmailHash1 = poseidon2Hash(emailFields1)
  const preEmailHash2 = poseidon2Hash(emailFields2)
  const preEmailHash3 = poseidon2Hash(emailFields3)

  // 15. Calculate final email hashes
  const emailHash1 = poseidon2Hash([subHash1, preEmailHash1])
  const emailHash2 = poseidon2Hash([subHash2, preEmailHash2])
  const emailHash3 = poseidon2Hash([subHash3, preEmailHash3])

  // 16. Create user options
  const userOptions: SendInteractionOptions = {
    from: userAccount.getAddress(),
    fee: { paymentMethod },
  }
  const gasSettings = GasSettings.default({
    maxFeesPerGas: await node.getCurrentBaseFees(),
  })

  return {
    // Test infrastructure
    node,
    wallet: wallet as any,
    adminWallet: adminWallet as any,
    userAccount,
    deployerAccount,
    adminDeployer,
    contractService: contractService as any,
    paymentMethod,
    deployOptions,
    userOptions,
    gasSettings,

    // Email registry contracts and services
    emailRegistryServer,
    emailRegistryContract,
    emailRegistryAddress,
    emailRegistryService,
    jwkSyncService,
    publicKeyRegistry,

    // JWT data
    jwt1,
    jwt2,
    jwt3,
    processedJwt1,
    processedJwt2,
    processedJwt3,
    subHash1,
    subHash2,
    subHash3,
    preEmailHash1,
    preEmailHash2,
    preEmailHash3,
    emailHash1,
    emailHash2,
    emailHash3,

    // Network info
    networkId,
  }
}

/**
 * Cleanup function to restore fetch after tests
 */
export function cleanupEmailRegistryTest() {
  restoreFetch()
}

// Define the return type for our safe registration helper
export type SafeRegistrationResult =
  | { success: false; error: any }
  | { success: true; result: EmailTransactionResult }

/**
 * Special test helper for safely making email registration calls that are expected to fail
 */
export const expectEmailRegistrationToFail = async (
  emailRegistryService: EmailRegistryService,
  account: ObsidionAccount | BaseAccount,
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
      account as unknown as BaseAccount | BaseAccount,
      options,
    )
    // Must await the txPromise to see if the transaction actually succeeds or fails
    await result.txPromise
    console.log("result: ", result)
    return { success: true, result }
  } catch (error: any) {
    // Log the error but don't re-throw - this is expected to fail in test
    console.log("Email registration failed as expected:", error.message)
    return { success: false, error }
  }
}
