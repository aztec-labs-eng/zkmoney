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
} from "../../src/obsidion"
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

describe("E2E obsidion account tests of non-lazy mode with a new authenticator", () => {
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
