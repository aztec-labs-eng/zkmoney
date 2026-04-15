import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SentTx } from "@aztec/aztec.js/contracts"
import { AztecNode } from "@aztec/aztec.js/node"
import { PXE } from "@aztec/pxe/server"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
  ObsidionWalletTest,
  RecoveryInstallArgs,
} from "../../src/obsidion/index.js"
import { ContractService, DEFAULT_CONTRACTS, RecoveryNote, sendEmptyTx } from "../../src/index.js"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/modules/auth/EcdsaK256AuthenticatorService.js"
import { MpkJwtRecoveryModuleService } from "../../src/services/modules/MpkJwtRecoveryModuleService.js"
import { EmailRegistryService } from "../../src/services/EmailRegistryService.js"
import {
  EcdsaK256ModuleContract,
  MpkJwtRecoveryModuleContract,
  EmailRegistryContract,
  ObsidionAccountContract,
} from "../../src/artifacts/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import { TIMEOUT, restoreFetch, setupTest, shouldProfile } from "../utils/index.js"
import {
  createJwtPayload,
  setupJwtMocking,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  APPLE_AUD,
} from "../utils/email.js"
import { deployEcdsaAuthenticatorContract, createAuthenticator } from "../account/utils.js"
import {
  stringToFixedByteArray,
  bytesToFields,
  EMAIL_LEN,
  JwtInput,
  prepareJwtFromProvider,
  PublicKeyRegistry,
  computeNonce,
} from "../../src/email/index.js"
import { TxStatus, TxExecutionRequest } from "@aztec/stdlib/tx"
import { AuthWitness } from "@aztec/stdlib/auth-witness"

// pnpm test test/recovery/recovery.test.ts

let pxe: PXE
let node: AztecNode
let contractService: ContractService
let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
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
let mpkPreimage: Fr

// JWT and Email test data
let jwt: string
let processedJwt: JwtInput
let publicKeyRegistry: PublicKeyRegistry
let obsidionJwt1Preimage: bigint

// Recovery test data
const TEST_EMAIL = "test@example.com"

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

describe("E2E Recovery Module Tests", () => {
  beforeAll(async () => {
    // =========================================================================
    // Aztec Setup
    // =========================================================================

    const {
      node: _node,
      pxe: _pxe,
      wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest(false)

    node = _node
    pxe = _pxe
    obsidionWallet = wallet
    deployer = _accounts[0]
    contractService = _contractService
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

    // Setup ECDSA K256 authenticator service
    ecdsaK256Service = createEcdsaK256AuthenticatorService(obsidionWallet, deployer)
    obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

    // Deploy ECDSA authenticator module
    console.log("deploying ECDSA authenticator contract...")
    ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(ecdsaK256Service)
    console.log("ECDSA authenticator:", ecdsaAuthenticatorContract.address.toString())

    // =========================================================================
    // Obsidion Account Setup (done here so we know the address before JWT creation)
    // =========================================================================

    ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)
    secretKey = Fr.random()
    obsidionAccount = await obsidionWallet.createObsidionAccount(
      secretKey,
      ecdsaAuthWitnessProvider,
    )
    console.log("Obsidion account pre-created:", obsidionAccount.getAddress().toString())

    // =========================================================================
    // JWT Setup - Mock Google OAuth flow, nonce bound to obsidionAccount address
    // =========================================================================

    obsidionJwt1Preimage = Fr.random().toBigInt()
    const obsidionNonce1 = computeNonce(
      obsidionJwt1Preimage,
      obsidionAccount.getAddress().toBigInt(),
    )

    const jwtPayload = createJwtPayload(TEST_EMAIL, obsidionNonce1, {
      name: "Test User",
      family_name: "User",
      given_name: "Test",
    })

    // Load keypairs, generate JWKS, and set up fetch interceptor
    const jwtMocking = setupJwtMocking(jwtPayload)
    jwt = jwtMocking.jwt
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
        [GOOGLE_CLIENT_ID, APPLE_AUD],
        networkID.toString(),
      )

      // This deploys AND initializes with JWK keys + audience
      emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()

      console.log("EmailRegistry deployed:", emailRegistryContract.address.toString())
      expect(emailRegistryContract.address).toBeDefined()

      // Setup JWT processing using the mock public keys
      publicKeyRegistry = new PublicKeyRegistry()

      const processed = await prepareJwtFromProvider(
        jwt,
        obsidionJwt1Preimage,
        publicKeyRegistry,
        "google",
      )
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

      // Compute mpkPreimage now that recoveryModuleService is available
      mpkPreimage = await recoveryModuleService.computeMpkPreimage(secretKey)
    })
  })

  describe("Obsidion Account Setup", () => {
    it("creates Obsidion account with ECDSA authenticator (lazy mode)", async () => {
      // Account, secretKey and mpkPreimage are set up in beforeAll / Recovery Module Deployment
      // to ensure the JWT nonce is bound to the correct account address
      console.log("Obsidion account address:", obsidionAccount.getAddress().toString())
      console.log("Account is in lazy mode - can transact without switchAuthenticator")
      expect(obsidionAccount.getAddress()).toBeDefined()
      expect(mpkPreimage).toBeDefined()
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
          fee: { paymentMethod: sponsoredFeePaymentMethod },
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
    it("sets up recovery (enable module + install recovery note)", async () => {
      // Use the email hash computed directly from email bytes (matching contract's emailHashFromBytes)
      const emailHash = await computeEmailHash(TEST_EMAIL)

      const mpkHash = await recoveryModuleService.computeMpkHash(mpkPreimage)
      const recoveryIndex = await recoveryModuleService.getLatestRecoveryIndex(
        obsidionAccount.getAddress(),
      )

      // Store for propose test
      storedRecoveryIndex = recoveryIndex

      // Deploy a second authenticator for recovery target
      secondEcdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(ecdsaK256Service)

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

      // Setup recovery: enable module + install recovery note
      const { txPromise, txHash } = await recoveryModuleService.setup(
        obsidionAccount,
        installArgs,
        {
          sendOptions: {
            from: obsidionAccount.getAddress(),
            fee: { paymentMethod: sponsoredFeePaymentMethod },
          },
        },
      )

      const txHashStr = await txHash
      console.log("Setup transaction hash:", txHashStr)

      const result = await txPromise
      expect(result.txHash).toBeDefined()

      const contractInstance = await obsidionWallet.node.getContract(recoveryModuleContract.address)
      expect(contractInstance).toBeDefined()

      // verify module enabling and installation.
      const authStatus = await obsidionAccount.getModuleStatus(recoveryModuleContract.address)
      expect(authStatus).toBe(true)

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
      console.log("  mpkPreimage:", mpkPreimage.toString())

      // Get the fee/sponsor call from the fee payment method
      // This needs to be at function_calls[0] when sponsoredFeePaymentMethodOptions=0 (EXTERNAL)
      const feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]
      console.log("  feeSetupCall:", feeSetupCall?.name, "to:", feeSetupCall?.to.toString())

      console.log("\nProving and sending propose recovery tx...")

      // Use the service method which handles profiling, proving, sending, and waiting
      const { txPromise, txHash } = await recoveryModuleService.proposeRecovery(
        {
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: storedRecoveryIndex,
          setupCall: feeSetupCall, // Fee call goes at function_calls[0]
          methodInputs: {
            mpkWithSaltPreimage: mpkPreimage,
            jwtInput: processedJwt,
          },
        },
        { profile: shouldProfile() },
      )

      const txHashStr = await txHash
      console.log("Propose recovery tx sent:", txHashStr)

      await txPromise
      console.log("=== Propose Recovery Test PASSED ===")
    })

    it(
      "rejects proposal with invalid email hash",
      async () => {
        // Install a recovery note with a WRONG email hash, then try to propose with valid JWT
        console.log("=== Invalid Email Hash Test ===")

        // Get a new recovery index for this test
        const latestIndex = await recoveryModuleService.getLatestRecoveryIndex(
          obsidionAccount.getAddress(),
        )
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

        // Install the recovery note using service method
        const { txPromise: installTxPromise } = await recoveryModuleService.install(
          obsidionAccount,
          installArgs,
          {
            sendOptions: {
              from: obsidionAccount.getAddress(),
              fee: { paymentMethod: sponsoredFeePaymentMethod },
            },
          },
        )
        await installTxPromise
        console.log("  Installed recovery note with wrong email hash")

        // Now try to propose with valid JWT (email won't match)
        const outerHash = Fr.random()
        const feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

        const txRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: wrongEmailRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: mpkPreimage, // Correct MPK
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
        const feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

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
        const feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

        // Build propose tx normally
        const txRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: storedRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: mpkPreimage,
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
        const [pubkeyX, pubkeyY] = await newRecoveryAuthenticator.getPubkeys()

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
        const feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

        console.log("\nProving and sending execute recovery tx...")

        // Use the service method which handles profiling, proving, sending, and waiting
        const { txPromise, txHash } = await recoveryModuleService.executeRecovery(
          {
            account: obsidionAccount,
            recoveryIndex: storedRecoveryIndex,
            newAuthenticatorAddress: secondEcdsaAuthenticatorContract.address,
            newAuthenticatorInstallCall,
            setupCall: feeSetupCall, // Fee call goes at function_calls[0]
          },
          { profile: shouldProfile() },
        )

        const txHashStr = await txHash
        console.log("Execute recovery tx sent:", txHashStr)

        await txPromise
        console.log("=== Execute Recovery Test PASSED ===")

        // Verify the new authenticator is now enabled on the account
        const authStatus = await obsidionAccount.getModuleStatus(
          secondEcdsaAuthenticatorContract.address,
        )
        console.log("New authenticator enabled:", authStatus)
        expect(authStatus).toBe(true)

        // Verify the recovery note data is still accessible
        // (it should exist but the install args contain the new auth info)
        const recoveryNote = await recoveryModuleService.getRecoveryNote(
          obsidionAccount.getAddress(),
          storedRecoveryIndex,
        )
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
        const initialStatus = await obsidionAccount.getModuleStatus(
          secondEcdsaAuthenticatorContract.address,
        )
        console.log("  Initial authenticator status:", initialStatus)
        expect(initialStatus).toBe(true)

        // Get a new recovery index
        const latestIndex = await recoveryModuleService.getLatestRecoveryIndex(
          obsidionAccount.getAddress(),
        )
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

        const { txPromise: installTxPromise } = await recoveryModuleService.install(
          obsidionAccount,
          installArgs,
          {
            sendOptions: {
              from: obsidionAccount.getAddress(),
              fee: { paymentMethod: sponsoredFeePaymentMethod },
            },
          },
        )
        await installTxPromise
        console.log("  Installed recovery note targeting already-enabled authenticator")

        // Propose recovery using service method
        const outerHash = Fr.random()
        const feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

        const { txPromise: proposeTxPromise } = await recoveryModuleService.proposeRecovery({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: alreadyEnabledRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: mpkPreimage,
            jwtInput: processedJwt,
          },
        })
        await proposeTxPromise
        console.log("  Propose tx successful")

        // Wait a moment for delay to pass (MIN_DELAY + 1 = 2 seconds)
        await new Promise((resolve) => setTimeout(resolve, 3000))

        // Create a new keypair to install
        const newRecoveryAuthenticator = await ecdsaK256Service.createAuthenticator("5", "")
        if (!newRecoveryAuthenticator) {
          throw new Error("Failed to create recovery authenticator")
        }

        const [pubkeyX, pubkeyY] = await newRecoveryAuthenticator.getPubkeys()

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

        const execFeeCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

        // Execute recovery using service method - should succeed WITHOUT trying to re-enable
        console.log("  Executing recovery (should skip enable_authenticator)...")
        const { txPromise: execTxPromise } = await recoveryModuleService.executeRecovery(
          {
            account: obsidionAccount,
            recoveryIndex: alreadyEnabledRecoveryIndex,
            newAuthenticatorAddress: secondEcdsaAuthenticatorContract.address,
            newAuthenticatorInstallCall,
            setupCall: execFeeCall,
          },
          {
            profile: shouldProfile(),
            profileLabel: "entrypoint_execute_recovery_skip_enable",
          },
        )

        await execTxPromise
        console.log("  Execute tx successful")

        // Verify authenticator is still enabled (wasn't disabled/re-enabled)
        const finalStatus = await obsidionAccount.getModuleStatus(
          secondEcdsaAuthenticatorContract.address,
        )
        console.log("  Final authenticator status:", finalStatus)
        expect(finalStatus).toBe(true)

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

        const latestIndex = await recoveryModuleService.getLatestRecoveryIndex(
          obsidionAccount.getAddress(),
        )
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

        const { txPromise: installTxPromise } = await recoveryModuleService.install(
          obsidionAccount,
          installArgs,
          {
            sendOptions: {
              from: obsidionAccount.getAddress(),
              fee: { paymentMethod: sponsoredFeePaymentMethod },
            },
          },
        )
        await installTxPromise
        console.log("  Installed recovery note with delay")

        // Propose recovery using service method
        const outerHash = Fr.random()
        const feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

        const { txPromise: proposeTxPromise } = await recoveryModuleService.proposeRecovery({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: earlyExecRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: mpkPreimage,
            jwtInput: processedJwt,
          },
        })
        await proposeTxPromise
        console.log("  Propose tx successful")

        // IMMEDIATELY try to execute (should fail - delay not expired)
        console.log("  Attempting execute BEFORE delay expires...")

        const latestEcdsaPubkeyIndex = await ecdsaK256Service.getLatestPubkeyIndex(
          obsidionAccount.getAddress(),
          secondEcdsaAuthenticatorContract.address,
        )

        const newRecoveryAuth = await ecdsaK256Service.createAuthenticator("3", "")
        const [pubkeyX, pubkeyY] = await newRecoveryAuth!.getPubkeys()
        const newAuthInstallCall = await ecdsaK256Service.getInstallCall(
          pubkeyX,
          pubkeyY,
          latestEcdsaPubkeyIndex,
          secondEcdsaAuthenticatorContract.address,
        )

        const execFeeCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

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

    it(
      "rejects execution after expiry",
      async () => {
        // Now that the contract uses the note's expiry (not config.maximum_expiry),
        // we can test expiry by installing a note with a short expiry window.
        console.log("=== Expiry Rejection Test ===")

        const ecdsaAuthMod = await deployEcdsaAuthenticatorContract(ecdsaK256Service)
        if (!ecdsaAuthMod) {
          throw new Error("Failed to deploy ECDSA authenticator module")
        }

        const latestIndex = await recoveryModuleService.getLatestRecoveryIndex(
          obsidionAccount.getAddress(),
        )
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

        const { txPromise: installTxPromise } = await recoveryModuleService.install(
          obsidionAccount,
          installArgs,
          {
            sendOptions: {
              from: obsidionAccount.getAddress(),
              fee: { paymentMethod: sponsoredFeePaymentMethod },
            },
          },
        )
        await installTxPromise
        console.log("  Installed recovery note with 6s expiry")

        // Propose recovery using service method
        const outerHash = Fr.random()
        const feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

        const { txPromise: proposeTxPromise } = await recoveryModuleService.proposeRecovery({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: expiryTestRecoveryIndex,
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: mpkPreimage,
            jwtInput: processedJwt,
          },
        })
        await proposeTxPromise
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
        const [pubkeyX, pubkeyY] = await newRecoveryAuth!.getPubkeys()
        const newAuthInstallCall = await ecdsaK256Service.getInstallCall(
          pubkeyX,
          pubkeyY,
          latestEcdsaPubkeyIndex,
          ecdsaAuthMod.address,
        )

        const execFeeCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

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

  describe("Recovery Uninstall", () => {
    // Store recovery index for uninstall tests
    let uninstallTestRecoveryIndex: bigint

    it(
      "installs new recovery note for uninstall test",
      async () => {
        // Get a new recovery index
        const latestIndex = await recoveryModuleService.getLatestRecoveryIndex(
          obsidionAccount.getAddress(),
        )
        uninstallTestRecoveryIndex = latestIndex

        console.log("=== Install Note for Uninstall Test ===")
        console.log("  uninstallTestRecoveryIndex:", uninstallTestRecoveryIndex.toString())

        // Compute email hash from email bytes (matching contract's emailHashFromBytes)
        const emailHash = await computeEmailHash(TEST_EMAIL)

        // Create new install args
        const installArgs: RecoveryInstallArgs = {
          recoveryIndex: uninstallTestRecoveryIndex,
          mpkHash: storedInstallArgs.mpkHash,
          emailHash,
          delay: new Fr(MIN_DELAY + 1n),
          expiry: new Fr(MIN_EXPIRY + 100n),
          newAuthmodAddress: secondEcdsaAuthenticatorContract.address,
        }

        // Install recovery note using service method
        const { txPromise, txHash } = await recoveryModuleService.install(
          obsidionAccount,
          installArgs,
          {
            sendOptions: {
              from: obsidionAccount.getAddress(),
              fee: { paymentMethod: sponsoredFeePaymentMethod },
            },
          },
        )

        const txHashStr = await txHash
        console.log("Install for uninstall test hash:", txHashStr)

        await txPromise

        // Verify installation
        const recoveryNote = await recoveryModuleService.getRecoveryNote(
          obsidionAccount.getAddress(),
          uninstallTestRecoveryIndex,
        )
        expect(recoveryNote.mpk_hash).toBe(installArgs.mpkHash.toBigInt())
        console.log("=== Install for Uninstall Test PASSED ===")
      },
      TIMEOUT,
    )

    it(
      "allows account owner to uninstall recovery note",
      async () => {
        console.log("=== Uninstall Recovery Test ===")
        console.log("  uninstallTestRecoveryIndex:", uninstallTestRecoveryIndex.toString())

        const isNullifiedBefore = await recoveryModuleService.isRecoveryNoteNullified(
          obsidionAccount.getAddress(),
          uninstallTestRecoveryIndex,
        )
        console.log("isNullifiedBefore: ", isNullifiedBefore)
        expect(isNullifiedBefore).toBe(false)

        // Uninstall via service method
        const { txPromise } = await recoveryModuleService.uninstall(
          obsidionAccount,
          new Fr(uninstallTestRecoveryIndex),
          {
            sendOptions: {
              from: obsidionAccount.getAddress(),
              fee: { paymentMethod: sponsoredFeePaymentMethod },
            },
            profile: shouldProfile(),
          },
        )
        await txPromise
        console.log("Uninstall recovery tx completed")

        await sendEmptyTx(obsidionWallet, deployer)

        const isNullifiedAfter = await recoveryModuleService.isRecoveryNoteNullified(
          obsidionAccount.getAddress(),
          uninstallTestRecoveryIndex,
        )
        console.log("isNullifiedAfter: ", isNullifiedAfter)
        expect(isNullifiedAfter).toBe(true)

        console.log("=== Uninstall Recovery Test PASSED ===")
      },
      TIMEOUT,
    )

    it(
      "rejects proposal on uninstalled recovery note",
      async () => {
        // Try to propose recovery on the uninstalled note
        // Should fail with "recovery note is nullified"
        console.log("=== Propose on Uninstalled Note Test ===")
        console.log("  uninstallTestRecoveryIndex:", uninstallTestRecoveryIndex.toString())

        const outerHash = Fr.random()
        const feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

        // Build propose tx for the uninstalled recovery note
        const txRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: uninstallTestRecoveryIndex, // This was uninstalled!
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: mpkPreimage,
            jwtInput: processedJwt,
          },
        })

        // Try to prove and send - should fail in public execution with "recovery note is nullified"
        const provenTx = await pxe.proveTx(txRequest)
        const tx = await provenTx.toTx()
        await node.sendTx(tx)
        const txHash = tx.getTxHash()

        const sentTx = new SentTx(node, async () => txHash)

        let txSucceeded = false
        try {
          const receipt = await sentTx.wait({ timeout: 60 })
          console.log("  Receipt:", receipt)
          txSucceeded = receipt.status === TxStatus.SUCCESS
        } catch (error) {
          // Transaction reverted as expected
          console.log("  Transaction correctly reverted for uninstalled note")
        }

        // Assert AFTER the try-catch to ensure assertion errors aren't swallowed
        expect(txSucceeded).toBe(false)
        console.log("  Tx correctly failed on uninstalled note")

        console.log("=== Propose on Uninstalled Note Test PASSED ===")
      },
      TIMEOUT,
    )
  })

  describe("Recovery Cancellation", () => {
    // Store recovery index for cancellation tests
    let cancelTestRecoveryIndex: bigint

    it(
      "installs new recovery note for cancellation test",
      async () => {
        // Get a new recovery index
        const latestIndex = await recoveryModuleService.getLatestRecoveryIndex(
          obsidionAccount.getAddress(),
        )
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

        // Install recovery note using service method
        const { txPromise, txHash } = await recoveryModuleService.install(
          obsidionAccount,
          installArgs,
          {
            sendOptions: {
              from: obsidionAccount.getAddress(),
              fee: { paymentMethod: sponsoredFeePaymentMethod },
            },
          },
        )

        const txHashStr = await txHash
        console.log("Install for cancellation test hash:", txHashStr)

        await txPromise

        // Verify installation
        const recoveryNote = await recoveryModuleService.getRecoveryNote(
          obsidionAccount.getAddress(),
          cancelTestRecoveryIndex,
        )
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

        const isNullifiedBefore = await recoveryModuleService.isRecoveryNoteNullified(
          obsidionAccount.getAddress(),
          cancelTestRecoveryIndex,
        )
        console.log("isNullifiedBefore: ", isNullifiedBefore)
        expect(isNullifiedBefore).toBe(false)

        // Cancel via service method
        const { txPromise } = await recoveryModuleService.cancel(
          obsidionAccount,
          cancelTestRecoveryIndex,
          {
            sendOptions: {
              from: obsidionAccount.getAddress(),
              fee: { paymentMethod: sponsoredFeePaymentMethod },
            },
          },
        )
        await txPromise
        console.log("Cancel recovery tx completed")

        await sendEmptyTx(obsidionWallet, deployer)

        const isNullifiedAfter = await recoveryModuleService.isRecoveryNoteNullified(
          obsidionAccount.getAddress(),
          cancelTestRecoveryIndex,
        )
        console.log("isNullifiedAfter: ", isNullifiedAfter)
        expect(isNullifiedAfter).toBe(true)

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
        const feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]

        // Build propose tx for the cancelled recovery note
        const txRequest = await recoveryModuleService.buildProposeRecoveryTxRequest({
          account: obsidionAccount.getAddress(),
          outerHash,
          recoveryIndex: cancelTestRecoveryIndex, // This was cancelled!
          setupCall: feeSetupCall,
          methodInputs: {
            mpkWithSaltPreimage: mpkPreimage,
            jwtInput: processedJwt,
          },
        })

        // Try to prove and send - should fail in public execution with "recovery note is nullified"
        const provenTx = await pxe.proveTx(txRequest)
        const tx = await provenTx.toTx()
        await node.sendTx(tx)
        const txHash = tx.getTxHash()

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
