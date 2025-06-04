import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { EmailRegistryContract } from "../../src/artifacts/index.js"
import {
  AccountWallet,
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  ContractArtifact,
  createPXEClient,
  Fr,
  PXE,
} from "@aztec/aztec.js"
import { SANDBOX_URL } from "../constants.js"
import {
  bytesToFields,
  emailToFixedByteArray,
  prepareJwtFromGoogle,
} from "../../src/email/utils.js"
import { PublicKeyRegistry } from "../../src/email"
import { ContractService, EmailRegistryService } from "../../src/services"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { setupFetchInterceptor, restoreFetch } from "../utils/customizableFetchInterceptor"
import { generateJwks, generateJwt, loadKeyPairs } from "../utils/jwt.js"
import path from "path"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import { KernelAccountWalletWithKey } from "../../src/kernel/KernelAccountWalletWithKey.js"
import { createAztecNode } from "../helper.js"
import { SendMethodOptions } from "@aztec/aztec.js"
import { JwtInput } from "../../src/email/utils.js"
import { EmailTransactionResult } from "../../src/utils/types.js"
import { GasSettings } from "@aztec/stdlib/gas"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method.js"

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
  account: KernelAccountWalletWithKey | AccountWalletWithSecretKey,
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

// pnpm test test/email/emailRegistry.test.ts

describe("EmailRegistryContract", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let registryDeployer: AccountWalletWithSecretKey
  let user: AccountWalletWithSecretKey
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
  let subHash1: bigint
  let subHash2: bigint
  let subHash3: bigint
  let deployedAccount: AccountWalletWithSecretKey
  let deployedAddress: AztecAddress
  let calculatedSubHash1: string
  let subHashBigInt1: bigint
  let calculatedSubHash2: string
  let subHashBigInt2: bigint
  let calculatedSubHash3: string
  let subHashBigInt3: bigint
  let wallets: AccountWalletWithSecretKey[]
  let contractService: ContractService
  let node: AztecNode
  let email1: string
  let email2: string
  let paymentMethod: SponsoredFeePaymentMethod
  let options: SendMethodOptions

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

    pxe = createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    wallets = await getDeployedTestAccountsWallets(pxe)
    registryDeployer = wallets[0]
    user = wallets[1]

    contractService = ContractService.getInstance(node, pxe, "sandbox")

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await pxe.getCurrentBaseFees(),
    })
    paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    options = {
      fee: {
        gasSettings,
        paymentMethod,
      },
    }

    // jwt = process.env.JWT!
    // jwt2 = process.env.JWT2!
    // console.log("jwt", jwt)
    // console.log("jwt2", jwt2)

    const networkID = poseidon2Hash([BigInt(await pxe.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      registryDeployer,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
      AztecAddress.fromString(ADDRESS_REGISTRY_ADDRESS),
    )
    // await emailRegistryService.initialize()
    // emailRegistryContract = await emailRegistryService.getOrDeployContract()
    // emailRegistryAddress = emailRegistryContract.address
    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    console.log("deployed email registry", emailRegistryAddress)
    // Update Google public keys using the service
    // await emailRegistryService.updateContractJWK_ID(emailRegistryContract)
    await emailRegistryService.addAudToContract()

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2Result = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    const processedJwt3Result = await prepareJwtFromGoogle(jwt3, publicKeyRegistry)
    processedJwt = processedJwt1.input
    processedJwt2 = processedJwt2Result.input
    processedJwt3 = processedJwt3Result.input
    preEmailHash1 = processedJwt1.emailHash
    preEmailHash2 = processedJwt2Result.emailHash
    preEmailHash3 = processedJwt3Result.emailHash
    subHash1 = processedJwt1.subHash
    subHash2 = processedJwt2Result.subHash
    subHash3 = processedJwt3Result.subHash

    // await sendEmptyTxs(registryDeployer!, pxe, 4)

    deployedAccount = wallets[2]
    deployedAddress = deployedAccount.getAddress()

    calculatedSubHash1 = subHash1.toString()
    subHashBigInt1 = BigInt(subHash1)
    calculatedSubHash2 = subHash2.toString()
    subHashBigInt2 = BigInt(subHash2)
    calculatedSubHash3 = subHash3.toString()
    subHashBigInt3 = BigInt(subHash3)
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it.fails("use fake email for the email bytes", async () => {
    const myEmail = "goober@gmail.com"
    const myEmailBytes = emailToFixedByteArray(myEmail)

    const updatedProcessedJwt = { ...processedJwt, email_bytes: myEmailBytes }

    // Use safe registration helper - expected to fail with email mismatch
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      user,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("email mismatch")
    }
  })

  it.fails("uses a different header and payload", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      header_and_payload: processedJwt2.header_and_payload,
    }

    // Use safe registration helper - expected to fail
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      registryDeployer,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )

    expect(result.success).toBe(false)
  })

  it.fails("uses a different signature", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      signature_limbs: processedJwt2.signature_limbs,
    }

    // Use safe registration helper - expected to fail with padded_sha256_hash error
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      registryDeployer,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("padded_sha256_hash")
    }
  })

  it.fails("uses a different nonce", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      jwt_nonce: processedJwt2.jwt_nonce,
    }

    // Use safe registration helper - expected to fail with jwt.nonce mismatch error
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      registryDeployer,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("jwt.nonce mismatch")
    }
  })

  it.fails("uses a different iat", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      jwt_iat: processedJwt2.jwt_iat,
    }

    // Use safe registration helper - expected to fail with jwt.iat mismatch error
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      registryDeployer,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("jwt.iat")
    }
  })

  it.fails("uses a different payload", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      payload_json: processedJwt2.payload_json,
    }

    // Use safe registration helper - expected to fail
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      registryDeployer,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )

    expect(result.success).toBe(false)
  })

  it.only("it works", async () => {
    const result = await emailRegistryService.registerEmail(
      deployedAccount,
      processedJwt,
      preEmailHash1,
      subHash1,
      options,
      emailRegistryAddress,
    )

    await result.txPromise
    email1 = (await result.txPromise).email

    expect(result).toBeDefined()

    const address = await emailRegistryService.getRegisteredAddress(email1, deployedAccount)

    expect(address?.toString()).toBe(deployedAddress.toString())
  })

  it.fails("should fail if the email is already registered", async () => {
    const new_account = wallets[2]
    //check the email in the registry to advance the block

    // Use safe registration helper - expected to fail with Email already exists
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      new_account,
      processedJwt,
      preEmailHash1,
      subHash1,
    )
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("Email already exists")
    }
  })

  it.only("changes the email", async () => {
    // First calculate the old email hash correctly using the same subHash we used for registration
    console.log("Sending empty transactions...")
    // await sendEmptyTxs(deployedAccount, pxe, 1)

    const oldAddress = await emailRegistryService.getRegisteredAddress(email1, deployedAccount)
    expect(oldAddress?.toString()).toBe(deployedAddress.toString())

    // Change the email
    const change = await emailRegistryService.changeEmail(
      deployedAccount,
      email1,
      processedJwt3,
      preEmailHash3,
      subHash3,
    )
    await change.txPromise
    email2 = (await change.txPromise).email

    // await sendEmptyTxs(deployedAccount, pxe, 1)

    const newAddress = await emailRegistryService.getRegisteredAddress(email2, deployedAccount)

    expect(newAddress?.toString()).toBe(deployedAddress.toString())
  })

  it.only("removes the email", async () => {
    const address = await emailRegistryService.getRegisteredAddress(email2, deployedAccount)
    expect(address?.toString()).toBe(deployedAddress.toString())

    const remove = await emailRegistryService.removeEmail(deployedAccount, email2)
    await remove.txPromise

    // Check the email is removed
    const address2 = await emailRegistryService.getRegisteredAddress(email2, deployedAccount)
    expect(address2).toBe(null)
  })

  it.only("it works 2", async () => {
    const block2 = await pxe.getBlockNumber()
    console.log("block2", block2)

    const result = await emailRegistryService.registerEmail(
      deployedAccount,
      processedJwt,
      preEmailHash1,
      subHash1,
    )
    await result.txPromise
    console.log("result", result)
    expect(result).toBeDefined()

    // Check the email is registered - using consistent hash calculation
    const emailFields = bytesToFields(processedJwt.email_bytes)
    const preEmailHash = poseidon2Hash(emailFields)

    // Calculate final hash using the same subHashBigInt
    const finalEmailHash = poseidon2Hash([BigInt(calculatedSubHash1), preEmailHash])

    const address = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.get_associated_address(finalEmailHash)
      .simulate()
    console.log("address", address.toString())
    expect(address.toString()).toBe(deployedAddress.toString())
  })

  it.only("new account can remove the email with proof", async () => {
    const new_account = wallets[2]
    //check the email in the registry to advance the block

    // Check the email is registered - using consistent hash calculation
    const emailFields = bytesToFields(processedJwt.email_bytes)
    const preEmailHash = poseidon2Hash(emailFields)

    // Calculate final hash using the same subHashBigInt
    const finalEmailHash = poseidon2Hash([BigInt(calculatedSubHash1), preEmailHash])

    //check first if the email is registered
    const address = await emailRegistryContract!
      .withWallet(new_account)
      .methods.get_associated_address(finalEmailHash)
      .simulate()
    console.log("address", address.toString())
    expect(address.toString()).toBe(deployedAddress.toString())

    const remove = await emailRegistryService.removeEmailWithProof(new_account, processedJwt)
    await remove.txPromise

    //check the email is removed
    await expect(
      emailRegistryContract!
        .withWallet(new_account)
        .methods.get_associated_address(finalEmailHash)
        .simulate(),
    ).rejects.toThrow()
    console.log("email removed successfully")

    console.log("Email removed successfully")
  })

  // Add tests to verify Google public key management
  it.only("has valid Google public keys", async () => {
    // Get the current Google public keys
    const hashFields = await emailRegistryService.fetchGooglePublicKeys()

    // Verify each key is valid in the contract
    for (const hash of hashFields) {
      // const isValid = await emailRegistryContract!
      //   .withWallet(registryDeployer)
      //   .methods.is_valid_jwk(hash)
      //   .simulate()
      const isValid = await emailRegistryService.is_valid_jwk(hash, registryDeployer)
      expect(isValid).toBe(true)
    }
  })
})
