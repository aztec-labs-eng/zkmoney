import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/foundation/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { BaseAccount } from "@aztec/aztec.js/account"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { PXE } from "@aztec/pxe/server"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import path from "path"

import {
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
  ObsidionWallet,
  RecoveryInstallArgs,
} from "../../src/obsidion/index.js"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  getSponsoredFeePaymentMethod,
  RecoveryNote,
} from "../../src/index.js"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/EcdsaK256AuthenticatorService.js"
import { MpkJwtRecoveryModuleService } from "../../src/services/MpkJwtRecoveryModuleService.js"
import { EmailRegistryService } from "../../src/services/EmailRegistryService.js"
import {
  EcdsaK256ModuleContract,
  MpkJwtRecoveryModuleContract,
  EmailRegistryContract,
  ObsidionAccountContract,
} from "../../src/artifacts/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import {
  SANDBOX_URL,
  TIMEOUT,
  getContractService,
  loadKeyPairs,
  generateJwks,
  generateJwt,
  setupFetchInterceptor,
  restoreFetch,
} from "../utils/index.js"
import { deployEcdsaAuthenticatorContract, createAuthenticator } from "../account/utils.js"
import {
  stringToFixedByteArray,
  bytesToFields,
  EMAIL_LEN,
  JwtInput,
  prepareJwtFromGoogle,
  PublicKeyRegistry,
} from "../../src/email/index.js"
import { mergeExecutionPayloads } from "@aztec/entrypoints/payload"
import { TxStatus, TxExecutionRequest } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto"

// pnpm test test/recovery/recovery.test.ts

let pxe: PXE
let node: AztecNode
let contractService: ContractService
let feePaymentMethod: SponsoredFeePaymentMethod
let deployOption: DeployOptions
let deployer: BaseAccount

// ECDSA Authenticator Service
let ecdsaK256Service: EcdsaK256AuthenticatorService
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface

// Recovery Module Service
let recoveryModuleService: MpkJwtRecoveryModuleService
let recoveryModuleContract: MpkJwtRecoveryModuleContract
let emailRegistryContract: EmailRegistryContract
let emailRegistryService: EmailRegistryService

// Obsidion Account
let obsidionWallet: ObsidionWallet
let obsidionAccount: ObsidionAccount
let secretKey: Fr

// JWT and Email test data
let jwt: string
let processedJwt: JwtInput
let preEmailHash: bigint
let subHash: bigint
let publicKeyRegistry: PublicKeyRegistry

// Recovery test data
const TEST_EMAIL = "test@example.com"
const TEST_MPK_PREIMAGE = Fr.random()
const GOOGLE_CLIENT_ID = "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = "http://localhost:5010/email"

// Recovery module config - use very short delays for testing
// (sandbox doesn't allow advancing blocks, so we use minimal values)
const MIN_DELAY = 1n // 1 second
const MAX_DELAY = 1000n // 1000 seconds
const MIN_EXPIRY = 1n // 1 second
const MAX_EXPIRY = 10000n // 10000 seconds

// Store installArgs at module level for use in propose test
let storedInstallArgs: RecoveryInstallArgs
let storedRecoveryIndex: Fr
let secondEcdsaAuthenticatorContract: EcdsaK256ModuleContract

function computeEmailHash(email: string): Fr {
  const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
  const emailFields = bytesToFields(emailBytes)
  const hash = poseidon2Hash(emailFields)
  return new Fr(hash)
}

async function computeMpkHash(mpkPreimage: Fr): Promise<Fr> {
  // Matches Noir: poseidon2_hash_with_separator([mpk_preimage], RECOVERY_ID_DOMAIN_SEPARATOR)
  // For now, use simple hash (domain separator = 0)
  return await poseidon2HashWithSeparator([mpkPreimage.toBigInt()], 0)
}

describe("E2E Recovery Module Tests", () => {
  beforeAll(async () => {
    // =========================================================================
    // JWT Setup - Mock Google OAuth flow
    // =========================================================================
    const now = Math.floor(Date.now() / 1000)
    const jwtPayload = {
      iat: now,
      exp: now + 86400,
      azp: "123456789-abc123.apps.googleusercontent.com",
      picture: "https://obsidion.xyz/obsidion-logo.png",
      jti: "abcdef123456789abcdef123456789abcdef1234",
      iss: "https://accounts.google.com",
      email_verified: true,
      sub: "123456789",
      aud: GOOGLE_CLIENT_ID,
      email: TEST_EMAIL,
      name: "Test User",
      family_name: "User",
      given_name: "Test",
      nonce: "42",
    }

    // Load keypairs and JWKS from test fixtures
    const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
    const keyPairs = loadKeyPairs(keyFilePath)
    const jwks = generateJwks(keyPairs)
    const signingKeyPair = keyPairs[0]
    jwt = generateJwt(jwtPayload, signingKeyPair)

    // Set up fetch interceptor to mock Google certs endpoint
    setupFetchInterceptor({
      shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
      mockResponse: jwks,
      statusCode: 200,
    })

    // =========================================================================
    // Aztec Setup
    // =========================================================================
    node = createAztecNodeClient(SANDBOX_URL)
    obsidionWallet = await ObsidionWallet.create(node)

    const accountData = (await getInitialTestAccountsData())[0]
    const prefundedAccount = await obsidionWallet.createSchnorrAccount(
      accountData.secret,
      accountData.salt,
    )

    deployer = await prefundedAccount.getAccount()
    console.log("deployer address:", deployer.getAddress().toString())

    contractService = await getContractService(obsidionWallet)
    pxe = obsidionWallet.pxe

    // Setup ECDSA K256 authenticator service
    ecdsaK256Service = createEcdsaK256AuthenticatorService(obsidionWallet, deployer)
    obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

    feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)
    deployOption = {
      from: deployer.getAddress(),
      fee: { paymentMethod: feePaymentMethod },
      skipInstancePublication: false,
    }

    // Deploy ECDSA authenticator module
    console.log("deploying ECDSA authenticator contract...")
    ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
      ecdsaK256Service,
      deployOption,
    )
    console.log("ECDSA authenticator:", ecdsaAuthenticatorContract.address.toString())
  }, TIMEOUT)

  afterAll(() => {
    // Restore original fetch after all tests
    restoreFetch()
  })

  describe("Recovery Module Deployment", () => {
    it("deploys and initializes EmailRegistry contract with JWK keys", async () => {
      console.log("deploying and initializing EmailRegistry contract...")

      const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

      // Use EmailRegistryService for proper initialization (deploys + adds JWK keys + adds audience)
      emailRegistryService = new EmailRegistryService(
        obsidionWallet,
        deployer,
        BACKEND_URL,
        GOOGLE_CLIENT_ID,
        networkID.toString(),
      )

      // This deploys AND initializes with JWK keys + audience
      emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()

      console.log("EmailRegistry deployed:", emailRegistryContract.address.toString())
      expect(emailRegistryContract.address).toBeDefined()

      // Setup JWT processing using the mock public keys
      publicKeyRegistry = new PublicKeyRegistry()
      const processed = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
      processedJwt = processed.input
      preEmailHash = processed.emailHash
      subHash = processed.subHash

      console.log("JWT processed successfully for email:", TEST_EMAIL)
    })

    it("deploys MpkJwtRecoveryModule contract with configurable delays", async () => {
      console.log("deploying MpkJwtRecoveryModule contract...")

      // Create service
      recoveryModuleService = new MpkJwtRecoveryModuleService(obsidionWallet, deployer)

      // Deploy module with short min/max delays for testing
      // This allows us to test propose/execute without waiting for real time
      recoveryModuleContract = await recoveryModuleService.deployModule(
        deployer.getAddress(), // admin
        emailRegistryContract.address,
        MIN_DELAY,
        MAX_DELAY,
        MIN_EXPIRY,
        MAX_EXPIRY,
        deployOption,
      )

      console.log("MpkJwtRecoveryModule deployed:", recoveryModuleContract.address.toString())
      console.log(
        "Config: minDelay=%d, maxDelay=%d, minExpiry=%d, maxExpiry=%d",
        MIN_DELAY,
        MAX_DELAY,
        MIN_EXPIRY,
        MAX_EXPIRY,
      )
      expect(recoveryModuleContract.address).toBeDefined()
    })
  })

  describe("Obsidion Account Setup", () => {
    it("creates Obsidion account with ECDSA authenticator (lazy mode)", async () => {
      // Create authenticator
      ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      // Create account - starts in lazy mode, can transact immediately
      secretKey = Fr.random()
      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      console.log("Obsidion account created:", obsidionAccount.getAddress().toString())
      console.log("Account is in lazy mode - can transact without switchAuthenticator")
      expect(obsidionAccount.getAddress()).toBeDefined()
    })

    // Note: Account deployment and authenticator enabling is handled by
    // buildRecoverySetupPayload during recovery installation
  })

  describe("Recovery Module State Queries", () => {
    it("returns 0 for latest recovery index on new account", async () => {
      const recoveryIndex = await recoveryModuleService.getLatestRecoveryIndex(
        obsidionAccount.getAddress(),
      )
      console.log("Recovery index:", recoveryIndex.toString())
      expect(recoveryIndex.toBigInt()).toBe(0n)
    })
  })

  // ============================================================================
  // BLOCKED TESTS: These require Noir bugs to be fixed first
  // - recovery_authwit.nr: witness indices all set to 0
  // - recovery_payload.nr: selector constants all set to 0
  // - mpk_with_salt_preimage capsule type mismatch
  // ============================================================================

  describe("Install Recovery Note", () => {
    it("publicly publish account class", async () => {
      const accountArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionAccount,
      )
      const publicClass = await ObsidionAccountContract.deploy(obsidionWallet, accountArtifact)
        .send({
          from: deployer.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait()
      expect(publicClass.status).toBe(TxStatus.SUCCESS)
    })

    it("builds recovery setup payload (deploy + enable + install)", async () => {
      // Use the actual email hash from JWT (registered in EmailRegistry)
      const emailHash = new Fr(poseidon2Hash([subHash, preEmailHash]))
      const mpkHash = await computeMpkHash(TEST_MPK_PREIMAGE)
      const recoveryIndex = await recoveryModuleService.getLatestRecoveryIndex(
        obsidionAccount.getAddress(),
      )

      // Store for propose test
      storedRecoveryIndex = new Fr(recoveryIndex.toBigInt())

      // Deploy a second authenticator for recovery target
      secondEcdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )

      // Use delay/expiry values within the configured min/max range
      const installArgs: RecoveryInstallArgs = {
        recoveryIndex: storedRecoveryIndex,
        mpkHash,
        emailHash,
        delay: new Fr(MIN_DELAY + 1n), // Just above minimum
        expiry: new Fr(MIN_EXPIRY + 100n), // Just above minimum
        newAuthmodAddress: secondEcdsaAuthenticatorContract.address,
      }

      // Store for propose test
      storedInstallArgs = installArgs

      // Build the combined setup payload:
      // 1. Deploy account publicly (if not already deployed)
      // 2. Enable recovery module as authenticator
      // 3. Install recovery note
      const setupPayload = await recoveryModuleService.buildRecoverySetupPayload(
        obsidionAccount,
        installArgs,
      )

      console.log(
        "Setup payload created:",
        setupPayload?.calls.length ?? 0,
        "calls:",
        setupPayload?.calls.map((c) => c.name),
      )
      expect(setupPayload).toBeDefined()
      expect(setupPayload!.calls.length).toBeGreaterThan(0)

      if (!setupPayload) {
        throw new Error("Setup payload is undefined")
      }

      const tx = await obsidionAccount.sendTxWithFee(setupPayload, feePaymentMethod)

      expect(tx.status).toBe(TxStatus.SUCCESS)
      console.log("Setup transaction hash:", tx.txHash.toString())

      const contractInstance = await obsidionWallet.node.getContract(recoveryModuleContract.address)
      expect(contractInstance).toBeDefined()

      // verify module enabling and installation.
      const isModuleEnabled = await obsidionAccount.isAuthenticatorValid(
        recoveryModuleContract.address,
      )
      expect(isModuleEnabled).toBe(true)

      // Verify recovery note was installed with correct values
      const recoveryNote: RecoveryNote = await recoveryModuleService.getRecoveryNote(
        obsidionAccount.getAddress(),
        recoveryIndex,
      )

      console.log("Recovery note installed:", {
        delay: recoveryNote.delay,
        expiry: recoveryNote.expiry,
        email_hash: recoveryNote.email_hash,
        mpk_hash: recoveryNote.mpk_hash,
        owner: recoveryNote.owner?.toString(),
        new_authmod_address: recoveryNote.new_authmod_address?.toString(),
      })

      // Verify all fields match what we passed in installArgs
      expect(recoveryNote.delay).toBe(installArgs.delay.toBigInt())
      expect(recoveryNote.expiry).toBe(installArgs.expiry.toBigInt())
      expect(recoveryNote.email_hash).toBe(installArgs.emailHash.toBigInt())
      expect(recoveryNote.mpk_hash).toBe(installArgs.mpkHash.toBigInt())
      expect(recoveryNote.owner.toString()).toBe(obsidionAccount.getAddress().toString())
      expect(recoveryNote.new_authmod_address.toString()).toBe(
        installArgs.newAuthmodAddress.toString(),
      )
    })
  })

  describe("Propose Recovery", () => {
    it("proposes recovery with valid JWT + MPK preimage", async () => {
      console.log("\n=== Propose Recovery Test ===")

      // The outerHash is used by the recovery module to load auth witness + capsules
      // For now, we use a random value - in production this would be derived from RecoveryPayload
      const outerHash = Fr.random()

      console.log("Building propose recovery tx request...")
      console.log("  account:", obsidionAccount.getAddress().toString())
      console.log("  recoveryModuleAddress:", recoveryModuleContract.address.toString())
      console.log("  outerHash:", outerHash.toString())
      console.log("  recoveryIndex:", storedRecoveryIndex.toString())
      console.log("  mpkPreimage:", TEST_MPK_PREIMAGE.toString())
      console.log("  jwtInput email_bytes length:", processedJwt.email_bytes.length)
      console.log("  jwtInput jwt_iat:", processedJwt.jwt_iat)

      const nodeInfo = await node.getNodeInfo()

      // Get the fee/sponsor call from the fee payment method
      // This needs to be at function_calls[0] when feePaymentMethodOptions=0 (EXTERNAL)
      const feeExecutionPayload = await feePaymentMethod.getExecutionPayload()
      const feeSetupCall = feeExecutionPayload.calls[0]
      console.log("  feeSetupCall:", feeSetupCall?.name, "to:", feeSetupCall?.to.toString())

      // Build the propose recovery transaction request
      // feePaymentMethodOptions=0 (EXTERNAL) expects a setup call at index 0
      const txRequest: TxExecutionRequest =
        await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: storedRecoveryIndex,
          setupCall: feeSetupCall, // Fee call goes at function_calls[0]
          methodInputs: {
            mpkWithSaltPreimage: TEST_MPK_PREIMAGE,
            jwtInput: processedJwt,
          },
          gasSettings: GasSettings.default({
            maxFeesPerGas: await node.getCurrentBaseFees(),
          }),
          chainId: nodeInfo.l1ChainId,
          version: nodeInfo.rollupVersion ?? 1,
          options: {
            feePaymentMethodOptions: 0, // EXTERNAL - setup call at index 0
            cancellable: false,
          },
        })

      console.log("\nTxRequest details:")
      console.log("  origin:", txRequest.origin.toString())
      console.log("  functionSelector:", txRequest.functionSelector.toString())
      console.log("  authWitnesses count:", txRequest.authWitnesses.length)
      txRequest.authWitnesses.forEach((w, i) => {
        console.log(
          `    [${i}] hash=${w.requestHash.toString()}, witness[0]=${w.witness[0]?.toString()}`,
        )
      })
      console.log("  capsules count:", txRequest.capsules.length)

      console.log("\nProving and sending propose recovery tx...")

      // Prove and send the transaction
      const provenTx = await pxe.proveTx(txRequest)
      const tx = await provenTx.toTx()
      await node.sendTx(tx)
      const txHash = await tx.getTxHash()

      console.log("Propose recovery tx sent:", txHash.toString())

      // Wait for transaction to be mined using SentTx
      const { SentTx } = await import("@aztec/aztec.js/contracts")
      const sentTx = new SentTx(node, async () => txHash)
      const receipt = await sentTx.wait({ timeout: 120 })
      console.log("Propose recovery tx status:", receipt.status)

      expect(receipt.status).toBe(TxStatus.SUCCESS)
      console.log("=== Propose Recovery Test PASSED ===")
    })

    it.skip("rejects proposal with invalid email hash", async () => {
      // This test validates that the recovery module correctly rejects
      // JWT verification when email doesn't match the stored email_hash

      console.log("Invalid email test - TODO")
    })

    it.skip("rejects proposal with invalid MPK preimage", async () => {
      // This test validates that the recovery module correctly rejects
      // when MPK preimage doesn't hash to stored mpk_hash

      console.log("Invalid MPK test - TODO")
    })
  })

  describe("Execute Recovery", () => {
    it(
      "executes recovery after delay period",
      async () => {
        // Prerequisites:
        // - Install note was done in earlier test
        // - Propose recovery was done in earlier test
        // - We used MIN_DELAY=1 (1 second) so delay should have passed by now

        // Create a fresh authenticator for the recovery target
        // This gives us a new keypair to install on the new authenticator module
        const newRecoveryAuthenticator = await ecdsaK256Service.createAuthenticator("1", "")
        if (!newRecoveryAuthenticator) {
          throw new Error("Failed to create recovery authenticator")
        }

        // Get the public key from the new authenticator
        const pubkeys = await newRecoveryAuthenticator.getPubkeys()
        const pubkeyX = pubkeys.subarray(0, 32)
        const pubkeyY = pubkeys.subarray(32, 64)

        // Build the install call for the new authenticator module
        // (the one specified in the recovery note's newAuthmodAddress)
        const newAuthenticatorInstallCall = await ecdsaK256Service.getInstallCall(
          pubkeyX,
          pubkeyY,
          new Fr(1), // pubkey index 1 for the new key
          secondEcdsaAuthenticatorContract.address, // target the recovery authenticator
        )

        console.log("Execute Recovery Test:")
        console.log("  recoveryIndex:", storedRecoveryIndex.toString())
        console.log(
          "  newAuthenticatorAddress:",
          secondEcdsaAuthenticatorContract.address.toString(),
        )
        console.log("  pubkeyX:", pubkeyX.toString("hex"))
        console.log("  pubkeyY:", pubkeyY.toString("hex"))

        // Get fee setup call
        const feeExecutionPayload = await feePaymentMethod.getExecutionPayload()
        const feeSetupCall = feeExecutionPayload.calls[0]

        const nodeInfo = await node.getNodeInfo()

        // Build the execute recovery tx request
        const txRequest = await recoveryModuleService.buildExecuteRecoveryTxRequest({
          account: obsidionAccount,
          recoveryIndex: storedRecoveryIndex,
          newAuthenticatorAddress: secondEcdsaAuthenticatorContract.address,
          newAuthenticatorInstallCall,
          setupCall: feeSetupCall, // Fee call goes at function_calls[0]
          gasSettings: GasSettings.default({
            maxFeesPerGas: await node.getCurrentBaseFees(),
          }),
          chainId: nodeInfo.l1ChainId,
          version: nodeInfo.rollupVersion ?? 1,
          options: {
            feePaymentMethodOptions: 0, // EXTERNAL (sponsor pays)
            cancellable: false,
          },
        })

        console.log("Execute TxRequest built:")
        console.log("  origin:", txRequest.origin.toString())
        console.log(
          "  functionSelector:",
          txRequest.firstCallArgsHash.toString().substring(0, 10) + "...",
        )

        console.log("\nProving and sending execute recovery tx...")

        // Prove and send the transaction
        const provenTx = await pxe.proveTx(txRequest)
        const tx = await provenTx.toTx()
        await node.sendTx(tx)
        const txHash = await tx.getTxHash()

        console.log("Execute recovery tx sent:", txHash.toString())

        // Wait for transaction to be mined
        const { SentTx } = await import("@aztec/aztec.js/contracts")
        const sentTx = new SentTx(node, async () => txHash)
        const txReceipt = await sentTx.wait()

        console.log("Execute tx status:", txReceipt.status)
        expect(txReceipt.status).toBe(TxStatus.SUCCESS)

        // Verify the new authenticator is now enabled on the account
        const isNewAuthEnabled = await obsidionAccount.isAuthenticatorValid(
          secondEcdsaAuthenticatorContract.address,
        )
        console.log("New authenticator enabled:", isNewAuthEnabled)
        expect(isNewAuthEnabled).toBe(true)

        // Verify the recovery note data is still accessible
        // (it should exist but the install args contain the new auth info)
        const mod = await recoveryModuleService.getModuleContract()
        const recoveryNote = await mod.methods
          .get_recovery_note(obsidionAccount.getAddress(), storedRecoveryIndex)
          .simulate({ from: obsidionAccount.getAddress() })
        console.log(
          "Recovery note new_authmod_address:",
          recoveryNote.new_authmod_address.toString(),
        )
        console.log(
          "Expected new_authmod_address:",
          secondEcdsaAuthenticatorContract.address.toString(),
        )
        expect(recoveryNote.new_authmod_address.toString()).toBe(
          secondEcdsaAuthenticatorContract.address.toString(),
        )

        console.log("=== Execute Recovery Test PASSED ===")
      },
      TIMEOUT,
    )

    it.skip("rejects execution before delay expires", async () => {
      // Validates timing check in is_recovery_executable

      console.log("Early execution rejection test - blocked until Noir fixes")
    })

    it.skip("rejects execution after expiry", async () => {
      // Validates expiry check in is_recovery_executable

      console.log("Expired recovery rejection test - blocked until Noir fixes")
    })
  })

  describe("Recovery Cancellation", () => {
    it.skip("allows account owner to cancel pending recovery", async () => {
      // Test that the account owner (with current authenticator) can
      // cancel a pending recovery proposal via uninstall

      console.log("Cancel recovery test - blocked until Noir fixes")
    })
  })
})
