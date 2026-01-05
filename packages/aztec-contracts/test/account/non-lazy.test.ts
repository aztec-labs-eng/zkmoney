import { beforeAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { BaseAccount, Salt } from "@aztec/aztec.js/account"
import { TxStatus } from "@aztec/aztec.js/tx"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { AztecNode } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { PXE } from "@aztec/pxe/server"
import {
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
  ObsidionWalletTest,
  EcdsaKAuthenticator,
  ObsidionAccountEntrypoint,
  AuthenticatorStatus,
  LazyModeStatus,
} from "../../src/obsidion"
import { SIGNATURE_INDEX } from "../../src/obsidion/authenticators/ObsidionAuthenticatorBase.js"
import { CAPSULE_SLOT } from "../../src/utils/constants.js"
import { Capsule, HashedValues, TxContext, TxExecutionRequest } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { EncodedAppEntrypointCalls } from "@aztec/entrypoints/encoding"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { GeneratorIndex } from "@aztec/constants"
import { encodeArguments, FunctionSelector } from "@aztec/stdlib/abi"
import { ContractService, DEFAULT_CONTRACTS } from "../../src/services/contractService"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/EcdsaK256AuthenticatorService.js"
import { EcdsaK256ModuleContract, TokenContract } from "../../src/artifacts/index.js"
import {
  TIMEOUT,
  deployToken,
  mintTokensToPrivate,
  profile,
  setupTest,
  shouldProfile,
} from "../../test/utils/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import {
  deployDepositContract,
  arePubkeysEqual,
  deployEcdsaAuthenticatorContract,
  createAuthenticator,
  deployAccountWithFeePayload,
  getObsidionAccountContract,
} from "./utils"

// pnpm test test/account/non-lazy.test.ts

let pxe: PXE
let node: AztecNode
let contractService: ContractService
let feePaymentMethod: SponsoredFeePaymentMethod
let deployOption: DeployOptions
let deployer: BaseAccount
let tokenContract: TokenContract

// Single ECDSA K256 Service (handles multiple authenticators)
let ecdsaK256Service: EcdsaK256AuthenticatorService

let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let secondEcdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface
let secondEcdsaAuthWitnessProvider: ObsidionAuthenticatorInterface

let obsidionWallet: ObsidionWalletTest
let obsidionAccount: ObsidionAccount

let secretKey: Fr
let salt: Salt

describe("E2E obsidion account tests of non-lazy mode with a new authenticator", () => {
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

    node = _node
    pxe = _pxe
    obsidionWallet = wallet
    deployer = _accounts[0]
    contractService = _contractService
    feePaymentMethod = _feePaymentMethod
    deployOption = _deployOptions

    // Create ECDSA K256 service and register with wallet
    ecdsaK256Service = createEcdsaK256AuthenticatorService(obsidionWallet, deployer)
    obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

    console.log("deploying ecdsa authenticator contract via service...")
    // Deploy module via service
    ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
      ecdsaK256Service,
      deployOption,
    )

    const contractMetadata = await pxe.getContractMetadata(ecdsaAuthenticatorContract.address)
    console.log("contractMetadata for ecdsa authenticator contract: ", contractMetadata)

    console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())
  }, TIMEOUT)

  describe("E2E obsidion account tests of non-lazy mode with a new authenticator", () => {
    it("create obsidion account", async () => {
      // Create authenticator via service (generates signing key automatically)
      ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      // salt = hash( authmod + signing pubkeys )
      salt = await ecdsaAuthWitnessProvider.getSalt()

      // create a new secret key
      secretKey = Fr.random()
      console.log("secretKey: ", secretKey.toString())

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
      console.log("contractMetadata after creation: ", contractMetadata)
      expect(contractMetadata.isContractPublished).toBe(false)
      expect(contractMetadata.isContractInitialized).toBe(false)
    })

    it("enable a new authenticator with new signing key", async () => {
      // Deploy second module via service
      console.log("deploying second ecdsa authenticator contract via service...")
      secondEcdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )

      // Create authenticator (service now points to second module after deployModule)
      secondEcdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      await obsidionAccount.switchAuthenticator(secondEcdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })
      console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())

      const authenticatorStatus = await obsidionAccount.getAuthenticatorStatus(
        secondEcdsaAuthenticatorContract.address,
      )
      console.log("authenticatorStatus: ", authenticatorStatus?.toString())
      expect(authenticatorStatus).toBe(AuthenticatorStatus.ENABLED)

      const lazyModeStatus = await obsidionAccount.getLazyModeStatus()
      console.log("lazyModeStatus: ", lazyModeStatus?.toString())
      expect(lazyModeStatus).toBe(LazyModeStatus.INITIALIZED)

      const pubkeys = await secondEcdsaAuthWitnessProvider.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

      expect(
        await arePubkeysEqual(secondEcdsaAuthenticatorContract, obsidionAccount, {
          x: Array.from(new Uint8Array(pubkeyX)).map((x) => BigInt(x)),
          y: Array.from(new Uint8Array(pubkeyY)).map((x) => BigInt(x)),
        }),
      ).toBe(true)
    })

    it("transact with token", async () => {
      console.log("obsidionAccount.getAddress(): ", obsidionAccount.getAddress().toString())

      const { contract: _tokenContract } = await deployToken(
        obsidionWallet,
        deployer.getAddress(),
        obsidionAccount.getAddress(),
        BigInt(10e18),
        undefined,
        "Token",
        "TKN",
        18n,
        {
          from: deployer.getAddress(),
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
    })

    it("transact with private authwit", async () => {
      console.log("transacting with private authwit...")
      const depositContract = await deployDepositContract(
        obsidionWallet,
        deployer.getAddress(),
        feePaymentMethod,
      )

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

  describe("E2E obsidion account tests of non-lazy mode with a new signing keys", () => {
    it("lazy-deploy obsidion account", async () => {
      // Deploy a new module for this test suite via service
      ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )

      // Create authenticator via service (generates signing key automatically)
      ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      // salt = hash( authmod + signing pubkeys )
      salt = await ecdsaAuthWitnessProvider.getSalt()

      // create a new secret key
      secretKey = Fr.random()
      console.log("secretKey: ", secretKey.toString())

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
      console.log("contractMetadata after creation: ", contractMetadata)
      expect(contractMetadata.isContractPublished).toBe(false)
      expect(contractMetadata.isContractInitialized).toBe(false)
    })

    it("install a new pubkey but with same authenticator", async () => {
      // Create new authenticator with new signing key via service
      const newEcdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      await obsidionAccount.switchAuthenticator(newEcdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })
      console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())

      const pubkeys = await newEcdsaAuthWitnessProvider.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

      const isAuthenticatorValid = await obsidionAccount.getAuthenticatorStatus(
        ecdsaAuthenticatorContract.address,
      )
      console.log("isAuthenticatorValid: ", isAuthenticatorValid?.toString())
      expect(isAuthenticatorValid).toBe(AuthenticatorStatus.ENABLED)

      expect(
        await arePubkeysEqual(ecdsaAuthenticatorContract, obsidionAccount, {
          x: Array.from(new Uint8Array(pubkeyX)).map((x) => BigInt(x)),
          y: Array.from(new Uint8Array(pubkeyY)).map((x) => BigInt(x)),
        }),
      ).toBe(true)
    })

    it("transact with token", async () => {
      console.log("obsidionAccount.getAddress(): ", obsidionAccount.getAddress().toString())

      if (!tokenContract) {
        const { contract: _tokenContract } = await deployToken(
          obsidionWallet,
          deployer.getAddress(),
          obsidionAccount.getAddress(),
          BigInt(10e18),
          undefined,
          "Token",
          "TKN",
          18n,
          {
            from: deployer.getAddress(),
            fee: { paymentMethod: feePaymentMethod },
          },
        )

        tokenContract = _tokenContract as TokenContract
      } else {
        // only mint if token contract is already deployed
        await mintTokensToPrivate(
          tokenContract,
          obsidionWallet,
          obsidionAccount.getAddress(),
          BigInt(10e18),
          {
            from: deployer.getAddress(),
            fee: { paymentMethod: feePaymentMethod },
          },
        )
      }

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
    })
  })

  describe("E2E obsidion account tests - enable + install only (no deploy)", () => {
    it("setup: create and deploy obsidion account first", async () => {
      console.log("setup: create and deploy obsidion account first")

      // Deploy first authenticator module via service
      ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )

      // Create authenticator with first module (service points to it after deployModule)
      ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      salt = await ecdsaAuthWitnessProvider.getSalt()
      secretKey = Fr.random()

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      // Deploy second authenticator module (NOT enabled yet) - service now points to second
      secondEcdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )
    })

    it("switch to new authenticator (should enable + install, NO deploy)", async () => {
      console.log("switch to new authenticator (should enable + install, NO deploy)")

      await deployAccountWithFeePayload(
        obsidionWallet,
        obsidionAccount,
        secretKey,
        salt,
        feePaymentMethod,
      )

      // Create authenticator (service already points to second module from setup)
      secondEcdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      // Should detect:
      // - deploy = false (already deployed)
      // - needsEnableAuthenticator = true (not enabled)
      // - needsInstallPubkey = true
      await obsidionAccount.switchAuthenticator(secondEcdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

      const isValid = await obsidionAccount.getAuthenticatorStatus(
        secondEcdsaAuthenticatorContract.address,
      )
      expect(isValid).toBe(AuthenticatorStatus.ENABLED)
    })
  })

  describe("E2E obsidion account tests - install only", () => {
    it("setup: create, deploy, and enable authenticator", async () => {
      // Deploy first module via service
      ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )

      // Create authenticator with first module
      ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      salt = await ecdsaAuthWitnessProvider.getSalt()
      secretKey = Fr.random()

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      // Deploy second module (service now points to it)
      secondEcdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )
    })

    it("pre-enable second authenticator", async () => {
      await deployAccountWithFeePayload(
        obsidionWallet,
        obsidionAccount,
        secretKey,
        salt,
        feePaymentMethod,
      )

      const obsidionAccountContract = await getObsidionAccountContract(
        obsidionWallet,
        obsidionAccount,
        contractService,
      )

      const tx = await obsidionAccountContract.methods
        .enable_authenticator(secondEcdsaAuthenticatorContract.address)
        .send({
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait()

      expect(tx.status).toBe(TxStatus.SUCCESS)
      console.log("Second authenticator pre-enabled!")
    })

    it("switch authenticator (should ONLY install)", async () => {
      // Create authenticator (service already points to second module from setup)
      secondEcdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      // Should detect:
      // - deploy = false (already deployed)
      // - needsEnableAuthenticator = false (already enabled)
      // - needsInstallPubkey = true
      await obsidionAccount.switchAuthenticator(secondEcdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

      const pubkeys = await secondEcdsaAuthWitnessProvider.getPubkeys()
      expect(
        await arePubkeysEqual(secondEcdsaAuthenticatorContract, obsidionAccount, {
          x: Array.from(new Uint8Array(pubkeys.subarray(0, 32))).map((x) => BigInt(x)),
          y: Array.from(new Uint8Array(pubkeys.subarray(32, 64))).map((x) => BigInt(x)),
        }),
      ).toBe(true)
    })
  })

  describe("E2E obsidion account tests - uninstall pubkey and disable authenticator", () => {
    it("setup: create account with original authenticator", async () => {
      console.log("setup: create account with original authenticator")

      // Deploy original authenticator contract via service
      ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )

      // Create authenticator with first module (service points to it after deployModule)
      ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      salt = await ecdsaAuthWitnessProvider.getSalt()
      secretKey = Fr.random()

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      // Deploy second authenticator contract (service now points to it)
      secondEcdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )
    })

    it("switch to new authenticator (deploys account, enables auth, installs key)", async () => {
      console.log("switch to new authenticator (deploys account, enables auth, installs key)")

      // Create authenticator (service already points to second module from setup)
      secondEcdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

      // This will automatically: deploy account, enable authenticator, install pubkey
      await obsidionAccount.switchAuthenticator(secondEcdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

      // Verify account is deployed
      // const contractInstance = await node.getContract(obsidionAccount.getAddress())
      // expect(contractInstance).toBeDefined()
      // console.log("Account deployed!")

      // Verify second authenticator is valid
      const isValid = await obsidionAccount.getAuthenticatorStatus(
        secondEcdsaAuthenticatorContract.address,
      )
      console.log("Second authenticator valid:", isValid?.toString())
      expect(isValid).toBe(AuthenticatorStatus.ENABLED)

      // Verify pubkey is installed at index 1
      const pubkeys = await secondEcdsaAuthWitnessProvider.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)

      const pubkeyNoteAtIndex1 = await secondEcdsaAuthenticatorContract.methods
        .get_pubkey_note(obsidionAccount.getAddress(), 1n)
        .simulate({ from: obsidionAccount.getAddress() })

      console.log("Pubkey installed at index 1")
      expect(pubkeyNoteAtIndex1.x[0]).toBe(BigInt(pubkeyX[0]))
    })

    it("switch back to original authenticator and uninstall pubkey at index 1", async () => {
      console.log("Switching back to original authenticator...")

      // IMPORTANT: Must switch back to original authenticator FIRST before uninstalling
      // Why? Because if we call uninstall while signed with the pubkey at index 1,
      // the assert_pubkey_not_nullified check at the end of _entrypoint_inner will fail
      // since we just nullified that very pubkey in the same tx!
      //
      // By switching to original authenticator (which goes back to lazy mode with pubkey index 0),
      // the assert_pubkey_not_nullified check will verify index 0 (not nullified),
      // while we nullify index 1 on the second authenticator.
      await obsidionAccount.switchAuthenticator(ecdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

      console.log("Uninstalling pubkey at index 1 on second authenticator...")

      // Call uninstall on the second authenticator contract (with original authenticator signing)
      const tx = await secondEcdsaAuthenticatorContract.methods
        .uninstall(1n)
        .send({
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait()

      expect(tx.status).toBe(TxStatus.SUCCESS)
      console.log("Pubkey at index 1 uninstalled (nullified)!")

      // Wait for tx to be mined
      await new Promise((resolve) => setTimeout(resolve, 2000))
    })

    it("disable the second authenticator", async () => {
      console.log("Disabling second authenticator...")

      // Already on original authenticator from previous test (lazy mode)
      const obsidionAccountContract = await getObsidionAccountContract(
        obsidionWallet,
        obsidionAccount,
        contractService,
      )

      // Disable the second authenticator (now a private method that nullifies the note)
      const tx = await obsidionAccountContract.methods
        .disable_authenticator(secondEcdsaAuthenticatorContract.address)
        .send({
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait()

      expect(tx.status).toBe(TxStatus.SUCCESS)
      console.log("Second authenticator disabled (note nullified)!")

      // Verify second authenticator is no longer valid
      // After the refactor, is_authenticator_valid just checks is_authenticator_enabled
      // Since the note was nullified, it should return false
      const isValid = await obsidionAccount.getAuthenticatorStatus(
        secondEcdsaAuthenticatorContract.address,
      )
      console.log("Second authenticator valid after disable:", isValid?.toString())
      expect(isValid).toBe(AuthenticatorStatus.NULLIFIED)

      // Note: is_authenticator_disabled was removed in the private control-plane refactor
      // Disabling now means the enabled_authenticators note was nullified
    })
  })
})

// ============================================================================
// Assertion coverage tests (non-lazy mode)
// ============================================================================

/**
 * Test helper class that extends EcdsaKAuthenticator to produce tampered witnesses.
 * This allows testing failure cases without modifying src code.
 */
class TamperedEcdsaKAuthenticator extends EcdsaKAuthenticator {
  private tampering: "invalid_signature" | null = null

  setTampering(type: "invalid_signature") {
    this.tampering = type
  }

  clearTampering() {
    this.tampering = null
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    // Get the legitimate auth witness from parent
    const authWit = await super.createAuthWit(messageHash)
    const witness = [...authWit.witness] as Fr[]

    if (this.tampering === "invalid_signature") {
      // Corrupt one byte of the signature
      witness[SIGNATURE_INDEX] = new Fr(((witness[SIGNATURE_INDEX] as Fr).toBigInt() + 1n) % 256n)
    }

    return new AuthWitness(messageHash, witness)
  }
}

/**
 * Test helper class that extends ObsidionAccountEntrypoint to inject wrong intent hashes
 * into the capsule while keeping the signature valid over CORRECT intent hashes.
 * This tests the "requested intent_hash not found in capsule" assertion by manipulating
 * the capsule data directly rather than providing wrong authwits.
 *
 * The flow:
 * 1. Compute payloadHash using CORRECT intent hashes (for valid signature)
 * 2. Create capsule with WRONG intent hashes (to trigger assertion)
 * 3. When verify_private_authwit runs, capsule has wrong data → assertion fails
 */
class TamperedCapsuleEntrypoint extends ObsidionAccountEntrypoint {
  private tamperedIntentHashes: Fr[] | null = null

  setTamperedIntentHashes(hashes: Fr[]) {
    this.tamperedIntentHashes = hashes
  }

  clearTampering() {
    this.tamperedIntentHashes = null
  }

  async createTxExecutionRequest(
    exec: ExecutionPayload,
    gasSettings: GasSettings,
    options: DefaultAccountEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    // If not tampering, use parent implementation
    if (!this.tamperedIntentHashes) {
      return super.createTxExecutionRequest(exec, gasSettings, options)
    }

    // Re-implement the entrypoint logic with tampered capsule
    const validationMode = this.getAuthenticator().getValidationMode()
    const isLazy = validationMode.isLazy

    const { calls, authWitnesses, capsules, extraHashedArgs } = exec
    const { cancellable, txNonce, feePaymentMethodOptions } = options

    const appEncodedCalls = await EncodedAppEntrypointCalls.create(calls, txNonce)
    const appEncodedCallsHash = await appEncodedCalls.hash()

    const isEntrypointWithIntent = authWitnesses.length > 0
    if (!isEntrypointWithIntent) {
      // No intent hashes to tamper, use parent
      return super.createTxExecutionRequest(exec, gasSettings, options)
    }

    // Get CORRECT intent hashes from authWitnesses (for valid signature)
    const INTENT_HASHES_LEN = 4
    const rawIntentHashes = authWitnesses.map((aw) => aw.requestHash)
    const correctIntentHashes = [
      ...rawIntentHashes,
      ...Array(INTENT_HASHES_LEN - rawIntentHashes.length).fill(Fr.ZERO),
    ]

    // Get WRONG intent hashes (for tampered capsule)
    const wrongIntentHashes = [
      ...this.tamperedIntentHashes,
      ...Array(INTENT_HASHES_LEN - this.tamperedIntentHashes.length).fill(Fr.ZERO),
    ]

    // Determine entrypoint type
    const entrypointType = isLazy ? "entrypoint_with_intent_lazy" : "entrypoint_with_intent"

    // Build args using CORRECT intent hashes (entrypoint receives correct hashes)
    const abi = this.getEntrypointAbiWithIntent(entrypointType)
    const entrypointHashedArgs = await HashedValues.fromArgs(
      encodeArguments(abi, [
        appEncodedCalls,
        feePaymentMethodOptions,
        correctIntentHashes,
        !!cancellable,
      ]),
    )

    // Create capsule with WRONG intent hashes
    capsules.push(
      new Capsule(this.getAddress(), new Fr(CAPSULE_SLOT), [
        appEncodedCallsHash,
        ...wrongIntentHashes,
      ]),
    )

    // Compute payloadHash using CORRECT intent hashes (signature will be valid)
    const payloadHash = await poseidon2HashWithSeparator(
      [appEncodedCallsHash, ...correctIntentHashes],
      GeneratorIndex.COMBINED_PAYLOAD,
    )

    const combinedPayloadAuthWitness = await this.getAuthenticator().createAuthWit(payloadHash)

    const txRequest = TxExecutionRequest.from({
      firstCallArgsHash: entrypointHashedArgs.hash,
      origin: this.getAddress(),
      functionSelector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
      txContext: new TxContext(this.getChainId(), this.getVersion(), gasSettings),
      argsOfCalls: [...appEncodedCalls.hashedArguments, entrypointHashedArgs, ...extraHashedArgs],
      authWitnesses: [...authWitnesses, combinedPayloadAuthWitness],
      capsules,
      salt: Fr.random(),
    })

    return txRequest
  }

  // Expose protected methods for test helper
  getAuthenticator(): ObsidionAuthenticatorInterface {
    return (this as any).authenticator
  }

  getAddress(): AztecAddress {
    return (this as any).address
  }

  getChainId(): number {
    return (this as any).chainId
  }

  getVersion(): number {
    return (this as any).version
  }

  getEntrypointAbiWithIntent(entrypointType: string) {
    return (this as any).getEntrypointWithIntentAbi(entrypointType)
  }
}

describe("Assertion coverage (non-lazy)", () => {
  // Isolated test state for this suite
  let localWallet: ObsidionWalletTest
  let localContractService: ContractService
  let localFeePaymentMethod: SponsoredFeePaymentMethod
  let localDeployer: BaseAccount
  let localDeployOption: DeployOptions

  // Service + modules
  let localEcdsaK256Service: EcdsaK256AuthenticatorService
  let moduleA: EcdsaK256ModuleContract // original module (for account creation / lazy salt)
  let moduleB: EcdsaK256ModuleContract // second module (for non-lazy mode)

  // Authenticators
  let authA: ObsidionAuthenticatorInterface // original authenticator
  let authB: ObsidionAuthenticatorInterface // second authenticator (non-lazy)

  // Account & token
  let localAccount: ObsidionAccount
  let localSecretKey: Fr
  let localSalt: Salt
  let localTokenContract: TokenContract

  beforeAll(async () => {
    // 1. Use setupTest to get common test infrastructure
    const { wallet, accounts, contractService, feePaymentMethod, deployOptions } = await setupTest(
      false,
    ) // false = disable simulated simulations for entrypoint testing

    localWallet = wallet
    localContractService = contractService
    localFeePaymentMethod = feePaymentMethod
    localDeployer = accounts[0]
    localDeployOption = { ...deployOptions, skipInstancePublication: false }

    // 2. Create ECDSA K256 service and register
    localEcdsaK256Service = createEcdsaK256AuthenticatorService(localWallet, localDeployer)
    localWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, localEcdsaK256Service)

    // 3. Deploy moduleA (original)
    moduleA = (await localEcdsaK256Service.deployModule(localDeployOption))!
    console.log("[AssertionCoverage] moduleA:", moduleA.address.toString())

    // 4. Create authA (original authenticator)
    authA = (await localEcdsaK256Service.createAuthenticator("0", ""))!
    localSalt = await authA.getSalt()
    localSecretKey = Fr.random()

    // 5. Create obsidion account using authA (lazy mode)
    localAccount = await localWallet.createObsidionAccount(localSecretKey, authA)
    console.log("[AssertionCoverage] account:", localAccount.getAddress().toString())

    // 6. Deploy moduleB (second module for non-lazy)
    moduleB = (await localEcdsaK256Service.deployModule(localDeployOption))!
    console.log("[AssertionCoverage] moduleB:", moduleB.address.toString())

    // 7. Create authB (second authenticator pointing to moduleB)
    authB = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    // 8. Switch to non-lazy mode (deploys account, enables moduleB, installs pubkey)
    await localAccount.switchAuthenticator(authB, {
      from: localAccount.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
    })
    console.log("[AssertionCoverage] Switched to non-lazy mode with moduleB")

    // 9. Deploy token funded to account
    const { contract: _tokenContract } = await deployToken(
      localWallet,
      localDeployer.getAddress(),
      localAccount.getAddress(),
      BigInt(100e18),
      undefined,
      "TestToken",
      "TST",
      18n,
      localDeployOption,
    )
    localTokenContract = _tokenContract as TokenContract
    console.log("[AssertionCoverage] Token deployed:", localTokenContract.address.toString())
  }, TIMEOUT)

  // -------------------------------------------------------------------------
  // Access control tests
  // -------------------------------------------------------------------------

  it("should fail with 'only obsidion account can enable authenticator' when called by deployer", async () => {
    const obsidionAccountContract = await getObsidionAccountContract(
      localWallet,
      localAccount,
      localContractService,
    )

    // Call enable_authenticator from deployer (not the account itself)
    await expect(
      obsidionAccountContract.methods
        .enable_authenticator(moduleB.address)
        .send({
          from: localDeployer.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/only self can enable authenticator/)
  })

  it("should fail with 'only obsidion account can disable authenticator' when called by deployer", async () => {
    const obsidionAccountContract = await getObsidionAccountContract(
      localWallet,
      localAccount,
      localContractService,
    )

    // Call disable_authenticator from deployer (not the account itself)
    // After the refactor, disable_authenticator is a private method with only_self modifier
    // Calling from deployer should fail with "only obsidion account can disable authenticator"
    await expect(
      obsidionAccountContract.methods
        .disable_authenticator(moduleB.address)
        .send({
          from: localDeployer.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/only self can disable authenticator/)
  })

  // NOTE: reenable_authenticator was removed in the private control-plane refactor
  // Disabling an authenticator is now permanent (note is nullified, cannot be un-nullified)

  // -------------------------------------------------------------------------
  // ECDSA Module install index check
  // -------------------------------------------------------------------------

  it("should fail with 'pubkey index has to be greater than LAZY_VALIDATION_PUBKEY_INDEX' when installing at index 0", async () => {
    // Get pubkeys from authB
    const pubkeys = await authB.getPubkeys()
    const pubkeyX = pubkeys.subarray(0, 32)
    const pubkeyY = pubkeys.subarray(32, 64)

    // Convert to bigint arrays
    const xArray = Array.from(pubkeyX).map((b) => BigInt(b))
    const yArray = Array.from(pubkeyY).map((b) => BigInt(b))

    // Get moduleB contract instance
    const moduleBContract = await localContractService.getContract(
      DEFAULT_CONTRACTS.ecdsaK256Module,
      localWallet,
    )

    // Try to install at pubkey index 0 (reserved for lazy validation)
    await expect(
      moduleBContract.methods
        .install(xArray, yArray, 0n)
        .send({
          from: localAccount.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/pubkey index has to be greater than LAZY_VALIDATION_PUBKEY_INDEX/)
  })

  // -------------------------------------------------------------------------
  // authenticator is disabled (note nullified)
  // -------------------------------------------------------------------------

  it("should fail when using a disabled authenticator in non-lazy mode", async () => {
    // First, create a fresh account for this test to avoid state pollution
    const freshAuthA = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    const freshSecretKey = Fr.random()

    const freshAccount = await localWallet.createObsidionAccount(freshSecretKey, freshAuthA)

    // Deploy a new moduleC for this test
    const moduleC = (await localEcdsaK256Service.deployModule(localDeployOption))!

    // Create authenticator for moduleC
    const authC = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    // Switch to non-lazy mode (deploys account, enables moduleC, installs pubkey)
    await freshAccount.switchAuthenticator(authC, {
      from: freshAccount.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
    })

    // Mint tokens to the fresh account
    await mintTokensToPrivate(
      localTokenContract,
      localWallet,
      freshAccount.getAddress(),
      BigInt(10e18),
      {
        from: localDeployer.getAddress(),
        fee: { paymentMethod: localFeePaymentMethod },
      },
    )

    // Now disable moduleC on the account (nullifies the enabled_authenticators note)
    const obsidionAccountContract = await getObsidionAccountContract(
      localWallet,
      freshAccount,
      localContractService,
    )

    await obsidionAccountContract.methods
      .disable_authenticator(moduleC.address)
      .send({
        from: freshAccount.getAddress(),
        fee: { paymentMethod: localFeePaymentMethod },
      })
      .wait()

    console.log("[AssertionCoverage] moduleC disabled (note nullified) on freshAccount")

    // Wait a bit for state to propagate
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // Now try to transact - should fail because the authenticator note was nullified
    // After the refactor, is_valid_impl checks is_authenticator_valid which reads the note
    // Since the note was nullified, get_note will fail
    // The error message varies but tx should fail
    await expect(
      localTokenContract
        .withWallet(localWallet)
        .methods.transfer_private_to_private(
          freshAccount.getAddress(),
          await AztecAddress.random(),
          1n,
          0,
        )
        .send({
          from: freshAccount.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow() // After refactor, error could be note not found or constraint failure
  })

  // -------------------------------------------------------------------------
  // requested intent_hash not found in capsule
  // -------------------------------------------------------------------------

  it("should fail with 'requested intent_hash not found in capsule' when authwit has wrong intent hash", async () => {
    // Create a fresh account for this test
    const freshAuthA = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    const freshSecretKey = Fr.random()

    const freshAccount = await localWallet.createObsidionAccount(freshSecretKey, freshAuthA)

    // Deploy a new module for this test
    const authD = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    // Switch to non-lazy mode
    await freshAccount.switchAuthenticator(authD, {
      from: freshAccount.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
    })

    // Mint tokens
    await mintTokensToPrivate(
      localTokenContract,
      localWallet,
      freshAccount.getAddress(),
      BigInt(10e18),
      {
        from: localDeployer.getAddress(),
        fee: { paymentMethod: localFeePaymentMethod },
      },
    )

    // Deploy deposit contract
    const depositContract = await deployDepositContract(
      localWallet,
      freshAccount.getAddress(),
      localFeePaymentMethod,
    )

    // The actual nonce that deposit_private will use
    const nonceActual = Fr.random()

    // A WRONG nonce for the authwit
    const nonceWrong = Fr.random()

    // Build the deposit call with the actual nonce
    const depositCall = depositContract
      .withWallet(localWallet)
      .methods.deposit_private(
        freshAccount.getAddress(),
        BigInt(1e18),
        nonceActual,
        localTokenContract.address,
      )

    // Compute the WRONG request hash (with wrong nonce)
    const requestHashWrong = await computeAuthWitMessageHash(
      {
        caller: depositContract.address,
        action: localTokenContract.methods.transfer_private_to_private(
          freshAccount.getAddress(),
          depositContract.address,
          BigInt(1e18),
          nonceWrong, // WRONG nonce
        ),
      },
      {
        chainId: freshAccount.getChainId(),
        version: freshAccount.getVersion(),
      },
    )

    // Send the deposit with the WRONG authwit
    await expect(
      depositCall
        .send({
          from: freshAccount.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
          authWitnesses: [new AuthWitness(requestHashWrong, [])],
        })
        .wait(),
    ).rejects.toThrow(/requested intent_hash not found in capsule/)
  })

  it("should fail with 'requested intent_hash not found in capsule' when capsule has wrong intent hashes (direct manipulation)", async () => {
    // This test manipulates the capsule directly via a tampered entrypoint
    // It demonstrates the inverse scenario:
    // - Signature is valid (signed over CORRECT intent hashes)
    // - But capsule contains WRONG intent hashes
    // This proves the assertion guards against capsule tampering, not just authwit mistakes

    // Create a fresh account for this test
    const freshAuthA = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    const freshSecretKey = Fr.random()

    const freshAccount = await localWallet.createObsidionAccount(freshSecretKey, freshAuthA)

    // Deploy a new module for this test
    const authTampered = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    // Switch to non-lazy mode
    await freshAccount.switchAuthenticator(authTampered, {
      from: freshAccount.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
    })

    // Mint tokens
    await mintTokensToPrivate(
      localTokenContract,
      localWallet,
      freshAccount.getAddress(),
      BigInt(10e18),
      {
        from: localDeployer.getAddress(),
        fee: { paymentMethod: localFeePaymentMethod },
      },
    )

    // Deploy deposit contract
    const depositContract2 = await deployDepositContract(
      localWallet,
      freshAccount.getAddress(),
      localFeePaymentMethod,
    )

    // The actual nonce that deposit_private will use
    const nonceActual = Fr.random()

    // Compute the CORRECT request hash (matching the actual action)
    const correctRequestHash = await computeAuthWitMessageHash(
      {
        caller: depositContract2.address,
        action: localTokenContract.methods.transfer_private_to_private(
          freshAccount.getAddress(),
          depositContract2.address,
          BigInt(1e18),
          nonceActual,
        ),
      },
      {
        chainId: freshAccount.getChainId(),
        version: freshAccount.getVersion(),
      },
    )

    // Create a tampered entrypoint that will inject WRONG intent hashes into the capsule
    const tamperedEntrypoint = new TamperedCapsuleEntrypoint(
      freshAccount.getAddress(),
      authTampered,
      Number(freshAccount.getChainId().toBigInt()),
      Number(freshAccount.getVersion().toBigInt()),
    )

    // Set wrong intent hashes - completely random values that won't match
    tamperedEntrypoint.setTamperedIntentHashes([Fr.random(), Fr.random(), Fr.random(), Fr.random()])

    // Build the deposit call
    const depositCall2 = depositContract2
      .withWallet(localWallet)
      .methods.deposit_private(
        freshAccount.getAddress(),
        BigInt(1e18),
        nonceActual,
        localTokenContract.address,
      )

    // Get the execution payload
    const execPayload = await depositCall2.request()
    execPayload.authWitnesses = [new AuthWitness(correctRequestHash, [])]

    // Use the tampered entrypoint to create the tx request with wrong capsule data
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await localWallet.node.getCurrentBaseFees(),
    })
    const txRequest = await tamperedEntrypoint.createTxExecutionRequest(execPayload, gasSettings, {
      cancellable: false,
      feePaymentMethodOptions: 0, // EXTERNAL fee payment
    })

    // Prove and send the tampered tx request directly via PXE and Node
    // The error should occur during proving since the capsule mismatch happens during simulation
    await expect(
      localWallet.pxe.proveTx(txRequest).then(async (provenTx) => {
        const tx = await provenTx.toTx()
        return localWallet.node.sendTx(tx)
      }),
    ).rejects.toThrow(/requested intent_hash not found in capsule/)
  })

  // -------------------------------------------------------------------------
  // public key is nullified (uninstalled) - non-lazy mode
  // -------------------------------------------------------------------------

  // After the private control-plane refactor, pubkey revocation is done by nullifying the
  // private note via uninstall(). When using validate() in non-lazy mode, get_note() will
  // fail if the note was nullified.
  //
  // NOTE: In lazy mode, pubkey at index 0 is NOT stored in the module's storage - it's
  // provided via witness. So we can't nullify the "lazy pubkey" via uninstall().
  // This test focuses on non-lazy mode where pubkeys ARE stored in storage.
  //
  // TODO: This test is complex because forcing the wallet to use a specific pubkey_index
  // (the nullified one) requires low-level manipulation that doesn't fully propagate
  // through the wallet's auth witness creation flow. The core uninstall functionality
  // is verified in "E2E obsidion account tests - uninstall pubkey and disable authenticator".
  it("should fail when trying non-lazy mode after uninstalling (nullifying) a pubkey", async () => {
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("should fail when trying non-lazy mode after uninstalling (nullifying) a pubkey")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")

    // Deploy a dedicated module for this test
    const moduleE = (await localEcdsaK256Service.deployModule(localDeployOption))!

    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("Create original authenticator pointing to moduleE (will be used for lazy mode)")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")

    // Create original authenticator pointing to moduleE (will be used for lazy mode)
    const originalAuthE = (await localEcdsaK256Service.createAuthenticator("0", ""))!
    const freshSecretKey = Fr.random()

    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("Create account with originalAuthE (lazy mode)")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")

    // Create account with originalAuthE (lazy mode)
    const freshAccount = await localWallet.createObsidionAccount(freshSecretKey, originalAuthE)

    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("Create second authenticator pointing to moduleE (will be used for non-lazy mode)")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")
    // Create a SECOND authenticator with DIFFERENT signing key but pointing to SAME moduleE
    // This will have a different salt, so switching to it will be non-lazy mode
    const secondAuthE = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log(
      "Switch to non-lazy mode (deploys account, enables moduleE, installs pubkey at index 1)",
    )
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")
    // Switch to non-lazy mode (deploys account, enables moduleE, installs pubkey at index 1)
    await freshAccount.switchAuthenticator(secondAuthE, {
      from: freshAccount.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
    })

    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("Checking if secondAuthE is installed at index 1")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")
    const pubkeys2 = await secondAuthE.getPubkeys()
    const pubkeyX2 = pubkeys2.subarray(0, 32)
    const pubkeyY2 = pubkeys2.subarray(32, 64)
    const index1 = await localEcdsaK256Service.getPubkeyIndex(
      freshAccount.getAddress(),
      pubkeyX2,
      pubkeyY2,
    )

    expect(index1).toBe(1n)

    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("Mint tokens to freshAccount")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")
    // Mint tokens
    await mintTokensToPrivate(
      localTokenContract,
      localWallet,
      freshAccount.getAddress(),
      BigInt(10e18),
      {
        from: localDeployer.getAddress(),
        fee: { paymentMethod: localFeePaymentMethod },
      },
    )

    // Create a THIRD authenticator to have another key installed
    const thirdAuthE = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    // Install third authenticator's key at index 2
    await freshAccount.switchAuthenticator(thirdAuthE, {
      from: freshAccount.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
    })

    // TODO: make sure pubkey is installed at index 2 using localEcdsaK256Service.getPubkeyIndex
    console.log("[AssertionCoverage] Checking if thirdAuthE is installed at index 2")
    const pubkeys3 = await thirdAuthE.getPubkeys()
    const pubkeyX3 = pubkeys3.subarray(0, 32)
    const pubkeyY3 = pubkeys3.subarray(32, 64)
    const index2 = await localEcdsaK256Service.getPubkeyIndex(
      freshAccount.getAddress(),
      pubkeyX3,
      pubkeyY3,
    )

    expect(index2).toBe(2n)

    console.log("[AssertionCoverage] Installed thirdAuthE at index 2")

    // Call uninstall(1) on moduleE to nullify the pubkey at index 1 (secondAuthE)
    // We can do this because we now have pubkey at index 2 installed
    // NOTE: Use moduleE directly (the deployed contract), NOT DEFAULT_CONTRACTS which would
    // return a different module instance!
    await moduleE.methods
      .uninstall(1n)
      .send({
        from: freshAccount.getAddress(),
        fee: { paymentMethod: localFeePaymentMethod },
      })
      .wait()

    console.log("[AssertionCoverage] Nullified pubkey at index 1 on moduleE (via uninstall)")

    // Wait for state to propagate
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // TODO: make sure pubkey is nullified at index 1 using localEcdsaK256Service.isUninstalled

    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("Checking if pubkey installed at index 1 is still accessible, returning 1n")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")
    const index1_re = await localEcdsaK256Service.getPubkeyIndex(
      freshAccount.getAddress(),
      pubkeyX2,
      pubkeyY2,
    )

    expect(index1_re).toBe(1n)

    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("Checking if pubkey is uninstalled at index 1")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")

    const isUninstalled = await localEcdsaK256Service.isUninstalled(freshAccount.getAddress(), 1n)

    expect(isUninstalled).toBe(true)

    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("Switch to secondAuthE (non-lazy mode)")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")

    await freshAccount.switchAuthenticator(secondAuthE, {
      from: freshAccount.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
    })

    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log(
      "Try to transact using secondAuthE - should fail because validate() will call get_note() on the nullified pubkey note at index 1, which will fail",
    )
    console.log("//////////////////////////////////////////////////////////////")
    console.log("//////////////////////////////////////////////////////////////")
    console.log("")
    // Try to transact using secondAuthE - should fail because validate() will call
    // get_note() on the nullified pubkey note at index 1, which will fail

    await expect(
      localTokenContract
        .withWallet(localWallet)
        .methods.transfer_private_to_private(
          freshAccount.getAddress(),
          await AztecAddress.random(),
          1n,
          0,
        )
        .send({
          from: freshAccount.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/Assertion failed: Failed to get a note/)
  })

  // -------------------------------------------------------------------------
  // assert(is_valid_impl(...)) - invalid signature in non-lazy mode
  // -------------------------------------------------------------------------

  // Tests the assertion at account_actions.nr:105 "assert(is_valid_impl(...))"
  // When signature is invalid, the constraint fails with "Cannot satisfy constraint 'is_valid_impl(...)'"
  it("should fail with 'Cannot satisfy constraint' when signature is invalid in non-lazy mode", async () => {
    // Create a fresh account for this test
    const freshAuthA = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    const freshSecretKey = Fr.random()

    const freshAccount = await localWallet.createObsidionAccount(freshSecretKey, freshAuthA)

    // Deploy a new module for this test
    const moduleF = (await localEcdsaK256Service.deployModule(localDeployOption))!

    // Create a LEGITIMATE authenticator first to set up the account
    const authF = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    // Switch to non-lazy mode (installs pubkey at index 1)
    await freshAccount.switchAuthenticator(authF, {
      from: freshAccount.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
    })

    // Mint tokens
    await mintTokensToPrivate(
      localTokenContract,
      localWallet,
      freshAccount.getAddress(),
      BigInt(10e18),
      {
        from: localDeployer.getAddress(),
        fee: { paymentMethod: localFeePaymentMethod },
      },
    )

    // Now create a tampered authenticator with the SAME key (so the pubkey matches)
    const tamperedAuth = new TamperedEcdsaKAuthenticator(moduleF.address, authF.getAuthKey())
    tamperedAuth.setTampering("invalid_signature")

    // Switch to the tampered authenticator (no setup tx needed since pubkey is already installed)
    await freshAccount.switchAuthenticator(tamperedAuth, {
      from: freshAccount.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
    })

    // Now try to transact - should fail because signature is invalid
    // The error message is "Cannot satisfy constraint 'is_valid_impl(...)'"
    await expect(
      localTokenContract
        .withWallet(localWallet)
        .methods.transfer_private_to_private(
          freshAccount.getAddress(),
          await AztecAddress.random(),
          1n,
          0,
        )
        .send({
          from: freshAccount.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/Cannot satisfy constraint/)
  })
})
