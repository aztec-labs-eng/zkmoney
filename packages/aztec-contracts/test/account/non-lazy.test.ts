import { beforeAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/foundation/fields"
import { TxStatus } from "@aztec/aztec.js/tx"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { BaseAccount, Salt } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { Ecdsa } from "@aztec/foundation/crypto"

import {
  EcdsaKAuthenticator,
  ObsidionAccountContractClass,
  ObsidionAccountWithSecretKey,
  ObsidionAuthenticatorInterface,
} from "../../src/obsidion"
import { ContractService, DEFAULT_CONTRACTS } from "../../src/services/contractService"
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
  getTokenArtifact,
  mintTokensToPrivate,
  profile,
  shouldProfile,
} from "../../test/utils/index.js"
import { PXE } from "@aztec/pxe/server"
import { TestWallet } from "@aztec/test-wallet/server"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { getSponsoredFeePaymentMethod, padDeploymentArgs } from "../../src"
import { toSendOptions } from "@aztec/aztec.js/contracts"
import { mergeExecutionPayloads } from "@aztec/entrypoints/payload"

// pnpm test test/account/lazy.test.ts

let pxe: PXE
let node: AztecNode
let contractService: ContractService
let feePaymentMethod: SponsoredFeePaymentMethod
let deployerWallet: TestWallet
let deployer: BaseAccount
let tokenContract: TokenContract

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
let secondNewPubKeys: { x: bigint[]; y: bigint[] }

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

    // const pre_artifact = await import(
    //   "../src/artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json"
    // )
    // @ts-ignore
    const pre_artifact = await import(
      "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"
    )
    const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)

    console.log("deploying ecdsa authenticator contract...")
    // deploy Validators
    ecdsaAuthenticatorContract = (
      await EcdsaK256ModuleContract.deploy(obsidionWallet, artifact)
        .send({
          from: deployer.getAddress(),
          skipInstancePublication: false,
        })
        .wait()
    ).contract

    const contractMetadata = await pxe.getContractMetadata(ecdsaAuthenticatorContract.address)
    console.log("contractMetadata for ecdsa authenticator contract: ", contractMetadata)

    console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())
  }, TIMEOUT)

  describe("E2E obsidion account tests of non-lazy mode with a new authenticator", () => {
    it("lazy-deploy obsidion account", async () => {
      // create a new ecdsa auth witness provider
      ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

      ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
        ecdsaAuthenticatorContract.address,
        ecdsaSigningKey,
      )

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

      feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)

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
      // deploy another ecdsa authenticator contract

      const pre_artifact = await import(
        "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"
      )
      const ecdsaAuthenticatorArtifact = loadContractArtifact(
        pre_artifact as unknown as NoirCompiledContract,
      )
      secondEcdsaAuthenticatorContract = (
        await EcdsaK256ModuleContract.deploy(obsidionWallet, ecdsaAuthenticatorArtifact)
          .send({
            from: deployer.getAddress(),
            skipInstancePublication: false,
          })
          .wait()
      ).contract

      ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

      secondEcdsaAuthWitnessProvider = new EcdsaKAuthenticator(
        secondEcdsaAuthenticatorContract.address,
        ecdsaSigningKey,
      )

      await obsidionAccount.switchAuthenticator(secondEcdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })
      console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())

      const pubkeys = await secondEcdsaAuthWitnessProvider.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

      // wait 3 secs just in case.
      await new Promise((resolve) => setTimeout(resolve, 3000))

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
      const pre_artifact = await import(
        "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"
      )
      const ecdsaAuthenticatorArtifact = loadContractArtifact(
        pre_artifact as unknown as NoirCompiledContract,
      )
      ecdsaAuthenticatorContract = (
        await EcdsaK256ModuleContract.deploy(obsidionWallet, ecdsaAuthenticatorArtifact)
          .send({
            from: deployer.getAddress(),
            skipInstancePublication: false,
          })
          .wait()
      ).contract

      // create a new ecdsa auth witness provider
      ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

      ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
        ecdsaAuthenticatorContract.address,
        ecdsaSigningKey,
      )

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

      feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)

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

    it("install a new pubkey but with same authenticator", async () => {
      const newSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

      // new authenticator instance with new signing key
      const newEcdsaAuthWitnessProvider = new EcdsaKAuthenticator(
        ecdsaAuthenticatorContract.address,
        newSigningKey,
      )

      await obsidionAccount.switchAuthenticator(newEcdsaAuthWitnessProvider, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })
      console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())

      const pubkeys = await newEcdsaAuthWitnessProvider.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

      // wait 3 secs just in case.
      await new Promise((resolve) => setTimeout(resolve, 3000))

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
      // Setup authenticators
      const pre_artifact = await import(
        "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"
      )
      const ecdsaAuthenticatorArtifact = loadContractArtifact(
        pre_artifact as unknown as NoirCompiledContract,
      )

      // Second authenticator (NOT enabled yet)
      secondEcdsaAuthenticatorContract = (
        await EcdsaK256ModuleContract.deploy(obsidionWallet, ecdsaAuthenticatorArtifact)
          .send({ from: deployer.getAddress(), skipInstancePublication: false })
          .wait()
      ).contract

      ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
        ecdsaAuthenticatorContract.address,
        ecdsaSigningKey,
      )

      salt = await ecdsaAuthWitnessProvider.getSalt()
      secretKey = Fr.random()

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
        { salt },
      )

      feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)
    })

    it("deploy account explicitly", async () => {
      console.log("deploy account explicitly")
      // Use getDeployPayloadPromise to explicitly deploy the account
      const contractClass = await ObsidionAccountContractClass.create(
        ecdsaAuthWitnessProvider,
        secretKey,
      )
      const deployPayload = await obsidionWallet.getDeployPayloadPromise(
        secretKey,
        salt,
        contractClass,
      )

      console.log("deployPayload: ", deployPayload)
      expect(deployPayload).toBeDefined()

      if (!deployPayload) throw new Error("Deploy payload is undefined")
      console.log(
        "Deploy payload calls:",
        deployPayload.calls.map((c) => c.name),
      )

      const feeExecutionPayload = feePaymentMethod
        ? await feePaymentMethod.getExecutionPayload()
        : null

      const finalPayload = feeExecutionPayload
        ? mergeExecutionPayloads([feeExecutionPayload, deployPayload])
        : deployPayload

      const txHash = await obsidionWallet.sendTx(
        finalPayload,
        await toSendOptions({
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        }),
      )
      console.log("Deploy tx hash:", txHash.toString())

      // Wait a bit for the transaction to be mined
      await new Promise((resolve) => setTimeout(resolve, 2000))

      // Verify account is now deployed
      const contractInstance = await node.getContract(obsidionAccount.getAddress())
      expect(contractInstance).toBeDefined()
      console.log("Account deployed!")
    })

    it("switch to new authenticator (should enable + install, NO deploy)", async () => {
      console.log("switch to new authenticator (should enable + install, NO deploy)")
      const newSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      secondEcdsaAuthWitnessProvider = new EcdsaKAuthenticator(
        secondEcdsaAuthenticatorContract.address,
        newSigningKey,
      )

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
      const pre_artifact = await import(
        "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"
      )
      const ecdsaAuthenticatorArtifact = loadContractArtifact(
        pre_artifact as unknown as NoirCompiledContract,
      )

      secondEcdsaAuthenticatorContract = (
        await EcdsaK256ModuleContract.deploy(obsidionWallet, ecdsaAuthenticatorArtifact)
          .send({ from: deployer.getAddress(), skipInstancePublication: false })
          .wait()
      ).contract

      ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
        ecdsaAuthenticatorContract.address,
        ecdsaSigningKey,
      )

      salt = await ecdsaAuthWitnessProvider.getSalt()
      secretKey = Fr.random()

      obsidionAccount = await obsidionWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
        { salt },
      )

      feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)
    })

    it("deploy account explicitly", async () => {
      // Use getDeployPayloadPromise to explicitly deploy the account
      const contractClass = await ObsidionAccountContractClass.create(
        ecdsaAuthWitnessProvider,
        secretKey,
      )
      const deployPayload = await obsidionWallet.getDeployPayloadPromise(
        secretKey,
        salt,
        contractClass,
      )

      console.log("deployPayload: ", deployPayload)
      expect(deployPayload).toBeDefined()

      if (!deployPayload) throw new Error("Deploy payload is undefined")
      console.log(
        "Deploy payload calls:",
        deployPayload.calls.map((c) => c.name),
      )

      const feeExecutionPayload = feePaymentMethod
        ? await feePaymentMethod.getExecutionPayload()
        : null

      const finalPayload = feeExecutionPayload
        ? mergeExecutionPayloads([feeExecutionPayload, deployPayload])
        : deployPayload

      const txHash = await obsidionWallet.sendTx(
        finalPayload,
        await toSendOptions({
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        }),
      )
      console.log("Deploy tx hash:", txHash.toString())

      // Wait a bit for the transaction to be mined
      await new Promise((resolve) => setTimeout(resolve, 2000))

      // Verify account is now deployed
      const contractInstance = await node.getContract(obsidionAccount.getAddress())
      expect(contractInstance).toBeDefined()
      console.log("Account deployed!")
    })

    it("pre-enable second authenticator", async () => {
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
      const newSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      secondEcdsaAuthWitnessProvider = new EcdsaKAuthenticator(
        secondEcdsaAuthenticatorContract.address,
        newSigningKey,
      )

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
