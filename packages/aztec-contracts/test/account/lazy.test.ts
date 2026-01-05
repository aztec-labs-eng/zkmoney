import { beforeAll, it, describe, expect } from "vitest"
import { TxStatus } from "@aztec/aztec.js/tx"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  EcdsaKAuthenticator,
  LazyModeStatus,
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
  ObsidionWalletTest,
} from "../../src/obsidion"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/EcdsaK256AuthenticatorService.js"
import { EcdsaK256ModuleContract, TokenContract } from "../../src/artifacts/index.js"
import { TIMEOUT, deployToken, profile, shouldProfile } from "../../test/utils/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import { Fr } from "@aztec/aztec.js/fields"
import {
  createAuthenticator,
  deployDepositContract,
  deployEcdsaAuthenticatorContract,
  getObsidionAccountContract,
} from "./utils"
import { ContractService } from "../../src/services/contractService"
import { setupTest } from "../utils/helper.js"

// pnpm test test/account/lazy.test.ts

let feePaymentMethod: SponsoredFeePaymentMethod
let deployOption: DeployOptions
let deployer: BaseAccount
let tokenContract: TokenContract
let contractService: ContractService

// Single ECDSA K256 Service (handles multiple authenticators)
let ecdsaK256Service: EcdsaK256AuthenticatorService

let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface

let obsidionWallet: ObsidionWalletTest
let obsidionAccount: ObsidionAccount

let secretKey: Fr
let ecdsaSigningKey: Buffer

beforeAll(async () => {
  const {
    node: _node,
    pxe: _pxe,
    wallet,
    accounts: _accounts,
    contractService: _contractService,
    feePaymentMethod: _feePaymentMethod,
    deployOptions: _deployOptions,
  } = await setupTest(false)

  obsidionWallet = wallet
  deployer = _accounts[0]
  contractService = _contractService
  feePaymentMethod = _feePaymentMethod
  deployOption = _deployOptions

  ecdsaK256Service = createEcdsaK256AuthenticatorService(obsidionWallet, deployer)
  obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

  console.log("deploying ecdsa authenticator contract via service...")
  // Deploy module via service
  ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
    ecdsaK256Service,
    deployOption,
  )

  const contractMetadata = await wallet.pxe.getContractMetadata(ecdsaAuthenticatorContract.address)
  console.log("contractMetadata for ecdsa authenticator contract: ", contractMetadata)

  console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())
}, TIMEOUT)

describe("E2E obsidion account setup", () => {
  it("create obsidion account", async () => {
    // Create authenticator via service (generates signing key automatically)
    ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)
    ecdsaSigningKey = ecdsaAuthWitnessProvider.getAuthKey()

    // create a new secret key
    secretKey = Fr.random()
    console.log("secretKey: ", secretKey.toString())

    obsidionAccount = await obsidionWallet.createObsidionAccount(
      secretKey,
      ecdsaAuthWitnessProvider,
    )

    const contractMetadata = await obsidionWallet.pxe.getContractMetadata(
      obsidionAccount.getAddress(),
    )
    console.log("contractMetadata after creation: ", contractMetadata)
    expect(contractMetadata.isContractPublished).toBe(false)
    expect(contractMetadata.isContractInitialized).toBe(false)

    // After creation, lazy mode should not be initialized yet
    const lazyModeStatus = await obsidionAccount.getLazyModeStatus()
    console.log("lazyModeStatus (before first tx): ", lazyModeStatus?.toString())
    expect(lazyModeStatus).toBe(LazyModeStatus.UN_INITIALIZED)

    // Verify validation mode includes needsInitLazy=true
    const validationMode = ecdsaAuthWitnessProvider.getValidationMode()
    console.log("validationMode.isLazy: ", validationMode.isLazy)
    console.log("validationMode.needsInitLazy: ", validationMode.needsInitLazy)
    expect(validationMode.isLazy).toBe(true)
    expect(validationMode.needsInitLazy).toBe(true)
  })

  it("transact with token (first lazy tx - init_lazy=true)", async () => {
    console.log("obsidionAccount.getAddress(): ", obsidionAccount.getAddress().toString())
    const { contract: _tokenContract } = await deployToken(
      obsidionWallet,
      obsidionAccount.getAddress(),
      obsidionAccount.getAddress(),
      BigInt(10e18),
      undefined,
      "Token",
      "TKN",
      18n,
      {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      },
    )

    tokenContract = _tokenContract as TokenContract

    const balanceBefore = await tokenContract
      .withWallet(obsidionWallet)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("balanceBefore: ", balanceBefore)

    const method = tokenContract
      .withWallet(obsidionWallet)
      .methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

    if (shouldProfile())
      await profile(method, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

    // First lazy tx: init_lazy=true (set via validationMode.needsInitLazy)
    const tx = await method
      .send({ from: obsidionAccount.getAddress(), fee: { paymentMethod: feePaymentMethod } })
      .wait()

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(obsidionWallet)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(BigInt(10e18) - BigInt(1e18))

    // After first tx, lazy mode should be initialized
    const lazyModeStatus = await obsidionAccount.getLazyModeStatus()
    console.log("lazyModeStatus (after first tx): ", lazyModeStatus?.toString())
    expect(lazyModeStatus).toBe(LazyModeStatus.INITIALIZED)
  })

  it("subsequent lazy tx (init_lazy=false)", async () => {
    // Refresh validation mode to get updated needsInitLazy
    await obsidionAccount.switchAuthenticator(ecdsaAuthWitnessProvider, {
      from: obsidionAccount.getAddress(),
      fee: { paymentMethod: feePaymentMethod },
    })

    // Verify validation mode now has needsInitLazy=false
    const validationMode = ecdsaAuthWitnessProvider.getValidationMode()
    console.log("validationMode.needsInitLazy (subsequent tx): ", validationMode.needsInitLazy)
    expect(validationMode.isLazy).toBe(true)
    expect(validationMode.needsInitLazy).toBe(false) // already initialized

    const balanceBefore = await tokenContract
      .withWallet(obsidionWallet)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("balanceBefore (subsequent tx): ", balanceBefore)

    // Second lazy tx: init_lazy=false
    const method = tokenContract
      .withWallet(obsidionWallet)
      .methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

    if (shouldProfile())
      await profile(method, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

    const tx = await method
      .send({ from: obsidionAccount.getAddress(), fee: { paymentMethod: feePaymentMethod } })
      .wait()

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(obsidionWallet)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("balanceAfter (subsequent tx): ", balanceAfter)

    expect(balanceAfter).toBe(balanceBefore - BigInt(1e18))
  })

  it("transact with private authwit", async () => {
    console.log("transacting with private authwit...")
    const depositContract = await deployDepositContract(
      obsidionWallet,
      obsidionAccount.getAddress(),
      feePaymentMethod,
    )

    console.log("depositContract: ", depositContract.address.toString())

    const obsidion_balance = await tokenContract
      .withWallet(obsidionWallet)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("obsidion_balance: ", obsidion_balance)

    const nonce = Fr.random()
    const depositCall = depositContract
      .withWallet(obsidionWallet)
      .methods.deposit_private(obsidionAccount.getAddress(), 1e18, nonce, tokenContract.address)

    const intentAction = {
      caller: depositContract.address,
      action: tokenContract.methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        depositContract.address,
        1e18,
        nonce,
      ),
    }

    const requestHash = await computeAuthWitMessageHash(intentAction, {
      chainId: obsidionAccount.getChainId(),
      version: obsidionAccount.getVersion(),
    })

    console.log("requestHash: ", requestHash.toString())

    const options = {
      from: obsidionAccount.getAddress(),
      fee: { paymentMethod: feePaymentMethod },
      authWitnesses: [new AuthWitness(requestHash, [])],
    }

    if (shouldProfile()) await profile(depositCall, options)

    const tx = await depositCall.send(options).wait()
    console.log("tx: ", tx!.txHash.toString())

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(obsidionWallet)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(obsidion_balance - BigInt(1e18))
  })
})

// ============================================================================
// Lazy mode disable tests
// ============================================================================
describe("Lazy mode disable flow", () => {
  let disableTestAccount: ObsidionAccount
  let disableTestAuthenticator: ObsidionAuthenticatorInterface
  let nonLazyAuthenticator: ObsidionAuthenticatorInterface
  let disableTestSecretKey: Fr
  let disableTestToken: TokenContract

  beforeAll(async () => {
    // Create a fresh account for disable testing
    disableTestAuthenticator = await createAuthenticator(ecdsaK256Service)
    disableTestSecretKey = Fr.random()

    disableTestAccount = await obsidionWallet.createObsidionAccount(
      disableTestSecretKey,
      disableTestAuthenticator,
    )

    // Do one lazy tx to initialize lazy mode
    const { contract: testToken } = await deployToken(
      obsidionWallet,
      disableTestAccount.getAddress(),
      disableTestAccount.getAddress(),
      BigInt(100e18),
      undefined,
      "DisableTest",
      "DT",
      18n,
      {
        from: disableTestAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      },
    )
    disableTestToken = testToken as TokenContract

    // Verify lazy mode is now initialized
    const lazyModeStatus = await disableTestAccount.getLazyModeStatus()
    console.log("lazyModeStatus (after first tx): ", lazyModeStatus?.toString())
    expect(lazyModeStatus).toBe(LazyModeStatus.INITIALIZED)
    console.log("Lazy mode initialized for disable test account")
  }, TIMEOUT)

  it(
    "should disable lazy mode and fail subsequent lazy tx",
    async () => {
      // First, verify we can still do lazy txs
      const validationModeBefore = disableTestAuthenticator.getValidationMode()
      expect(validationModeBefore.isLazy).toBe(true)
      console.log("validationMode before disable: isLazy =", validationModeBefore.isLazy)

      // Step 1: Create a NEW authenticator with a DIFFERENT signing key
      // This will have a different salt, triggering non-lazy mode
      console.log("Creating non-lazy authenticator with different signing key...")
      nonLazyAuthenticator = await createAuthenticator(ecdsaK256Service)

      // Verify the salts are different
      const originalSalt = await disableTestAuthenticator.getSalt()
      const newSalt = await nonLazyAuthenticator.getSalt()
      console.log("originalSalt:", originalSalt.toString())
      console.log("newSalt:", newSalt.toString())
      expect(originalSalt.toString()).not.toBe(newSalt.toString())

      // Step 2: Switch to the non-lazy authenticator
      // This will deploy the account and enable the new authenticator
      console.log("Switching to non-lazy authenticator (will deploy account)...")
      const setupTxHash = await disableTestAccount.switchAuthenticator(nonLazyAuthenticator, {
        from: disableTestAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })
      console.log("Setup tx hash:", setupTxHash?.toString())

      // Verify we're now in non-lazy mode
      const validationModeAfterSwitch = nonLazyAuthenticator.getValidationMode()
      console.log("validationMode after switch: isLazy =", validationModeAfterSwitch.isLazy)
      expect(validationModeAfterSwitch.isLazy).toBe(false)

      // Step 3: Call disable_lazy_mode
      console.log("Disabling lazy mode...")
      const disableLazyModePayload = await disableTestAccount.getDisableLazyModeCall()
      const disableTxReceipt = await disableTestAccount.sendTxWithFee(
        disableLazyModePayload,
        feePaymentMethod,
      )
      console.log("Disable lazy mode tx hash:", disableTxReceipt.txHash.toString())
      expect(disableTxReceipt.status).toBe(TxStatus.SUCCESS)

      // Verify lazy mode is now NULLIFIED
      const lazyModeStatusAfterDisable = await disableTestAccount.getLazyModeStatus()
      console.log("lazyModeStatus after disable:", lazyModeStatusAfterDisable?.toString())
      expect(lazyModeStatusAfterDisable).toBe(LazyModeStatus.NULLIFIED)

      // Step 4: Switch back to the original authenticator (same salt = lazy mode)
      console.log("Switching back to original authenticator (lazy mode)...")
      await disableTestAccount.switchAuthenticator(disableTestAuthenticator, {
        from: disableTestAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

      // The validation mode will be set to lazy because the salt matches
      const validationModeAfterSwitchBack = disableTestAuthenticator.getValidationMode()
      console.log(
        "validationMode after switch back: isLazy =",
        validationModeAfterSwitchBack.isLazy,
      )
      console.log(
        "validationMode after switch back: needsInitLazy =",
        validationModeAfterSwitchBack.needsInitLazy,
      )
      expect(validationModeAfterSwitchBack.isLazy).toBe(true)
      // Note: needsInitLazy will be false because the status check returns NULLIFIED,
      // which means the note existed at some point (not UN_INITIALIZED)

      // Step 5: Try to send a tx with lazy mode - should fail
      // The lazy entrypoint will call assert_lazy_mode_enabled with init_lazy=false,
      // which will try to get_note() on the nullified note and fail
      console.log("Attempting lazy tx after disable (should fail)...")
      const method = disableTestToken
        .withWallet(obsidionWallet)
        .methods.transfer_private_to_private(
          disableTestAccount.getAddress(),
          await AztecAddress.random(),
          1e18,
          0,
        )

      await expect(
        method
          .send({
            from: disableTestAccount.getAddress(),
            fee: { paymentMethod: feePaymentMethod },
          })
          .wait(),
      ).rejects.toThrow(/failed to get a note|Failed to get a note/i)

      console.log("Test passed: Lazy tx correctly failed after disable_lazy_mode")
    },
    TIMEOUT,
  )

  it("should fail with 'only self can disable lazy mode' when called by deployer", async () => {
    // Get the account contract instance to call disable_lazy_mode
    const obsidionAccountContract = await getObsidionAccountContract(
      obsidionWallet,
      disableTestAccount,
      contractService,
    )

    // Try to call disable_lazy_mode from deployer (not the account itself)
    // This should fail with "only self can disable lazy mode"
    await expect(
      obsidionAccountContract.methods
        .disable_lazy_mode()
        .send({
          from: deployer.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/only self can disable lazy mode/)
  })
})

// ============================================================================
// Lazy mode uninitialized tests
// ============================================================================
describe("Lazy mode uninitialized failure", () => {
  it(
    "should fail when lazy mode was never initialized but init_lazy=false",
    async () => {
      // Create a fresh account that has NEVER done a lazy tx
      const uninitAuthenticator = await createAuthenticator(ecdsaK256Service)
      const uninitSecretKey = Fr.random()

      const uninitAccount = await obsidionWallet.createObsidionAccount(
        uninitSecretKey,
        uninitAuthenticator,
      )

      // Verify lazy mode is UN_INITIALIZED
      const lazyModeStatus = await uninitAccount.getLazyModeStatus()
      console.log("lazyModeStatus (before any tx):", lazyModeStatus?.toString())
      expect(lazyModeStatus).toBe(LazyModeStatus.UN_INITIALIZED)

      // Get the validation mode - it should have needsInitLazy=true
      const validationMode = uninitAuthenticator.getValidationMode()
      console.log("validationMode.needsInitLazy:", validationMode.needsInitLazy)
      expect(validationMode.needsInitLazy).toBe(true)

      // Now manually override to set needsInitLazy=false (simulating a bug or attack)
      // This forces the entrypoint to call assert_lazy_mode_enabled with init_lazy=false
      // which will try to get_note() on a note that was never initialized
      const { ValidationMode } = await import("../../src/obsidion/authenticators/ValidationMode.js")
      uninitAuthenticator.setValidationMode(
        ValidationMode.lazy(validationMode.classId, false), // needsInitLazy = false
      )

      // Verify the override worked
      const overriddenMode = uninitAuthenticator.getValidationMode()
      console.log("overriddenMode.needsInitLazy:", overriddenMode.needsInitLazy)
      expect(overriddenMode.needsInitLazy).toBe(false)

      // Try to do a lazy tx - this should fail because:
      // 1. init_lazy=false (we overrode needsInitLazy)
      // 2. But lazy_mode_enabled note was never initialized
      // 3. So get_note() in assert_lazy_mode_enabled will fail
      //
      // We use deployToken since it's the simplest way to trigger a tx from this account.
      // The deployment tx itself will fail during proving.
      await expect(
        deployToken(
          obsidionWallet,
          uninitAccount.getAddress(),
          uninitAccount.getAddress(),
          BigInt(10e18),
          undefined,
          "UninitTest",
          "UT",
          18n,
          {
            from: uninitAccount.getAddress(),
            fee: { paymentMethod: feePaymentMethod },
          },
        ),
      ).rejects.toThrow(/failed to get a note|Failed to get a note/i)

      console.log("Test passed: Uninitialized lazy mode correctly failed with init_lazy=false")
    },
    TIMEOUT,
  )
})

// ============================================================================
// Witness layout constants (from ObsidionAuthenticatorBase.ts)
// ============================================================================
const AUTHMOD_ADDRESS_INDEX = 0
const PUBKEYS_INDEX = 1
const PUBKEYS_LEN = 64
const CLASS_ID_INDEX = 65
const PUBKEY_INDEX_INDEX = 66
const SIGNATURE_INDEX = 67

type TamperingType =
  | "invalid_pubkey_index" // Triggers: "pubkey index is not lazy validation pubkey index"
  | "invalid_address" // Triggers: "Invalid computed address from witness in lazy validation"
  | "invalid_signature" // Triggers: "Failed in validate_lazy()"
  | "invalid_authmod_address" // Triggers: "invalid module address" (defense-in-depth, see notes)
  | "invalid_sender_address" // Triggers: "invalid sender address" (defense-in-depth, see notes)

/**
 * Test helper class that extends EcdsaKAuthenticator to produce tampered witnesses.
 * This allows testing failure cases without modifying src code.
 */
class TamperedEcdsaKAuthenticator extends EcdsaKAuthenticator {
  private tampering: TamperingType | null = null

  setTampering(type: TamperingType) {
    this.tampering = type
  }

  clearTampering() {
    this.tampering = null
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    // Get the legitimate auth witness from parent
    const authWit = await super.createAuthWit(messageHash)
    const witness = [...authWit.witness] as Fr[] // Clone the witness array

    switch (this.tampering) {
      case "invalid_pubkey_index":
        // Test: "pubkey index is not lazy validation pubkey index"
        // LAZY_VALIDATION_PUBKEY_INDEX = 0, so set it to anything else
        witness[PUBKEY_INDEX_INDEX] = new Fr(1)
        break

      case "invalid_address":
        // Test: "Invalid computed address from witness in lazy validation"
        // Corrupt one of the pubkey bytes - this will make the computed address invalid
        witness[PUBKEYS_INDEX] = new Fr(255)
        break

      case "invalid_signature":
        // Test: "Failed in validate_lazy()"
        // Corrupt the signature - change one byte of the signature
        witness[SIGNATURE_INDEX] = new Fr(((witness[SIGNATURE_INDEX] as Fr).toBigInt() + 1n) % 256n)
        break

      case "invalid_authmod_address":
        // Test: "invalid module address" in authenticator's validate_lazy
        // NOTE: This is defense-in-depth. In normal flow, the account calls
        // Authenticator::at(witness.authmod_address), so this_address in the
        // authenticator will always match witness.authmod_address.
        // However, corrupting it here will cause the account's is_valid() to fail first
        // with "Invalid computed address from witness" because the salt computation
        // depends on authmod_address.
        witness[AUTHMOD_ADDRESS_INDEX] = (await AztecAddress.random()).toField()
        break

      case "invalid_sender_address":
        // Test: "invalid sender address" in authenticator's validate_lazy
        // NOTE: This check (is_lazy_valid) verifies verify_computed_address_from_witness(account, salt, class_id)
        // which is the SAME check as the account's is_valid(). So corrupting class_id
        // will cause the account's check to fail first with "Invalid computed address from witness".
        // We corrupt class_id to trigger this path.
        witness[CLASS_ID_INDEX] = Fr.random()
        break
    }

    return new AuthWitness(messageHash, witness)
  }
}

// ============================================================================
// Lazy validation failure tests
// ============================================================================
describe("Lazy validation failure cases", () => {
  let tamperedAuthenticator: TamperedEcdsaKAuthenticator
  let tamperedSigningKey: Buffer

  beforeAll(async () => {
    // Create a new signing key for tampered tests
    tamperedSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    // Create a tampered authenticator
    tamperedAuthenticator = new TamperedEcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      tamperedSigningKey,
    )
  })

  /**
   * Test: "pubkey index is not lazy validation pubkey index"
   * Location: auth_witness.nr:46
   *
   * In lazy validation mode, pubkey_index MUST be 0 (LAZY_VALIDATION_PUBKEY_INDEX).
   * Setting it to any other value triggers this assertion.
   */
  it("should fail with 'pubkey index is not lazy validation pubkey index'", async () => {
    tamperedAuthenticator.setTampering("invalid_pubkey_index")

    const newSecretKey = Fr.random()

    const tamperedAccount = await obsidionWallet.createObsidionAccount(
      newSecretKey,
      tamperedAuthenticator,
    )

    const method = tokenContract
      .withWallet(obsidionWallet)
      .methods.transfer_private_to_private(
        tamperedAccount.getAddress(),
        await AztecAddress.random(),
        1n,
        0,
      )

    await expect(
      method
        .send({
          from: tamperedAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/pubkey index is not lazy validation pubkey index/)

    tamperedAuthenticator.clearTampering()
  })

  /**
   * Test: "Invalid computed address from witness in lazy validation"
   * Location: account_actions.nr:87
   *
   * The account verifies that (authmod_address + pubkeys) hashed with class_id
   * computes to the correct account address. Corrupting pubkeys breaks this.
   */
  it("should fail with 'Invalid computed address from witness in lazy validation'", async () => {
    tamperedAuthenticator.setTampering("invalid_address")

    const newSecretKey = Fr.random()

    const tamperedAccount = await obsidionWallet.createObsidionAccount(
      newSecretKey,
      tamperedAuthenticator,
    )

    const method = tokenContract
      .withWallet(obsidionWallet)
      .methods.transfer_private_to_private(
        tamperedAccount.getAddress(),
        await AztecAddress.random(),
        1n,
        0,
      )

    await expect(
      method
        .send({
          from: tamperedAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/Invalid computed address from witness in lazy validation/i)

    tamperedAuthenticator.clearTampering()
  })

  /**
   * Test: "Failed in validate_lazy()"
   * Location: account_actions.nr:90
   *
   * The authenticator's validate_lazy verifies the signature.
   * Corrupting the signature causes signature verification to fail.
   */
  it("should fail with 'Failed in validate_lazy()'", async () => {
    tamperedAuthenticator.setTampering("invalid_signature")

    const newSecretKey = Fr.random()
    const newSalt = await tamperedAuthenticator.getSalt()

    const tamperedAccount = await obsidionWallet.createObsidionAccount(
      newSecretKey,
      tamperedAuthenticator,
    )

    const method = tokenContract
      .withWallet(obsidionWallet)
      .methods.transfer_private_to_private(
        tamperedAccount.getAddress(),
        await AztecAddress.random(),
        1n,
        0,
      )

    await expect(
      method
        .send({
          from: tamperedAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/Failed in validate_lazy\(\)/)

    tamperedAuthenticator.clearTampering()
  })

  /**
   * Test: "invalid module address" (defense-in-depth check)
   * Location: main.nr:116 (EcdsaK256Module.validate_lazy)
   *
   * NOTE: This assertion is IMPOSSIBLE to trigger through normal account entrypoint flow.
   *
   * Reason: The account calls Authenticator::at(witness.authmod_address).validate_lazy(...),
   * so context.this_address() in the authenticator will ALWAYS equal witness.authmod_address.
   *
   * When we corrupt authmod_address in the witness, the EARLIER check in account's is_valid()
   * fails first because the salt computation (hash of authmod_address + pubkeys) no longer
   * matches the account address.
   *
   * Expected: Fails with "Invalid computed address from witness" (not "invalid module address")
   */
  it("should fail when authmod_address is corrupted (defense-in-depth)", async () => {
    tamperedAuthenticator.setTampering("invalid_authmod_address")

    const newSecretKey = Fr.random()
    const newSalt = await tamperedAuthenticator.getSalt()

    const tamperedAccount = await obsidionWallet.createObsidionAccount(
      newSecretKey,
      tamperedAuthenticator,
    )

    const method = tokenContract
      .withWallet(obsidionWallet)
      .methods.transfer_private_to_private(
        tamperedAccount.getAddress(),
        await AztecAddress.random(),
        1n,
        0,
      )

    // This will fail at the account's is_valid() check, not the authenticator's check
    await expect(
      method
        .send({
          from: tamperedAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/Invalid computed address from witness in lazy validation/i)

    tamperedAuthenticator.clearTampering()
  })

  /**
   * Test: "invalid sender address" (defense-in-depth check)
   * Location: main.nr:117 (EcdsaK256Module.validate_lazy)
   *
   * NOTE: This assertion is IMPOSSIBLE to trigger through normal account entrypoint flow.
   *
   * Reason: The authenticator's is_lazy_valid(sender) calls:
   *   verify_computed_address_from_witness(account, salt, class_id)
   * which is the SAME check as account's is_valid() which calls:
   *   verify_computed_address_from_witness(this_address, salt, class_id)
   *
   * Since sender == account address == this_address, both checks verify the same thing.
   * Corrupting class_id will cause the account's check to fail first.
   *
   * Expected: Fails with "Invalid computed address from witness" (not "invalid sender address")
   */
  it("should fail when class_id is corrupted (defense-in-depth)", async () => {
    tamperedAuthenticator.setTampering("invalid_sender_address")

    const newSecretKey = Fr.random()

    const tamperedAccount = await obsidionWallet.createObsidionAccount(
      newSecretKey,
      tamperedAuthenticator,
    )

    const method = tokenContract
      .withWallet(obsidionWallet)
      .methods.transfer_private_to_private(
        tamperedAccount.getAddress(),
        await AztecAddress.random(),
        1n,
        0,
      )

    // This will fail at the account's is_valid() check, not the authenticator's check
    await expect(
      method
        .send({
          from: tamperedAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/Invalid computed address from witness in lazy validation/i)

    tamperedAuthenticator.clearTampering()
  })
})
