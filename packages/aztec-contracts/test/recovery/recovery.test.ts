import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { BaseAccount } from "@aztec/aztec.js/account"
import { DeployOptions, SentTx } from "@aztec/aztec.js/contracts"
import { AztecNode } from "@aztec/aztec.js/node"
import { PXE } from "@aztec/pxe/server"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import path from "path"

import {
  AuthenticatorStatus,
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
  ObsidionWalletTest,
  RecoveryInstallArgs,
} from "../../src/obsidion/index.js"
import { ContractService, DEFAULT_CONTRACTS, RecoveryNote } from "../../src/index.js"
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
  TIMEOUT,
  loadKeyPairs,
  generateJwks,
  generateJwt,
  setupFetchInterceptor,
  restoreFetch,
  setupTest,
  profileTxRequest,
  shouldProfile,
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
import { TxStatus, TxExecutionRequest } from "@aztec/stdlib/tx"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { FunctionCall } from "@aztec/stdlib/abi"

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
let obsidionWallet: ObsidionWalletTest
let obsidionAccount: ObsidionAccount
let secretKey: Fr

// JWT and Email test data
let jwt: string
let processedJwt: JwtInput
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
let storedRecoveryIndex: bigint
let secondEcdsaAuthenticatorContract: EcdsaK256ModuleContract

async function computeEmailHash(email: string): Promise<Fr> {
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

    const {
      node: _node,
      pxe: _pxe,
      wallet,
      accounts: _accounts,
      contractService: _contractService,
      feePaymentMethod: _feePaymentMethod,
      deployOptions: _deployOptions,
    } = await setupTest(false)

    node = _node
    pxe = _pxe
    obsidionWallet = wallet
    deployer = _accounts[0]
    contractService = _contractService
    feePaymentMethod = _feePaymentMethod
    deployOption = _deployOptions

    // Setup ECDSA K256 authenticator service
    ecdsaK256Service = createEcdsaK256AuthenticatorService(obsidionWallet, deployer)
    obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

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
      emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize(
        deployOption,
      )

      console.log("EmailRegistry deployed:", emailRegistryContract.address.toString())
      expect(emailRegistryContract.address).toBeDefined()

      // Setup JWT processing using the mock public keys
      publicKeyRegistry = new PublicKeyRegistry()
      const processed = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
      processedJwt = processed.input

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
      expect(recoveryIndex).toBe(0n)
    })
  })

  describe("Obsidion Account's Contract Class Deployment", () => {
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
  })

  // ============================================================================
  // BLOCKED TESTS: These require Noir bugs to be fixed first
  // - recovery_authwit.nr: witness indices all set to 0
  // - recovery_payload.nr: selector constants all set to 0
  // - mpk_with_salt_preimage capsule type mismatch
  // ============================================================================

  describe("Install Recovery Note", () => {
    it("builds recovery setup payload (deploy + enable + install)", async () => {
      // Use the email hash computed directly from email bytes (matching contract's emailHashFromBytes)
      const emailHash = await computeEmailHash(TEST_EMAIL)
      const mpkHash = await computeMpkHash(TEST_MPK_PREIMAGE)
      const recoveryIndex = await recoveryModuleService.getLatestRecoveryIndex(
        obsidionAccount.getAddress(),
      )

      // Store for propose test
      storedRecoveryIndex = recoveryIndex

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
        setupPayload?.calls.map((c: FunctionCall) => c.name),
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
      const authStatus = await obsidionAccount.getAuthenticatorStatus(
        recoveryModuleContract.address,
      )
      expect(authStatus).toBe(AuthenticatorStatus.ENABLED)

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

      // Get the fee/sponsor call from the fee payment method
      // This needs to be at function_calls[0] when feePaymentMethodOptions=0 (EXTERNAL)
      const feeSetupCall = (await feePaymentMethod.getExecutionPayload()).calls[0]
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

      // Profile if enabled
      if (shouldProfile()) {
        await profileTxRequest(pxe, txRequest, "entrypoint_propose_recovery")
      }

      console.log("\nProving and sending propose recovery tx...")

      // Prove and send the transaction
      const provenTx = await pxe.proveTx(txRequest)
      const tx = await provenTx.toTx()
      await node.sendTx(tx)
      const txHash = await tx.getTxHash()

      console.log("Propose recovery tx sent:", txHash.toString())

      // Wait for transaction to be mined using SentTx
      const sentTx = new SentTx(node, async () => txHash)
      const receipt = await sentTx.wait({ timeout: 120 })
      console.log("Propose recovery tx status:", receipt.status)

      expect(receipt.status).toBe(TxStatus.SUCCESS)
      console.log("=== Propose Recovery Test PASSED ===")
    })

    it(
      "rejects proposal with invalid email hash",
      async () => {
        // Install a recovery note with a WRONG email hash, then try to propose with valid JWT
        console.log("=== Invalid Email Hash Test ===")

        // Get a new recovery index for this test
        const mod = await recoveryModuleService.getModuleContract()
        const latestIndex = await mod.methods
          .get_latest_recovery_index(obsidionAccount.getAddress())
          .simulate({ from: obsidionAccount.getAddress() })
        const wrongEmailRecoveryIndex = latestIndex

        console.log("  wrongEmailRecoveryIndex:", wrongEmailRecoveryIndex.toString())

        // Install with a WRONG email hash (random)
        const wrongEmailHash = Fr.random()
        const installArgs: RecoveryInstallArgs = {
          recoveryIndex: wrongEmailRecoveryIndex,
          mpkHash: storedInstallArgs.mpkHash, // Use same MPK hash
          emailHash: wrongEmailHash, // WRONG email hash!
          delay: new Fr(MIN_DELAY + 1n),
          expiry: new Fr(MIN_EXPIRY + 100n),
          newAuthmodAddress: secondEcdsaAuthenticatorContract.address,
        }

        // Install the recovery note
        const installPayload = await recoveryModuleService.getInstallCall(installArgs)
        const installTx = await obsidionAccount.sendTxWithFee(installPayload, feePaymentMethod)
        expect(installTx.status).toBe(TxStatus.SUCCESS)
        console.log("  Installed recovery note with wrong email hash")

        // Now try to propose with valid JWT (email won't match)
        const outerHash = Fr.random()
        const feeSetupCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        const txRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: wrongEmailRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: TEST_MPK_PREIMAGE, // Correct MPK
            jwtInput: processedJwt, // Valid JWT but email won't match stored hash
          },
        })

        // Try to prove - should fail with "invalid email hash"
        await expect(pxe.proveTx(txRequest)).rejects.toThrow()
        console.log("=== Invalid Email Hash Test PASSED (correctly rejected) ===")
      },
      TIMEOUT,
    )

    it(
      "rejects proposal with invalid MPK preimage",
      async () => {
        // Use a WRONG MPK preimage that doesn't hash to the stored mpk_hash
        const wrongMpkPreimage = Fr.random()

        console.log("=== Invalid MPK Preimage Test ===")
        console.log("  storedMpkHash:", storedInstallArgs.mpkHash.toString())
        console.log("  wrongMpkPreimage:", wrongMpkPreimage.toString())

        const outerHash = Fr.random()
        const feeSetupCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        // Build propose tx with wrong MPK preimage
        const txRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: storedRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: wrongMpkPreimage, // WRONG!
            jwtInput: processedJwt,
          },
        })

        // Try to prove - should fail with "invalid mpk hash"
        await expect(pxe.proveTx(txRequest)).rejects.toThrow()
        console.log("=== Invalid MPK Preimage Test PASSED (correctly rejected) ===")
      },
      TIMEOUT,
    )

    it(
      "rejects proposal with invalid module address",
      async () => {
        // Build propose tx but override auth witness with wrong module address
        console.log("=== Invalid Module Address Test ===")

        const outerHash = Fr.random()
        const feeSetupCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        // Build propose tx normally
        const txRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: storedRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: TEST_MPK_PREIMAGE,
            jwtInput: processedJwt,
          },
        })

        // Tamper with the auth witness to use a wrong module address
        // The auth witness layout: [recovery_module_address, recovery_index, capsule_slot, ...]
        // We replace the first one with a random address
        const tamperedWitnesses = txRequest.authWitnesses.map((w) => {
          // Create a new auth witness with wrong module address
          const tamperedValues = [...w.witness]
          if (tamperedValues.length > 0) {
            tamperedValues[0] = Fr.random() // Wrong module address
          }
          return new AuthWitness(w.requestHash, tamperedValues)
        })

        // Create a new TxExecutionRequest with tampered witnesses
        const tamperedTxRequest = TxExecutionRequest.from({
          origin: txRequest.origin,
          firstCallArgsHash: txRequest.firstCallArgsHash,
          functionSelector: txRequest.functionSelector,
          txContext: txRequest.txContext,
          authWitnesses: tamperedWitnesses,
          capsules: txRequest.capsules,
          argsOfCalls: [],
          salt: Fr.random(),
        })

        // Try to prove - should fail with "invalid module address"
        await expect(pxe.proveTx(tamperedTxRequest)).rejects.toThrow()
        console.log("=== Invalid Module Address Test PASSED (correctly rejected) ===")
      },
      TIMEOUT,
    )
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

        const latestEcdsaPubkeyIndex = await ecdsaK256Service.getLatestPubkeyIndex(
          obsidionAccount.getAddress(),
          secondEcdsaAuthenticatorContract.address,
        )

        // Build the install call for the new authenticator module
        // (the one specified in the recovery note's newAuthmodAddress)
        const newAuthenticatorInstallCall = await ecdsaK256Service.getInstallCall(
          pubkeyX,
          pubkeyY,
          latestEcdsaPubkeyIndex,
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
        const feeSetupCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        // Build the execute recovery tx request
        const txRequest = await recoveryModuleService.buildExecuteRecoveryTxRequest({
          account: obsidionAccount,
          recoveryIndex: storedRecoveryIndex,
          newAuthenticatorAddress: secondEcdsaAuthenticatorContract.address,
          newAuthenticatorInstallCall,
          setupCall: feeSetupCall, // Fee call goes at function_calls[0]
        })

        console.log("Execute TxRequest built:")
        console.log("  origin:", txRequest.origin.toString())
        console.log(
          "  functionSelector:",
          txRequest.firstCallArgsHash.toString().substring(0, 10) + "...",
        )

        // Profile if enabled
        if (shouldProfile()) {
          await profileTxRequest(pxe, txRequest, "entrypoint_execute_recovery")
        }

        console.log("\nProving and sending execute recovery tx...")

        // Prove and send the transaction
        const provenTx = await pxe.proveTx(txRequest)
        const tx = await provenTx.toTx()
        await node.sendTx(tx)
        const txHash = await tx.getTxHash()

        console.log("Execute recovery tx sent:", txHash.toString())

        // Wait for transaction to be mined
        const sentTx = new SentTx(node, async () => txHash)
        const txReceipt = await sentTx.wait()

        console.log("Execute tx status:", txReceipt.status)
        expect(txReceipt.status).toBe(TxStatus.SUCCESS)

        // Verify the new authenticator is now enabled on the account
        const authStatus = await obsidionAccount.getAuthenticatorStatus(
          secondEcdsaAuthenticatorContract.address,
        )
        console.log("New authenticator enabled:", authStatus)
        expect(authStatus).toBe(AuthenticatorStatus.ENABLED)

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

    it(
      "executes recovery with already-enabled authenticator (skips enable)",
      async () => {
        // This tests the conditional enable_authenticator logic:
        // - secondEcdsaAuthenticatorContract was enabled in the previous test
        // - Installing a new recovery note targeting the SAME authenticator
        // - Execute should succeed by SKIPPING the _enable_authenticator call

        console.log("\n=== Execute Recovery (Already Enabled Authenticator) Test ===")

        // Verify the authenticator is already enabled from previous test
        const initialStatus = await obsidionAccount.getAuthenticatorStatus(
          secondEcdsaAuthenticatorContract.address,
        )
        console.log("  Initial authenticator status:", initialStatus)
        expect(initialStatus).toBe(AuthenticatorStatus.ENABLED)

        // Get a new recovery index
        const mod = await recoveryModuleService.getModuleContract()
        const latestIndex = await mod.methods
          .get_latest_recovery_index(obsidionAccount.getAddress())
          .simulate({ from: obsidionAccount.getAddress() })
        const alreadyEnabledRecoveryIndex = latestIndex

        console.log("  recoveryIndex:", alreadyEnabledRecoveryIndex.toString())
        console.log(
          "  targetAuthenticator (already enabled):",
          secondEcdsaAuthenticatorContract.address.toString(),
        )

        // Compute email hash
        const emailHash = await computeEmailHash(TEST_EMAIL)

        // Install a new recovery note targeting the ALREADY ENABLED authenticator
        const installArgs: RecoveryInstallArgs = {
          recoveryIndex: alreadyEnabledRecoveryIndex,
          mpkHash: storedInstallArgs.mpkHash,
          emailHash,
          delay: new Fr(MIN_DELAY + 1n),
          expiry: new Fr(MIN_EXPIRY + 100n),
          newAuthmodAddress: secondEcdsaAuthenticatorContract.address, // Already enabled!
        }

        const installPayload = await recoveryModuleService.getInstallCall(installArgs)
        const installTx = await obsidionAccount.sendTxWithFee(installPayload, feePaymentMethod)
        expect(installTx.status).toBe(TxStatus.SUCCESS)
        console.log("  Installed recovery note targeting already-enabled authenticator")

        // Propose recovery
        const outerHash = Fr.random()
        const feeSetupCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        const proposeTxRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: alreadyEnabledRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: TEST_MPK_PREIMAGE,
            jwtInput: processedJwt,
          },
        })

        const proposeProvenTx = await pxe.proveTx(proposeTxRequest)
        const proposeTx = await proposeProvenTx.toTx()
        await node.sendTx(proposeTx)
        const proposeTxHash = await proposeTx.getTxHash()

        const proposeSentTx = new SentTx(node, async () => proposeTxHash)
        const proposeReceipt = await proposeSentTx.wait({ timeout: 120 })
        expect(proposeReceipt.status).toBe(TxStatus.SUCCESS)
        console.log("  Propose tx successful")

        // Wait a moment for delay to pass (MIN_DELAY + 1 = 2 seconds)
        await new Promise((resolve) => setTimeout(resolve, 3000))

        // Create a new keypair to install
        const newRecoveryAuthenticator = await ecdsaK256Service.createAuthenticator("5", "")
        if (!newRecoveryAuthenticator) {
          throw new Error("Failed to create recovery authenticator")
        }

        const pubkeys = await newRecoveryAuthenticator.getPubkeys()
        const pubkeyX = pubkeys.subarray(0, 32)
        const pubkeyY = pubkeys.subarray(32, 64)

        const latestEcdsaPubkeyIndex = await ecdsaK256Service.getLatestPubkeyIndex(
          obsidionAccount.getAddress(),
          secondEcdsaAuthenticatorContract.address,
        )

        console.log("  New pubkeyX:", pubkeyX.toString("hex"))
        console.log("  New pubkeyY:", pubkeyY.toString("hex"))
        console.log("  pubkeyIndex:", latestEcdsaPubkeyIndex.toString())

        // Build install call for the new key on the already-enabled authenticator
        const newAuthenticatorInstallCall = await ecdsaK256Service.getInstallCall(
          pubkeyX,
          pubkeyY,
          latestEcdsaPubkeyIndex,
          secondEcdsaAuthenticatorContract.address,
        )

        const execFeeCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        // Execute recovery - should succeed WITHOUT trying to re-enable
        console.log("  Building execute recovery tx (should skip enable_authenticator)...")
        const execTxRequest = await recoveryModuleService.buildExecuteRecoveryTxRequest({
          account: obsidionAccount,
          recoveryIndex: alreadyEnabledRecoveryIndex,
          newAuthenticatorAddress: secondEcdsaAuthenticatorContract.address,
          newAuthenticatorInstallCall,
          setupCall: execFeeCall,
        })

        // Profile if enabled
        if (shouldProfile()) {
          await profileTxRequest(pxe, execTxRequest, "entrypoint_execute_recovery_skip_enable")
        }

        console.log("  Proving and sending execute recovery tx...")
        const execProvenTx = await pxe.proveTx(execTxRequest)
        const execTx = await execProvenTx.toTx()
        await node.sendTx(execTx)
        const execTxHash = await execTx.getTxHash()

        console.log("  Execute recovery tx sent:", execTxHash.toString())

        const execSentTx = new SentTx(node, async () => execTxHash)
        const execReceipt = await execSentTx.wait({ timeout: 120 })

        console.log("  Execute tx status:", execReceipt.status)
        expect(execReceipt.status).toBe(TxStatus.SUCCESS)

        // Verify authenticator is still enabled (wasn't disabled/re-enabled)
        const finalStatus = await obsidionAccount.getAuthenticatorStatus(
          secondEcdsaAuthenticatorContract.address,
        )
        console.log("  Final authenticator status:", finalStatus)
        expect(finalStatus).toBe(AuthenticatorStatus.ENABLED)

        console.log("=== Execute Recovery (Already Enabled Authenticator) Test PASSED ===")
      },
      TIMEOUT,
    )

    it(
      "rejects execution before delay expires",
      async () => {
        // 1. Install a new recovery note
        // 2. Propose recovery
        // 3. Immediately try to execute (before delay passes)
        // 4. Expect "recovery proposal not executable"
        console.log("=== Early Execution Rejection Test ===")

        const mod = await recoveryModuleService.getModuleContract()
        const latestIndex = await mod.methods
          .get_latest_recovery_index(obsidionAccount.getAddress())
          .simulate({ from: obsidionAccount.getAddress() })
        const earlyExecRecoveryIndex = latestIndex

        console.log("  earlyExecRecoveryIndex:", earlyExecRecoveryIndex.toString())

        // Compute email hash from email bytes (matching contract's emailHashFromBytes)
        const emailHash = await computeEmailHash(TEST_EMAIL)

        // Install with longer delay to ensure we can test timing
        const installArgs: RecoveryInstallArgs = {
          recoveryIndex: earlyExecRecoveryIndex,
          mpkHash: storedInstallArgs.mpkHash,
          emailHash,
          delay: new Fr(MIN_DELAY + 300n), // 300 seconds delay - should be enough
          expiry: new Fr(MIN_EXPIRY + 1000n),
          newAuthmodAddress: secondEcdsaAuthenticatorContract.address,
        }

        const installPayload = await recoveryModuleService.getInstallCall(installArgs)
        const installTx = await obsidionAccount.sendTxWithFee(installPayload, feePaymentMethod)
        expect(installTx.status).toBe(TxStatus.SUCCESS)
        console.log("  Installed recovery note with delay")

        // Propose recovery
        const outerHash = Fr.random()
        const feeSetupCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        const proposeTxRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: earlyExecRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: TEST_MPK_PREIMAGE,
            jwtInput: processedJwt,
          },
        })

        const proposeProvenTx = await pxe.proveTx(proposeTxRequest)
        const proposeTx = await proposeProvenTx.toTx()
        await node.sendTx(proposeTx)
        const proposeTxHash = await proposeTx.getTxHash()

        const proposeSentTx = new SentTx(node, async () => proposeTxHash)
        const proposeReceipt = await proposeSentTx.wait({ timeout: 120 })
        expect(proposeReceipt.status).toBe(TxStatus.SUCCESS)
        console.log("  Propose tx successful")

        // IMMEDIATELY try to execute (should fail - delay not expired)
        console.log("  Attempting execute BEFORE delay expires...")

        const latestEcdsaPubkeyIndex = await ecdsaK256Service.getLatestPubkeyIndex(
          obsidionAccount.getAddress(),
          secondEcdsaAuthenticatorContract.address,
        )

        const newRecoveryAuth = await ecdsaK256Service.createAuthenticator("3", "")
        const pubkeys = await newRecoveryAuth!.getPubkeys()
        const newAuthInstallCall = await ecdsaK256Service.getInstallCall(
          pubkeys.subarray(0, 32),
          pubkeys.subarray(32, 64),
          latestEcdsaPubkeyIndex,
          secondEcdsaAuthenticatorContract.address,
        )

        const execFeeCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        const execTxRequest = await recoveryModuleService.buildExecuteRecoveryTxRequest({
          account: obsidionAccount,
          recoveryIndex: earlyExecRecoveryIndex,
          newAuthenticatorAddress: secondEcdsaAuthenticatorContract.address,
          newAuthenticatorInstallCall: newAuthInstallCall,
          setupCall: execFeeCall,
        })

        // Try to prove and execute - should fail in public execution
        const execProvenTx = await pxe.proveTx(execTxRequest)
        const execTx = await execProvenTx.toTx()
        await node.sendTx(execTx)
        const execTxHash = await execTx.getTxHash()

        const execSentTx = new SentTx(node, async () => execTxHash)

        let txSucceeded = false
        try {
          const execReceipt = await execSentTx.wait({ timeout: 60 })
          console.log("  Exec receipt:", execReceipt)
          txSucceeded = execReceipt.status === TxStatus.SUCCESS
        } catch (error) {
          // Transaction reverted as expected
          console.log("  Transaction correctly reverted (delay not expired)")
        }

        // Assert AFTER the try-catch to ensure assertion errors aren't swallowed
        expect(txSucceeded).toBe(false)
        console.log("  Tx correctly failed before delay expired")

        console.log("=== Early Execution Rejection Test PASSED ===")
      },
      TIMEOUT * 2, // Longer timeout for this test
    )

    it.skip(
      "rejects execution after expiry",
      async () => {
        // Now that the contract uses the note's expiry (not config.maximum_expiry),
        // we can test expiry by installing a note with a short expiry window.
        console.log("=== Expiry Rejection Test ===")

        const ecdsaAuthMod = await deployEcdsaAuthenticatorContract(ecdsaK256Service, deployOption)
        if (!ecdsaAuthMod) {
          throw new Error("Failed to deploy ECDSA authenticator module")
        }

        const mod = await recoveryModuleService.getModuleContract()
        const latestIndex = await mod.methods
          .get_latest_recovery_index(obsidionAccount.getAddress())
          .simulate({ from: obsidionAccount.getAddress() })
        const expiryTestRecoveryIndex = latestIndex

        console.log("  expiryTestRecoveryIndex:", expiryTestRecoveryIndex.toString())

        // Compute email hash from email bytes (matching contract's emailHashFromBytes)
        const emailHash = await computeEmailHash(TEST_EMAIL)

        // Install with SHORT expiry (6 seconds) - we'll wait for it to expire
        const SHORT_EXPIRY = MIN_EXPIRY + 5n // 6 seconds total
        const installArgs: RecoveryInstallArgs = {
          recoveryIndex: expiryTestRecoveryIndex,
          mpkHash: storedInstallArgs.mpkHash,
          emailHash,
          delay: new Fr(MIN_DELAY), // 1 second delay (minimum)
          expiry: new Fr(SHORT_EXPIRY), // 6 second expiry window
          newAuthmodAddress: ecdsaAuthMod.address,
        }

        const installPayload = await recoveryModuleService.getInstallCall(installArgs)
        const installTx = await obsidionAccount.sendTxWithFee(installPayload, feePaymentMethod)
        expect(installTx.status).toBe(TxStatus.SUCCESS)
        console.log("  Installed recovery note with 6s expiry")

        // Propose recovery
        const outerHash = Fr.random()
        const feeSetupCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        const proposeTxRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: expiryTestRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: TEST_MPK_PREIMAGE,
            jwtInput: processedJwt,
          },
        })

        const proposeProvenTx = await pxe.proveTx(proposeTxRequest)
        const proposeTx = await proposeProvenTx.toTx()
        await node.sendTx(proposeTx)
        const proposeTxHash = await proposeTx.getTxHash()

        const proposeSentTx = new SentTx(node, async () => proposeTxHash)
        const proposeReceipt = await proposeSentTx.wait({ timeout: 120 })
        expect(proposeReceipt.status).toBe(TxStatus.SUCCESS)
        console.log("  Propose tx successful")

        // Wait for expiry to pass (valid_until = propose_timestamp + expiry)
        // We wait 8 seconds to ensure we're past the 6s expiry window
        console.log("  Waiting 8 seconds for expiry to pass...")
        await new Promise((resolve) => setTimeout(resolve, 8000))
        console.log("  Wait complete, attempting execute AFTER expiry...")

        const latestEcdsaPubkeyIndex = await ecdsaK256Service.getLatestPubkeyIndex(
          obsidionAccount.getAddress(),
          ecdsaAuthMod.address,
        )

        const newRecoveryAuth = await ecdsaK256Service.createAuthenticator("4", "")
        const pubkeys = await newRecoveryAuth!.getPubkeys()
        const newAuthInstallCall = await ecdsaK256Service.getInstallCall(
          pubkeys.subarray(0, 32),
          pubkeys.subarray(32, 64),
          latestEcdsaPubkeyIndex,
          ecdsaAuthMod.address,
        )

        const execFeeCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        const execTxRequest = await recoveryModuleService.buildExecuteRecoveryTxRequest({
          account: obsidionAccount,
          recoveryIndex: expiryTestRecoveryIndex,
          newAuthenticatorAddress: ecdsaAuthMod.address,
          newAuthenticatorInstallCall: newAuthInstallCall,
          setupCall: execFeeCall,
        })

        // Try to prove and execute - should fail in public execution with "recovery proposal not executable"
        const execProvenTx = await pxe.proveTx(execTxRequest)
        const execTx = await execProvenTx.toTx()
        await node.sendTx(execTx)
        const execTxHash = await execTx.getTxHash()
        const execSentTx = new SentTx(node, async () => execTxHash)

        let txSucceeded = false
        try {
          const execReceipt = await execSentTx.wait({ timeout: 60 })
          console.log("  Exec receipt:", execReceipt)
          txSucceeded = execReceipt.status === TxStatus.SUCCESS
        } catch (error) {
          // Transaction reverted as expected
          console.log("  Transaction correctly reverted (expiry passed)")
        }

        // Assert AFTER the try-catch to ensure assertion errors aren't swallowed
        expect(txSucceeded).toBe(false)
        console.log("  Tx correctly failed after expiry")

        console.log("=== Expiry Rejection Test PASSED ===")
      },
      TIMEOUT * 2, // Longer timeout for this test (includes 8s wait)
    )
  })

  describe.skip("Recovery Cancellation", () => {
    // Store recovery index for cancellation tests
    let cancelTestRecoveryIndex: bigint

    it(
      "installs new recovery note for cancellation test",
      async () => {
        // Get a new recovery index
        const mod = await recoveryModuleService.getModuleContract()
        const latestIndex = await mod.methods
          .get_latest_recovery_index(obsidionAccount.getAddress())
          .simulate({ from: obsidionAccount.getAddress() })
        cancelTestRecoveryIndex = latestIndex

        console.log("=== Install Note for Cancellation Test ===")
        console.log("  cancelTestRecoveryIndex:", cancelTestRecoveryIndex.toString())

        // Compute email hash from email bytes (matching contract's emailHashFromBytes)
        const emailHash = await computeEmailHash(TEST_EMAIL)

        // Create new install args
        const installArgs: RecoveryInstallArgs = {
          recoveryIndex: cancelTestRecoveryIndex,
          mpkHash: storedInstallArgs.mpkHash,
          emailHash,
          delay: new Fr(MIN_DELAY + 1n),
          expiry: new Fr(MIN_EXPIRY + 100n),
          newAuthmodAddress: secondEcdsaAuthenticatorContract.address,
        }

        // Build install payload (recovery module should already be enabled)
        const installPayload = await recoveryModuleService.getInstallCall(installArgs)

        console.log(
          "Install payload created:",
          installPayload?.calls.map((c: { name: string }) => c.name),
        )

        if (!installPayload) {
          throw new Error("Install payload is undefined")
        }

        const tx = await obsidionAccount.sendTxWithFee(installPayload, feePaymentMethod)
        expect(tx.status).toBe(TxStatus.SUCCESS)
        console.log("Install for cancellation test hash:", tx.txHash.toString())

        // Verify installation
        const recoveryNote = await mod.methods
          .get_recovery_note(obsidionAccount.getAddress(), cancelTestRecoveryIndex)
          .simulate({ from: obsidionAccount.getAddress() })
        expect(recoveryNote.mpk_hash).toBe(installArgs.mpkHash.toBigInt())
        console.log("=== Install for Cancellation Test PASSED ===")
      },
      TIMEOUT,
    )

    it(
      "allows account owner to cancel pending recovery",
      async () => {
        console.log("=== Cancel Recovery Test ===")
        console.log("  cancelTestRecoveryIndex:", cancelTestRecoveryIndex.toString())

        const mod = await recoveryModuleService.getModuleContract()

        // Build cancel_recovery call
        const cancelPayload = await mod.methods.cancel_recovery(cancelTestRecoveryIndex).request()

        console.log(
          "Cancel payload created:",
          cancelPayload.calls.map((c) => c.name),
        )

        // Send via account
        const tx = await obsidionAccount.sendTxWithFee(cancelPayload, feePaymentMethod)
        console.log("Cancel recovery tx status:", tx.status)
        expect(tx.status).toBe(TxStatus.SUCCESS)

        // Verify the recovery is now nullified
        // Compute recovery ID: poseidon2_hash([module_address, account_address, recovery_index])
        const recoveryId = await poseidon2HashWithSeparator(
          [
            recoveryModuleContract.address.toField(),
            obsidionAccount.getAddress().toField(),
            cancelTestRecoveryIndex,
          ],
          0, // RECOVERY_ID_DOMAIN_SEPARATOR (number, not bigint)
        )
        const isNullified = await mod.methods
          .is_nullified(recoveryId)
          .simulate({ from: obsidionAccount.getAddress() })
        console.log("Recovery nullified:", isNullified)
        expect(isNullified).toBe(true)

        console.log("=== Cancel Recovery Test PASSED ===")
      },
      TIMEOUT,
    )

    it(
      "rejects proposal on nullified recovery note",
      async () => {
        // Try to propose recovery on the cancelled note
        // Should fail with "recovery note is nullified"
        console.log("=== Propose on Nullified Note Test ===")
        console.log("  cancelTestRecoveryIndex:", cancelTestRecoveryIndex.toString())

        const outerHash = Fr.random()
        const feeSetupCall = (await feePaymentMethod.getExecutionPayload()).calls[0]

        // Build propose tx for the cancelled recovery note
        const txRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: cancelTestRecoveryIndex, // This was cancelled!
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: TEST_MPK_PREIMAGE,
            jwtInput: processedJwt,
          },
        })

        // Try to prove and send - should fail in public execution with "recovery note is nullified"
        const provenTx = await pxe.proveTx(txRequest)
        const tx = await provenTx.toTx()
        await node.sendTx(tx)
        const txHash = await tx.getTxHash()

        const sentTx = new SentTx(node, async () => txHash)

        let txSucceeded = false
        try {
          const receipt = await sentTx.wait({ timeout: 60 })
          console.log("  Receipt:", receipt)
          txSucceeded = receipt.status === TxStatus.SUCCESS
        } catch (error) {
          // Transaction reverted as expected
          console.log("  Transaction correctly reverted for nullified note")
        }

        // Assert AFTER the try-catch to ensure assertion errors aren't swallowed
        expect(txSucceeded).toBe(false)
        console.log("  Tx correctly failed on nullified note")

        console.log("=== Propose on Nullified Note Test PASSED ===")
      },
      TIMEOUT,
    )
  })
})
