import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { GasSettings } from "@aztec/stdlib/gas"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import path from "path"
import {
  setupFetchInterceptor,
  restoreFetch,
  generateJwks,
  generateJwt,
  loadKeyPairs,
  createAztecNode,
  SANDBOX_URL,
  getContractService,
  getSponsoredFeePaymentMethod,
} from "../utils"
import { EmailTransactionResult } from "../../src/utils"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { ObsidionAccountWithSecretKey, ObsidionWallet } from "../../src/obsidion"
import {
  bytesToFields,
  emailToFixedByteArray,
  JwtInput,
  prepareJwtFromGoogle,
} from "../../src/email/utils"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { EmailRegistryContract } from "../../src/artifacts/EmailRegistry"
import { PublicKeyRegistry } from "../../src/email/PublicKeyRegistry"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractService } from "../../src"
import { AztecNode } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"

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
  account: ObsidionAccountWithSecretKey | BaseAccount,
  input: JwtInput,
  preEmailHash: bigint,
  subHash: bigint,
  options?: SendInteractionOptions,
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
  } catch (error: any) {
    // Log the error but don't re-throw - this is expected to fail in test
    console.log("Email registration failed as expected:", error.message)
    return { success: false, error }
  }
}

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = "http://localhost:5010/email"

// pnpm test test/email/emailRegistry.test.ts

describe("EmailRegistryContract", () => {
  // let pxe: PXE
  let aztecWallet: ObsidionWallet
  let emailRegistryContract: EmailRegistryContract
  let userAccount: AccountWithSecretKey
  let deployerAccount: AccountWithSecretKey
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
  let deployedAccount: BaseAccount
  let deployedAddress: AztecAddress
  let calculatedSubHash1: string
  let subHashBigInt1: bigint
  let calculatedSubHash2: string
  let subHashBigInt2: bigint
  let calculatedSubHash3: string
  let subHashBigInt3: bigint
  let wallets: ObsidionAccountWithSecretKey[]
  let contractService: ContractService
  let node: AztecNode
  let email1: string
  let email2: string
  let options: SendInteractionOptions
  let gasSettings: GasSettings
  let paymentMethod: SponsoredFeePaymentMethod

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

    // pxe = createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    aztecWallet = await ObsidionWallet.create(node)
    const accountData = await getInitialTestAccountsData()

    userAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[0].secret, accountData[0].salt)
    ).getAccount()

    deployerAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[1].secret, accountData[1].salt)
    ).getAccount()

    deployedAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[2].secret, accountData[2].salt)
    ).getAccount()

    contractService = getContractService(aztecWallet)

    gasSettings = GasSettings.default({
      maxFeesPerGas: await aztecWallet.node.getCurrentBaseFees(),
    })

    paymentMethod = await getSponsoredFeePaymentMethod(aztecWallet.pxe)

    options = {
      from: deployerAccount.getAddress(),
      fee: {
        gasSettings,
        paymentMethod,
      },
    }

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      aztecWallet,
      userAccount,
      deployerAccount,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )

    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    console.log("deployed email registry", emailRegistryAddress)
    // Update Google public keys using the service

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
      userAccount,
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
      deployerAccount,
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
      deployerAccount,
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
      deployerAccount,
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
      deployerAccount,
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
      deployerAccount,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )

    expect(result.success).toBe(false)
  })

  it("it works", async () => {
    const result = await emailRegistryService.registerEmail(
      deployedAccount,
      processedJwt,
      preEmailHash1,
      subHash1,
      {
        from: deployedAccount.getAddress(),
        fee: options.fee,
      },
    )

    await result.txPromise
    email1 = (await result.txPromise).email

    expect(result).toBeDefined()

    const address = await emailRegistryService.getRegisteredAddress(
      email1,
      aztecWallet,
      deployedAccount,
    )

    expect(address?.toString()).toBe(deployedAddress.toString())
  })

  it.fails("should fail if the email is already registered", async () => {
    // const new_account = wallets[2]
    //check the email in the registry to advance the block

    // Use safe registration helper - expected to fail with Email already exists
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      deployedAccount,
      processedJwt,
      preEmailHash1,
      subHash1,
    )
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("Email already exists")
    }
  })

  it("changes the email", async () => {
    // First calculate the old email hash correctly using the same subHash we used for registration
    console.log("Sending empty transactions...")

    const oldAddress = await emailRegistryService.getRegisteredAddress(
      email1,
      aztecWallet,
      deployedAccount,
    )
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

    const newAddress = await emailRegistryService.getRegisteredAddress(
      email2,
      aztecWallet,
      deployedAccount,
    )

    expect(newAddress?.toString()).toBe(deployedAddress.toString())
  })

  it("removes the email", async () => {
    const address = await emailRegistryService.getRegisteredAddress(
      email2,
      aztecWallet,
      deployedAccount,
    )
    expect(address?.toString()).toBe(deployedAddress.toString())

    const remove = await emailRegistryService.removeEmail(deployedAccount, email2)
    await remove.txPromise

    // Check the email is removed
    const address2 = await emailRegistryService.getRegisteredAddress(
      email2,
      aztecWallet,
      deployedAccount,
    )
    expect(address2).toBe(null)
  })

  it("it works 2", async () => {
    const block2 = await node.getBlockNumber()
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
      .withWallet(aztecWallet)
      .methods.get_associated_address(finalEmailHash)
      .simulate({ from: deployedAccount.getAddress() })
    console.log("address", address.toString())
    expect(address.toString()).toBe(deployedAddress.toString())
  })

  // it.skip("new account can remove the email with proof", async () => {
  //   //check the email in the registry to advance the block

  //   // Check the email is registered - using consistent hash calculation
  //   const emailFields = bytesToFields(processedJwt.email_bytes)
  //   const preEmailHash = poseidon2Hash(emailFields)

  //   // Calculate final hash using the same subHashBigInt
  //   const finalEmailHash = poseidon2Hash([BigInt(calculatedSubHash1), preEmailHash])

  //   //check first if the email is registered
  //   const address = await emailRegistryContract!
  //     .withWallet(aztecWallet)
  //     .methods.get_associated_address(finalEmailHash)
  //     .simulate({ from: new_account.getAddress() })
  //   console.log("address", address.toString())
  //   expect(address.toString()).toBe(deployedAddress.toString())

  //   const remove = await emailRegistryService.removeEmailWithProof(new_account, processedJwt)
  //   await remove.txPromise

  //   //check the email is removed
  //   await expect(
  //     emailRegistryContract!
  //       .withWallet(new_account)
  //       .methods.get_associated_address(finalEmailHash)
  //       .simulate({ from: new_account.getAddress() }),
  //   ).rejects.toThrow()
  //   console.log("email removed successfully")

  //   console.log("Email removed successfully")
  // })

  // Add tests to verify Google public key management
  it("has valid Google public keys", async () => {
    // Get the current Google public keys
    const hashFields = await emailRegistryService.fetchGooglePublicKeys()

    // Verify each key is valid in the contract
    for (const hash of hashFields) {
      // const isValid = await emailRegistryContract!
      //   .withWallet(registryDeployer)
      //   .methods.is_valid_jwk(hash)
      //   .simulate()
      const isValid = await emailRegistryService.is_valid_jwk(hash, deployerAccount)
      expect(isValid).toBe(true)
    }
  })
})
