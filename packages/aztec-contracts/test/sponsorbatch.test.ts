//goal is to patch the fee pay contract so that it can be used to deploy the
//batched kernel account contract.

import { beforeAll, it, describe, expect } from "vitest"
import {
  Fr,
  PXE,
  createPXEClient,
  AccountWalletWithSecretKey,
  TxStatus,
  AccountWallet,
  AztecNode,
  AztecAddress,
  Contract,
  deriveKeys,
  PublicKeys,
  FeeJuicePaymentMethodWithClaim,
  createLogger,
  PrivateFeePaymentMethod,
  FeeJuicePaymentMethod,
  SendMethodOptions,
  AccountManager,
  DeployAccountOptions,
  PublicFeePaymentMethod,
} from "@aztec/aztec.js"
import {
  FPC_Sponsor_OnceContract,
  FPC_Sponsor_OnceContractArtifact,
} from "../src/artifacts/FPC_Sponsor_Once.js"
import { FPC_SponsorContract, FPC_SponsorContractArtifact } from "../src/artifacts/FPC_Sponsor.js"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import { EcdsaKAuthenticator } from "../src/kernel/authenticators/EcdsaKAuthenticator.js"
import { KernelAccountWalletWithKey } from "../src/kernel/KernelAccountWalletWithKey.js"
import {
  EcdsaK256ModuleContract,
  EcdsaK256ModuleContractArtifact,
} from "../src/artifacts/EcdsaK256Module.js"
import { createKernelAccountWallet, getKernelAccountWallet } from "../src/kernel/"
import { KernelAccountContract } from "../src/artifacts/KernelAccount.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { FPCContract, FPCContractArtifact } from "@aztec/noir-contracts.js/FPC"
import { FeeJuiceContract, FeeJuiceContractArtifact } from "@aztec/noir-contracts.js/FeeJuice"
import {
  setupSandbox,
  createAccount,
  FeesTest,
  deployToken,
  mintTokensToPrivate,
  createSchnorrAccount,
  createAztecNode,
} from "./helper.js"
import {
  computePartialAddress,
  ContractInstanceWithAddress,
  deriveMasterIncomingViewingSecretKey,
  EthAddress,
  FEE_FUNDING_FOR_TESTER_ACCOUNT,
  Fq,
  FunctionSelector,
  GasSettings,
} from "@aztec/circuits.js"
import {
  FeeJuicePortalTestingHarnessFactory,
  GasBridgingTestHarness,
} from "./aztec/gas_portal_test_harness"
import { bob } from "viem/chains"
import { FunctionType } from "@aztec/foundation/abi"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"
import { WebauthnAuthenticator } from "./obsidion/MockWebauthnAuth"
import { FeeOptions } from "@aztec/aztec.js/entrypoint"
import { getSchnorrAccount } from "@aztec/accounts/schnorr"

const LITTLEMONEY = 1000
const MONEY = 1000000000000000000000000000
const MONEYMONEY = 10000000000000000000000

describe("SponsorBatch", () => {
  let pxe1: PXE
  let pxe2: PXE
  let aztecNode1: AztecNode
  let aztecNode2: AztecNode
  let userWallet: AccountWallet
  let obsidionWallet: AccountWallet
  let userAddress: AztecAddress
  let obsidionAddress: AztecAddress
  let fpcAddress: AztecAddress
  let obsidianFeeJuiceContract: FeeJuiceContract
  let ecdsaInstance: ContractInstanceWithAddress
  let feeJuicePortalAddress: EthAddress
  let gasSettings: GasSettings
  let feeJuiceBridgeTestHarness: GasBridgingTestHarness
  let fpcContractInstance: ContractInstanceWithAddress
  let kernelAccount: KernelAccountWalletWithKey

  const t = new FeesTest()
  const logger = createLogger("sponsorbatch_test")

  const { PXE_URL = "http://localhost:8080" } = process.env
  const { PXE_URL2 = "http://localhost:8081" } = process.env

  beforeAll(async () => {
    pxe1 = await setupSandbox(PXE_URL)
    pxe2 = await setupSandbox(PXE_URL2)

    aztecNode1 = await createAztecNode(PXE_URL)
    aztecNode2 = await createAztecNode(PXE_URL2)

    const l1ContractAddresses = (await pxe2.getNodeInfo()).l1ContractAddresses
    feeJuicePortalAddress = l1ContractAddresses.feeJuicePortalAddress

    //create obsision account for pxe2
    const { wallet: obsidionWall, secretKey: obsidionSecretKey } = await createAccount(pxe2)
    obsidionWallet = obsidionWall
    obsidionAddress = obsidionWallet.getAddress()

    //create user account for pxe1
    // const { wallet: userWall, secretKey: userSecretKey } = await createAccount(pxe1)
    // userWallet = userWall
    // userAddress = userWallet.getAddress()

    await t.initialize(pxe2, aztecNode2, "http://localhost:8545", 31337, obsidionWallet)
    feeJuiceBridgeTestHarness = t.feeJuiceBridgeTestHarness

    const {
      protocolContractAddresses: { feeJuice: feeJuiceAddress },
    } = await pxe2.getPXEInfo()

    obsidianFeeJuiceContract = await FeeJuiceContract.at(feeJuiceAddress, obsidionWallet)
  }, 100000)

  it("gets fee juice for obsidion acount", async () => {
    console.log("Starting fee juice bridging process...")
    const { claimAmount, claimSecret, messageLeafIndex } = await t.bridgeFeeJuiceOnL1(
      BigInt(MONEYMONEY),
      obsidionAddress,
      true,
      true,
      5000,
    )
    console.log("Successfully bridged fee juice on L1")

    console.log("Checking initial balance...")
    await obsidianFeeJuiceContract.methods.check_balance(0n).send().wait()
    await obsidianFeeJuiceContract.methods.check_balance(0n).send().wait()
    console.log("Balance checks completed")

    console.log("Bridge complete. Claim details:", {
      claimAmount: claimAmount.toString(),
      messageLeafIndex: messageLeafIndex.toString(),
      claimSecret: claimSecret.toString(),
      obsidionAddress: obsidionAddress.toString(),
    })

    try {
      // call initializer
      await obsidianFeeJuiceContract.methods.set_portal(feeJuicePortalAddress).send().wait()
      console.log("set portal")
    } catch (e) {
      console.log("error", e)
    }

    try {
      console.log("Simulating balance check...")
      await obsidianFeeJuiceContract.methods.check_balance(0n).simulate()
      console.log("Balance simulation successful")
    } catch (e) {
      console.error("Balance simulation failed:", e)
      throw e
    }

    // Claim the bridged tokens
    try {
      console.log("Claiming tokens with parameters:", {
        address: obsidionAddress.toString(),
        amount: claimAmount.toString(),
        messageIndex: messageLeafIndex.toString(),
      })

      await obsidianFeeJuiceContract.methods
        .claim(obsidionAddress, claimAmount, claimSecret, messageLeafIndex)
        .send()
        .wait()
      console.log("Tokens claimed successfully")
    } catch (e) {
      console.error("Token claim failed:", e)
      throw e
    }

    // Verify the balance
    try {
      console.log("Verifying final balance...")
      const obsidianFeeJuiceBalance = await obsidianFeeJuiceContract.methods
        .balance_of_public(obsidionAddress)
        .simulate()
      console.log("Final balance:", obsidianFeeJuiceBalance.toString())
      expect(obsidianFeeJuiceBalance).toBe(BigInt(10000000000000000000000n))
    } catch (e) {
      console.error("Balance verification failed:", e)
      throw e
    }
  })

  it("deploys the FPC contract on pxe2", async () => {
    console.log("Starting FPC contract deployment...")

    //payment options
    const paymentMethod = new FeeJuicePaymentMethod(obsidionAddress)
    const options: SendMethodOptions = {
      fee: { paymentMethod },
    }

    try {
      const fpckeys = Fr.random()
      console.log("Generated FPC keys")

      const fpcpublickeys = (await deriveKeys(fpckeys)).publicKeys
      console.log("Derived public keys")

      const fpcContractDeployment = FPC_SponsorContract.deployWithPublicKeys(
        fpcpublickeys,
        obsidionWallet,
        obsidionAddress,
      )
      console.log("Created contract deployment instance")

      fpcContractInstance = await fpcContractDeployment.getInstance()
      console.log("Got contract instance")

      await pxe2.registerAccount(fpckeys, computePartialAddress(fpcContractInstance))
      console.log("Registered account with PXE")

      const fpcContract = await fpcContractDeployment.send(options).deployed()
      console.log("Contract deployed successfully at:", fpcContract.address.toString())

      fpcAddress = fpcContract.address

      const obsidianFpcContractInstance = await FPC_SponsorContract.at(fpcAddress, obsidionWallet)
      console.log("Created contract instance for obsidion wallet")

      expect(fpcContract).toBeDefined()
    } catch (e) {
      console.error("FPC contract deployment failed:", e)
      throw e
    }
  })

  it("FPC contract has fee juice", async () => {
    try {
      console.log("Starting fee juice bridging to FPC contract...")
      const balance = await t.bridgeFeeJuiceToContract(BigInt(MONEYMONEY), fpcAddress)
      console.log("Successfully bridged fee juice to contract")
      console.log("FPC contract fee juice balance:", balance.toString())
      expect(balance).toBe(10000000000000000000000n)
    } catch (e) {
      console.error("Fee juice bridging failed:", e)
      throw e
    }
  })

  it("deploys authenticator on pxe2", async () => {
    console.log("Starting ECDSA authenticator deployment...")
    const paymentMethod = new FeeJuicePaymentMethod(obsidionAddress)
    const options: SendMethodOptions = {
      fee: { paymentMethod },
    }
    const ecdsaSecretKey = Fr.random()
    const ecdsaPublicKeys = (await deriveKeys(ecdsaSecretKey)).publicKeys
    const ecdsaDeploy = EcdsaK256ModuleContract.deployWithPublicKeys(
      ecdsaPublicKeys,
      obsidionWallet,
    )
    ecdsaInstance = await ecdsaDeploy.getInstance()
    const ecdsaContract = await ecdsaDeploy.send(options).deployed()
    console.log("ECDSA authenticator deployed successfully at:", ecdsaContract.address.toString())
  })

  it.skip("deploys without registering the fpc contract, should fail", async () => {
    //needing the instance might be a bit of a headache
    const fpcBalance0 = await t.getFeeJuiceBalance(fpcAddress)
    console.log("fpcBalance: ", fpcBalance0)

    //register the authenticator on pxe1
    await pxe1.registerContract({
      instance: ecdsaInstance,
      artifact: EcdsaK256ModuleContractArtifact,
    })

    //payment options
    const paymentMethod = new PublicFeePaymentMethod(fpcAddress, obsidionWallet)
    const options: SendMethodOptions = {
      fee: { paymentMethod },
    }

    const ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    const ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(ecdsaInstance.address, ecdsaSigningKey)

    const secretKey = Fr.random()

    //expect to throw an error
    await expect(
      createKernelAccountWallet(pxe1, secretKey, ecdsaAuthWitnessProvider, fpcAddress),
    ).rejects.toThrow()

    // console.log("kernelAccount: ", kernelAccount.getAddress().toString())

    //check FPC balance
    const fpcBalance = await t.getFeeJuiceBalance(fpcAddress)
    expect(fpcBalance).toBe(fpcBalance0)
  })

  it("deploy kernel account", async () => {
    //changed from the batch to non-batching.
    // Get initial FPC balance
    const fpcBalance0 = await t.getFeeJuiceBalance(fpcAddress)
    console.log("fpcBalance: ", fpcBalance0)

    await pxe1.registerContract({
      instance: fpcContractInstance,
      artifact: FPC_SponsorContractArtifact,
    })
    console.log("registered fpc contract")

    //register the authenticator on pxe1
    await pxe1.registerContract({
      instance: ecdsaInstance,
      artifact: EcdsaK256ModuleContractArtifact,
    })
    console.log("registered authenticator")
    const ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    const ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(ecdsaInstance.address, ecdsaSigningKey)

    console.log("created ecdsa auth witness provider")

    const secretKey = Fr.random()

    kernelAccount = await createKernelAccountWallet(
      pxe1,
      secretKey,
      ecdsaAuthWitnessProvider,
      fpcAddress,
    )
    console.log("created kernel account")

    console.log("kernelAccount: ", kernelAccount.getAddress().toString())

    // const userfpcinstance = await FPC_SponsorContract.at(fpcAddress, kernelAccount)
    // // const counter = await userfpcinstance.methods.get_counter(kernelAccount.getAddress()).simulate()
    // console.log("counter: ", counter)

    //check FPC balance
    const fpcBalance = await t.getFeeJuiceBalance(fpcAddress)
    expect(fpcBalance).toBeLessThan(fpcBalance0)
  })

  it("fee contract cannot be used by the wallet after deployment", async () => {
    //deploy a token contract on pxe1
    const secretKey = Fr.random()
    const publicKeys = (await deriveKeys(secretKey)).publicKeys
    const kernelAddress = kernelAccount.getAddress()
    const deployment = TokenContract.deployWithPublicKeys(
      publicKeys,
      kernelAccount,
      kernelAddress,
      "TEST",
      "TEST",
      18,
    )

    const paymentMethod = new PublicFeePaymentMethod(fpcAddress, kernelAccount)

    const options: SendMethodOptions = {
      fee: { paymentMethod },
    }

    await expect(deployment.send(options).deployed()).rejects.toThrow()
  })
})
