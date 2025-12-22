import { beforeAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/foundation/fields"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { BaseAccount, Salt } from "@aztec/aztec.js/account"
import { TxStatus } from "@aztec/aztec.js/tx"
import { DeployOptions, toSendOptions } from "@aztec/aztec.js/contracts"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { mergeExecutionPayloads } from "@aztec/entrypoints/payload"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { PXE } from "@aztec/pxe/server"
import {
  ObsidionAccountContractClass,
  ObsidionAccountWithSecretKey,
  ObsidionAuthenticatorInterface,
  ObsidionWallet,
  EcdsaKAuthenticator,
  ObsidionAccountEntrypoint,
} from "../../src/obsidion"
import { SIGNATURE_INDEX } from "../../src/obsidion/authenticators/ObsidionAuthenticatorBase.js"
import { CAPSULE_SLOT } from "../../src/utils/constants.js"
import { Capsule, HashedValues, TxContext, TxExecutionRequest } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { EncodedAppEntrypointCalls } from "@aztec/entrypoints/encoding"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto"
import { GeneratorIndex } from "@aztec/constants"
import { encodeArguments, FunctionSelector } from "@aztec/stdlib/abi"
import { ContractService, DEFAULT_CONTRACTS } from "../../src/services/contractService"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/EcdsaK256AuthenticatorService.js"
import {
  EcdsaK256ModuleContract,
  TokenContract,
  DepositContract,
  ObsidionAccountContract,
} from "../../src/artifacts/index.js"
import {
  SANDBOX_URL,
  TIMEOUT,
  deployToken,
  getContractService,
  mintTokensToPrivate,
  profile,
  shouldProfile,
} from "../../test/utils/index.js"
import { getSponsoredFeePaymentMethod } from "../../src"
import { AUTH_TYPE } from "../../src/utils/types.js"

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

let obsidionWallet: ObsidionWallet
let obsidionAccount: ObsidionAccountWithSecretKey

let secretKey: Fr
let salt: Salt
let ecdsaSigningKey: Buffer
let secondEcdsaSigningKey: Buffer

describe.skip("E2E obsidion account tests of non-lazy mode with a new authenticator", () => {
  beforeAll(async () => {
    node = createAztecNodeClient(SANDBOX_URL)

    obsidionWallet = await ObsidionWallet.create(node)
    const accountData = (await getInitialTestAccountsData())[0]
    const prefundedAccount = await obsidionWallet.createSchnorrAccount(
      accountData.secret,
      accountData.salt,
    )

    deployer = await prefundedAccount.getAccount()

    console.log("deployer address: ", deployer.getAddress().toString())

    contractService = await getContractService(obsidionWallet)

    pxe = obsidionWallet.pxe

    const deployerContractMetadata = await pxe.getContractMetadata(prefundedAccount.address)
    console.log("deployerContractMetadata: ", deployerContractMetadata)

    // Create ECDSA K256 service and register with wallet
    ecdsaK256Service = createEcdsaK256AuthenticatorService(obsidionWallet, deployer)
    obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

    feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)
    deployOption = {
      from: deployer.getAddress(),
      fee: { paymentMethod: feePaymentMethod },
      skipInstancePublication: false,
    }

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
    it("lazy-deploy obsidion account", async () => {
      // Create authenticator via service (generates signing key automatically)
      ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)
      ecdsaSigningKey = ecdsaAuthWitnessProvider.getAuthKey()

      // salt = hash( authmod + signing pubkeys )
      salt = await ecdsaAuthWitnessProvider.getSalt()

      // create a new secret key
      secretKey = Fr.random()
      console.log("secretKey: ", secretKey.toString())

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
        { salt },
      )

      const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
      console.log("contractMetadata after creation: ", contractMetadata)
      expect(contractMetadata.isContractPublished).toBe(false)
      expect(contractMetadata.isContractInitialized).toBe(false)
    })

    // Note: this is needed to reduce the number of call in the following test where setup needs
    // 1. fee, 2. instance deploy, 3. enable authenticator, 4. install pubkey.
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

    it("enable a new authenticator with new signing key", async () => {
      // Deploy second module via service
      console.log("deploying second ecdsa authenticator contract via service...")
      secondEcdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )

      // Create authenticator (service now points to second module after deployModule)
      secondEcdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)
      secondEcdsaSigningKey = secondEcdsaAuthWitnessProvider.getAuthKey()

      await obsidionAccount.switchAuthenticator(secondEcdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })
      console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())

      const pubkeys = await secondEcdsaAuthWitnessProvider.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

      const contractInstance = await node.getContract(obsidionAccount.getAddress())
      console.log("contractInstance id: ", contractInstance?.currentContractClassId.toString())
      expect(contractInstance).toBeDefined()

      const isAuthenticatorValid = await obsidionAccount.isAuthenticatorValid(
        secondEcdsaAuthenticatorContract.address,
      )
      console.log("isAuthenticatorValid: ", isAuthenticatorValid)
      expect(isAuthenticatorValid).toBe(true)

      expect(
        await arePubkeysEqual(secondEcdsaAuthenticatorContract, obsidionAccount, {
          x: Array.from(new Uint8Array(pubkeyX)).map((x) => BigInt(x)),
          y: Array.from(new Uint8Array(pubkeyY)).map((x) => BigInt(x)),
        }),
      ).toBe(true)
    })

    // it("publicly publish token class", async () => {
    //   const tokenArtifact = await getTokenArtifact()
    //   const publicClass = await TokenContract.deploy(
    //     obsidionWallet,
    //     tokenArtifact,
    //     "DAI",
    //     "DAI",
    //     18n,
    //     deployer.getAddress(),
    //     deployer.getAddress(),
    //   )
    //     .send({
    //       from: deployer.getAddress(),
    //       fee: { paymentMethod: feePaymentMethod },
    //     })
    //     .wait()
    //   console.log("publicClass: ", publicClass)
    // })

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
      const pre_artifact = await import(
        "../../src/artifacts/target/deposit/deposit_contract-Deposit.json"
      )
      console.log("pre_artifact obtained")
      const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)
      console.log("artifact: ", artifact.name)

      const depositContract = (
        await DepositContract.deploy(obsidionWallet, artifact)
          .send({
            from: obsidionAccount.getAddress(),
            fee: { paymentMethod: feePaymentMethod },
          })
          .wait()
      ).contract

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

  describe("E2E obsidion account tests of non-lazy mode with a new signing keys", () => {
    it("lazy-deploy obsidion account", async () => {
      // Deploy a new module for this test suite via service
      ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
        ecdsaK256Service,
        deployOption,
      )

      // Create authenticator via service (generates signing key automatically)
      ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)
      ecdsaSigningKey = ecdsaAuthWitnessProvider.getAuthKey()

      // salt = hash( authmod + signing pubkeys )
      salt = await ecdsaAuthWitnessProvider.getSalt()

      // create a new secret key
      secretKey = Fr.random()
      console.log("secretKey: ", secretKey.toString())

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
        { salt },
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

      const contractInstance = await node.getContract(obsidionAccount.getAddress())
      console.log("contractInstance id: ", contractInstance?.currentContractClassId.toString())
      expect(contractInstance).toBeDefined()

      const isAuthenticatorValid = await obsidionAccount.isAuthenticatorValid(
        ecdsaAuthenticatorContract.address,
      )
      console.log("isAuthenticatorValid: ", isAuthenticatorValid)
      expect(isAuthenticatorValid).toBe(true)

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
      ecdsaSigningKey = ecdsaAuthWitnessProvider.getAuthKey()

      salt = await ecdsaAuthWitnessProvider.getSalt()
      secretKey = Fr.random()

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
        { salt },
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
        ecdsaAuthWitnessProvider,
        secretKey,
        salt,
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

      const isValid = await obsidionAccount.isAuthenticatorValid(
        secondEcdsaAuthenticatorContract.address,
      )
      expect(isValid).toBe(true)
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
      ecdsaSigningKey = ecdsaAuthWitnessProvider.getAuthKey()

      salt = await ecdsaAuthWitnessProvider.getSalt()
      secretKey = Fr.random()

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
        { salt },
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
        ecdsaAuthWitnessProvider,
        secretKey,
        salt,
      )

      const obsidionAccountArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionAccount,
      )
      const obsidionAccountContract = await ObsidionAccountContract.at(
        obsidionAccount.getAddress(),
        obsidionAccountArtifact,
        obsidionWallet,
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
      ecdsaSigningKey = ecdsaAuthWitnessProvider.getAuthKey()

      salt = await ecdsaAuthWitnessProvider.getSalt()
      secretKey = Fr.random()

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
        { salt },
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
      secondEcdsaSigningKey = secondEcdsaAuthWitnessProvider.getAuthKey()

      // This will automatically: deploy account, enable authenticator, install pubkey
      await obsidionAccount.switchAuthenticator(secondEcdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

      // Verify account is deployed
      const contractInstance = await node.getContract(obsidionAccount.getAddress())
      expect(contractInstance).toBeDefined()
      console.log("Account deployed!")

      // Verify second authenticator is valid
      const isValid = await obsidionAccount.isAuthenticatorValid(
        secondEcdsaAuthenticatorContract.address,
      )
      console.log("Second authenticator valid:", isValid)
      expect(isValid).toBe(true)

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

      const obsidionAccountArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionAccount,
      )
      const obsidionAccountContract = await ObsidionAccountContract.at(
        obsidionAccount.getAddress(),
        obsidionAccountArtifact,
        obsidionWallet,
      )

      // Disable the second authenticator
      const tx = await obsidionAccountContract.methods
        .disable_authenticator(secondEcdsaAuthenticatorContract.address)
        .send({
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait()

      expect(tx.status).toBe(TxStatus.SUCCESS)
      console.log("Second authenticator disabled!")

      // Wait for tx to be mined
      await new Promise((resolve) => setTimeout(resolve, 2000))

      // Verify second authenticator is no longer valid
      const isValid = await obsidionAccount.isAuthenticatorValid(
        secondEcdsaAuthenticatorContract.address,
      )
      console.log("Second authenticator valid after disable:", isValid)
      expect(isValid).toBe(false)

      // Also check is_authenticator_disabled returns true
      const isDisabled = await obsidionAccountContract.methods
        .is_authenticator_disabled(secondEcdsaAuthenticatorContract.address)
        .simulate({ from: obsidionAccount.getAddress() })
      console.log("is_authenticator_disabled:", isDisabled)
      expect(isDisabled).toBe(true)
    })
  })
})

/**
 * Compares two public keys by their x and y coordinates.
 * @param pubkey1 - The first public key with x and y as arrays of 32 BigInts.
 * @param pubkey2 - The second public key with x and y as arrays of 32 BigInts.
 * @returns boolean - Returns true if both public keys are equal, otherwise false.
 */
async function arePubkeysEqual(
  authenticatorContract: EcdsaK256ModuleContract,
  obsidionAccount: ObsidionAccountWithSecretKey,
  pubkey1: { x: bigint[]; y: bigint[] },
): Promise<boolean> {
  const pubkey2 = await authenticatorContract.methods
    .get_pubkey_note(obsidionAccount.getAddress(), 1n)
    .simulate({ from: obsidionAccount.getAddress() })

  if (pubkey1.x.length !== 32 || pubkey1.y.length !== 32) {
    throw new Error("pubkey1 has invalid length")
  }

  if (pubkey2.x.length !== 32 || pubkey2.y.length !== 32) {
    throw new Error("pubkey2 has invalid length")
  }

  for (let i = 0; i < 32; i++) {
    if (pubkey1.x[i] !== pubkey2.x[i] || pubkey1.y[i] !== pubkey2.y[i]) {
      return false
    }
  }

  return true
}

async function deployAccountWithFeePayload(
  wallet: ObsidionWallet,
  account: BaseAccount,
  ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface,
  secretKey: Fr,
  salt: Salt,
) {
  // Use getDeployPayloadPromise to explicitly deploy the account
  const contractClass = await ObsidionAccountContractClass.create(
    ecdsaAuthWitnessProvider,
    secretKey,
  )
  const deployPayload = await obsidionWallet.getDeployPayloadPromise(secretKey, salt, contractClass)

  if (!deployPayload) throw new Error("Deploy payload is undefined")
  console.log(
    "Deploy payload calls:",
    deployPayload.calls.map((c) => c.name),
  )

  const feeExecutionPayload = feePaymentMethod ? await feePaymentMethod.getExecutionPayload() : null

  const finalPayload = feeExecutionPayload
    ? mergeExecutionPayloads([feeExecutionPayload, deployPayload])
    : deployPayload

  const txHash = await wallet.sendTx(
    finalPayload,
    await toSendOptions({
      from: account.getAddress(),
      fee: { paymentMethod: feePaymentMethod },
    }),
  )
  console.log("Deploy tx hash:", txHash.toString())

  // Wait a bit for the transaction to be mined
  await new Promise((resolve) => setTimeout(resolve, 2000))

  // Verify account is now deployed
  const contractInstance = await node.getContract(account.getAddress())
  expect(contractInstance).toBeDefined()
  console.log("Account deployed!")
}

async function deployEcdsaAuthenticatorContract(
  ecdsaK256Service: EcdsaK256AuthenticatorService,
  deployOptions: DeployOptions,
) {
  const contract = await ecdsaK256Service.deployModule(deployOptions)
  if (!contract) {
    throw new Error("Failed to deploy ECDSA K256 module")
  }
  return contract
}

async function createAuthenticator(ecdsaK256Service: EcdsaK256AuthenticatorService) {
  const authenticator = await ecdsaK256Service.createAuthenticator("0", "")
  if (!authenticator) {
    throw new Error("Failed to create authenticator")
  }
  return authenticator
}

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
  let localNode: AztecNode
  let localWallet: ObsidionWallet
  let localPxe: PXE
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
  let localAccount: ObsidionAccountWithSecretKey
  let localSecretKey: Fr
  let localSalt: Salt
  let localTokenContract: TokenContract

  beforeAll(async () => {
    // 1. Create wallet and deployer
    localNode = createAztecNodeClient(SANDBOX_URL)
    localWallet = await ObsidionWallet.create(localNode)
    const accountData = (await getInitialTestAccountsData())[0]
    const prefundedAccount = await localWallet.createSchnorrAccount(
      accountData.secret,
      accountData.salt,
    )
    localDeployer = await prefundedAccount.getAccount()

    localContractService = await getContractService(localWallet)
    localPxe = localWallet.pxe

    // 2. Create ECDSA K256 service and register
    localEcdsaK256Service = createEcdsaK256AuthenticatorService(localWallet, localDeployer)
    localWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, localEcdsaK256Service)

    localFeePaymentMethod = await getSponsoredFeePaymentMethod(localPxe)
    localDeployOption = {
      from: localDeployer.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
      skipInstancePublication: false,
    }

    // 3. Deploy moduleA (original)
    moduleA = (await localEcdsaK256Service.deployModule(localDeployOption))!
    console.log("[AssertionCoverage] moduleA:", moduleA.address.toString())

    // 4. Create authA (original authenticator)
    authA = (await localEcdsaK256Service.createAuthenticator("0", ""))!
    localSalt = await authA.getSalt()
    localSecretKey = Fr.random()

    // 5. Create obsidion account using authA (lazy mode)
    localAccount = await localWallet.createObsidionAccount(localSecretKey, authA, {
      salt: localSalt,
    })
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
      {
        from: localDeployer.getAddress(),
        fee: { paymentMethod: localFeePaymentMethod },
      },
    )
    localTokenContract = _tokenContract as TokenContract
    console.log("[AssertionCoverage] Token deployed:", localTokenContract.address.toString())
  }, TIMEOUT)

  // -------------------------------------------------------------------------
  // Access control tests
  // -------------------------------------------------------------------------

  it("should fail with 'only obsidion account can enable authenticator' when called by deployer", async () => {
    const obsidionAccountArtifact = await localContractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionAccount,
    )
    const obsidionAccountContract = await ObsidionAccountContract.at(
      localAccount.getAddress(),
      obsidionAccountArtifact,
      localWallet,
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
    ).rejects.toThrow(/only obsidion account can enable authenticator/)
  })

  it("should fail with 'only obsidion account can disable authenticator' when called by deployer", async () => {
    const obsidionAccountArtifact = await localContractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionAccount,
    )
    const obsidionAccountContract = await ObsidionAccountContract.at(
      localAccount.getAddress(),
      obsidionAccountArtifact,
      localWallet,
    )

    // Call disable_authenticator from deployer (not the account itself)
    // NOTE: Aztec doesn't expose the exact revert reason during public execution, so we check for app_logic_reverted
    // It's supposed to throw "only obsidion account can disable authenticator"
    await expect(
      obsidionAccountContract.methods
        .disable_authenticator(moduleB.address)
        .send({
          from: localDeployer.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/app_logic_reverted/)
  })

  it("should fail with 'only obsidion account can reenable authenticator' when called by deployer", async () => {
    const obsidionAccountArtifact = await localContractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionAccount,
    )
    const obsidionAccountContract = await ObsidionAccountContract.at(
      localAccount.getAddress(),
      obsidionAccountArtifact,
      localWallet,
    )

    // Call reenable_authenticator from deployer (not the account itself)
    // NOTE: Aztec doesn't expose the exact revert reason during public execution, so we check for app_logic_reverted
    // It's supposed to throw "only obsidion account can reenable authenticator"
    await expect(
      obsidionAccountContract.methods
        .reenable_authenticator(0n)
        .send({
          from: localDeployer.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow(/app_logic_reverted/)
  })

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
    const moduleBContractArtifact = await localContractService.getArtifactForContract(
      DEFAULT_CONTRACTS.ecdsaK256Module,
    )
    const moduleBContract = await EcdsaK256ModuleContract.at(
      moduleB.address,
      moduleBContractArtifact,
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
  // authenticator is disabled
  // -------------------------------------------------------------------------

  it("should fail with 'authenticator is disabled' when using a disabled authenticator in non-lazy mode", async () => {
    // First, create a fresh account for this test to avoid state pollution
    const freshAuthA = (await localEcdsaK256Service.createAuthenticator("0", ""))!
    const freshSalt = await freshAuthA.getSalt()
    const freshSecretKey = Fr.random()

    const freshAccount = await localWallet.createObsidionAccount(freshSecretKey, freshAuthA, {
      salt: freshSalt,
    })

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

    // Now disable moduleC on the account
    const obsidionAccountArtifact = await localContractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionAccount,
    )
    const obsidionAccountContract = await ObsidionAccountContract.at(
      freshAccount.getAddress(),
      obsidionAccountArtifact,
      localWallet,
    )

    await obsidionAccountContract.methods
      .disable_authenticator(moduleC.address)
      .send({
        from: freshAccount.getAddress(),
        fee: { paymentMethod: localFeePaymentMethod },
      })
      .wait()

    console.log("[AssertionCoverage] moduleC disabled on freshAccount")

    // Wait a bit for state to propagate
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // Now try to transact - should fail because authenticator is disabled
    // The account is still using authC which points to moduleC
    // NOTE: Aztec doesn't expose the exact revert reason during public execution, so we check for app_logic_reverted
    // It's supposed to throw "authenticator is disabled"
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
    ).rejects.toThrow(/app_logic_reverted/)
  })

  // -------------------------------------------------------------------------
  // requested intent_hash not found in capsule
  // -------------------------------------------------------------------------

  it("should fail with 'requested intent_hash not found in capsule' when authwit has wrong intent hash", async () => {
    // Create a fresh account for this test
    const freshAuthA = (await localEcdsaK256Service.createAuthenticator("0", ""))!
    const freshSalt = await freshAuthA.getSalt()
    const freshSecretKey = Fr.random()

    const freshAccount = await localWallet.createObsidionAccount(freshSecretKey, freshAuthA, {
      salt: freshSalt,
    })

    // Deploy a new module for this test
    const moduleD = (await localEcdsaK256Service.deployModule(localDeployOption))!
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
    const pre_artifact = await import(
      "../../src/artifacts/target/deposit/deposit_contract-Deposit.json"
    )
    const depositArtifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)
    const depositContract = (
      await DepositContract.deploy(localWallet, depositArtifact)
        .send({
          from: freshAccount.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
        })
        .wait()
    ).contract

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
    const freshSalt = await freshAuthA.getSalt()
    const freshSecretKey = Fr.random()

    const freshAccount = await localWallet.createObsidionAccount(freshSecretKey, freshAuthA, {
      salt: freshSalt,
    })

    // Deploy a new module for this test
    const moduleTampered = (await localEcdsaK256Service.deployModule(localDeployOption))!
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
    const pre_artifact2 = await import(
      "../../src/artifacts/target/deposit/deposit_contract-Deposit.json"
    )
    const depositArtifact2 = loadContractArtifact(pre_artifact2 as unknown as NoirCompiledContract)
    const depositContract2 = (
      await DepositContract.deploy(localWallet, depositArtifact2)
        .send({
          from: freshAccount.getAddress(),
          fee: { paymentMethod: localFeePaymentMethod },
        })
        .wait()
    ).contract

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
  // public key is nullified
  // -------------------------------------------------------------------------

  // The assertion "public key is nullified" exists at EcdsaK256Module:164
  // Flow: switch to non-lazy mode (installs pubkey at index 1), then uninstall(0) to nullify
  // lazy mode pubkey, then try to use lazy mode again - should fail at assert_pubkey_not_nullified
  it("should fail with 'public key is nullified' when trying lazy mode after nullifying lazy pubkey", async () => {
    // Deploy a dedicated module for this test
    const moduleE = (await localEcdsaK256Service.deployModule(localDeployOption))!

    // Create original authenticator pointing to moduleE (will be used for lazy mode)
    const originalAuthE = (await localEcdsaK256Service.createAuthenticator("0", ""))!
    const freshSalt = await originalAuthE.getSalt()
    const freshSecretKey = Fr.random()

    // Create account with originalAuthE (lazy mode)
    const freshAccount = await localWallet.createObsidionAccount(freshSecretKey, originalAuthE, {
      salt: freshSalt,
    })

    // Create a SECOND authenticator with DIFFERENT signing key but pointing to SAME moduleE
    // This will have a different salt, so switching to it will be non-lazy mode
    const secondAuthE = (await localEcdsaK256Service.createAuthenticator("0", ""))!

    // Switch to non-lazy mode (deploys account, enables moduleE, installs pubkey at index 1)
    await freshAccount.switchAuthenticator(secondAuthE, {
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

    // Get moduleE contract instance
    const moduleEContractArtifact = await localContractService.getArtifactForContract(
      DEFAULT_CONTRACTS.ecdsaK256Module,
    )
    const moduleEContract = await EcdsaK256ModuleContract.at(
      moduleE.address,
      moduleEContractArtifact,
      localWallet,
    )

    // Call uninstall(0) to nullify the lazy mode pubkey at index 0
    // We can do this because we now have pubkey at index 1 installed (required by uninstall)
    await moduleEContract.methods
      .uninstall(0n)
      .send({
        from: freshAccount.getAddress(),
        fee: { paymentMethod: localFeePaymentMethod },
      })
      .wait()

    console.log("[AssertionCoverage] Nullified lazy mode pubkey at index 0 on moduleE")

    // Wait for state to propagate
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // Now switch back to originalAuthE (lazy mode with moduleE)
    // This should fail because the pubkey at index 0 is nullified
    await freshAccount.switchAuthenticator(originalAuthE, {
      from: freshAccount.getAddress(),
      fee: { paymentMethod: localFeePaymentMethod },
    })

    // Try to transact using lazy mode - should fail at assert_pubkey_not_nullified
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
    ).rejects.toThrow(/app_logic_reverted/)
    // NOTE: Aztec doesn't expose the exact revert reason during public execution, so we check for app_logic_reverted
    // It's supposed to throw "public key is nullified"
  })

  // -------------------------------------------------------------------------
  // assert(is_valid_impl(...)) - invalid signature in non-lazy mode
  // -------------------------------------------------------------------------

  // Tests the assertion at account_actions.nr:105 "assert(is_valid_impl(...))"
  // When signature is invalid, the constraint fails with "Cannot satisfy constraint 'is_valid_impl(...)'"
  it("should fail with 'Cannot satisfy constraint' when signature is invalid in non-lazy mode", async () => {
    // Create a fresh account for this test
    const freshAuthA = (await localEcdsaK256Service.createAuthenticator("0", ""))!
    const freshSalt = await freshAuthA.getSalt()
    const freshSecretKey = Fr.random()

    const freshAccount = await localWallet.createObsidionAccount(freshSecretKey, freshAuthA, {
      salt: freshSalt,
    })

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
