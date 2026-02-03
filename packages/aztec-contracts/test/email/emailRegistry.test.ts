import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { GasSettings } from "@aztec/stdlib/gas"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import path from "path"
import {
  setupFetchInterceptor,
  restoreFetch,
  generateJwks,
  generateJwt,
  loadKeyPairs,
  setupTest,
  setupAdditionalPXE,
} from "../utils"
import { EmailTransactionResult } from "../../src/utils"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { ObsidionAccount, ObsidionWallet, ObsidionWalletTest } from "@obsidion/sdk"
import {
  bytesToFields,
  emailToFixedByteArray,
  JwtInput,
  prepareJwtFromGoogle,
} from "../../src/email/utils"
import { DeployOptions, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { EmailRegistryContract } from "../../src/artifacts/EmailRegistry"
import { PublicKeyRegistry } from "../../src/email/PublicKeyRegistry"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractService } from "../../src"
import { AztecNode } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { EmailRegistryServer } from "../../../backend/email-registry/src/services/EmailRegistryServer"
import { JWKSyncService } from "../../../backend/email-registry/src/services/JWKSyncService"
import { expectEmailRegistrationToFail, setupEmailRegistryTest } from "./utils"

// Set up handlers for unhandled rejections
process.on("unhandledRejection", (reason, promise) => {
  // This will catch unhandled rejections but allow the tests to continue
  console.log("Unhandled Rejection detected in test. This is probably expected in failing tests.")
  console.log("Reason:", reason)
})


const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = "http://localhost:5010/email"

// pnpm test test/email/emailRegistry.test.ts

describe("EmailRegistryContract", () => {
  // let pxe: PXE
  let wallet: ObsidionWalletTest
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
  let wallets: ObsidionAccount[]
  let contractService: any
  let node: AztecNode
  let email1: string
  let email2: string
  let deployOptions: DeployOptions
  let userOptions: SendInteractionOptions
  let gasSettings: GasSettings
  let paymentMethod: SponsoredFeePaymentMethod
  let emailRegistryServer: EmailRegistryServer

  beforeAll(async () => {
    const testSetup = await setupTest()
    const setup = await setupEmailRegistryTest(testSetup)
    emailRegistryService = setup.emailRegistryService
    deployerAccount = setup.deployerAccount
    userAccount = setup.userAccount
    processedJwt = setup.processedJwt1
    processedJwt2 = setup.processedJwt2
    processedJwt3 = setup.processedJwt3
    preEmailHash1 = setup.preEmailHash1
    preEmailHash2 = setup.preEmailHash2
    preEmailHash3 = setup.preEmailHash3
    subHash1 = setup.subHash1
    subHash2 = setup.subHash2
    subHash3 = setup.subHash3
    deployOptions = setup.deployOptions
    userOptions = setup.userOptions
    gasSettings = setup.gasSettings
    paymentMethod = setup.paymentMethod
    emailRegistryServer = setup.emailRegistryServer
    node = setup.node
    emailRegistryContract = setup.emailRegistryContract
    emailRegistryAddress = setup.emailRegistryAddress
    publicKeyRegistry = setup.publicKeyRegistry
    wallet = setup.wallet as any
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it.skip("rejects fake email for the email bytes", async () => {
    const myEmail = "goober@gmail.com"
    const myEmailBytes = emailToFixedByteArray(myEmail)

    const updatedProcessedJwt = { ...processedJwt, email_bytes: myEmailBytes }

    // Use safe registration helper - expected to fail with email mismatch
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      deployerAccount,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
      deployOptions,
    )

    console.log("result: ", result)

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("email mismatch")
    }
  })

  it.skip ("uses a different header and payload", async () => {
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
      deployOptions,
    )

    console.log("result: ", result)

    expect(result.success).toBe(false)
  })

  it.skip("uses a different signature", async () => {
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
      deployOptions,
    )

    console.log("result: ", result)

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("padded_sha256_hash")
    }
  })

  it.skip("uses a different nonce", async () => {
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
      deployOptions,
    )

    console.log("result: ", result)

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("jwt.nonce mismatch")
    }
  })

  it.skip("uses a different iat", async () => {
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
      deployOptions,
    )

    console.log("result: ", result)

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("jwt.iat")
    }
  })

  it.skip("uses a different payload", async () => {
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
      deployOptions,
    )
    console.log("result: ", result)

    expect(result.success).toBe(false)
  })

  it("it works", async () => {
    const result = await emailRegistryService.registerEmail(
      processedJwt,
      preEmailHash1,
      subHash1,
      userAccount,
      userOptions,
    )

    await result.txPromise
    email1 = (await result.txPromise).email

    expect(result).toBeDefined()

    const address = await emailRegistryService.getRegisteredAddress(email1, userAccount)
    console.log("address", address?.toString())
    expect(address?.toString()).toBe(userAccount.getAddress().toString())
  })

  it("should fail if the email is already registered", async () => {
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      userAccount,
      processedJwt,
      preEmailHash1,
      subHash1,
      userOptions,
    )
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("Assertion failed: Email already exists 'false'")
    }
  })

  it("changes the email", async () => {
    // First calculate the old email hash correctly using the same subHash we used for registration
    console.log("Sending empty transactions...")

    const oldAddress = await emailRegistryService.getRegisteredAddress(email1, userAccount)
    console.log("oldAddress", oldAddress?.toString())
    expect(oldAddress?.toString()).toBe(userAccount.getAddress().toString())

    // Change the email
    const change = await emailRegistryService.changeEmail(
      email1,
      processedJwt3,
      preEmailHash3,
      subHash3,
      userAccount,
      userOptions,
    )
    await change.txPromise
    email2 = (await change.txPromise).email

    const newAddress = await emailRegistryService.getRegisteredAddress(email2, userAccount)
    console.log("newAddress", newAddress?.toString())

    expect(newAddress?.toString()).toBe(userAccount.getAddress().toString())
  })

  it("removes the email", async () => {
    const address = await emailRegistryService.getRegisteredAddress(email2, userAccount)
    expect(address?.toString()).toBe(userAccount.getAddress().toString())

    const remove = await emailRegistryService.removeEmail(email2, userAccount, userOptions)
    await remove.txPromise

    // Check the email is removed
    const address2 = await emailRegistryService.getRegisteredAddress(email2, userAccount)
    expect(address2).toBe(null)
  })

  it("it works 2", async () => {
    const block2 = await node.getBlockNumber()
    console.log("block2", block2)

    const result = await emailRegistryService.registerEmail(
      processedJwt,
      preEmailHash1,
      subHash1,
      userAccount,
      userOptions,
    )
    await result.txPromise
    console.log("result", result)
    expect(result).toBeDefined()

    // Check the email is registered - using consistent hash calculation
    const emailFields = bytesToFields(processedJwt.email_bytes)
    const preEmailHash = poseidon2Hash(emailFields)

    // Calculate final hash using the same subHashBigInt
    calculatedSubHash1 = subHash1.toString()
    const finalEmailHash = poseidon2Hash([BigInt(calculatedSubHash1), preEmailHash])

    const address = await emailRegistryContract
      .withWallet(wallet)
      .methods.get_associated_address(finalEmailHash)
      .simulate({ from: userAccount.getAddress() })
    console.log("address", address.toString())
    expect(address.toString()).toBe(userAccount.getAddress().toString())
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
  //     .withWallet(wallet)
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
    const syncService = new JWKSyncService(emailRegistryServer)
    const hashFields = await syncService.fetchGooglePublicKeys(false)

    // Verify each key is valid in the contract
    for (const hash of hashFields) {
      const isValid = await emailRegistryContract
        .withWallet(wallet)
        .methods.is_valid_jwk(hash)
        .simulate({ from: userAccount.getAddress() })
      expect(isValid).toBe(true)
    }
  })
})
