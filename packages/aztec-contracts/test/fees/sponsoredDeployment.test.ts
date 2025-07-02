//goal is to patch the fee pay contract so that it can be used to deploy the
//batched obsidion account contract.

import { beforeAll, it, describe, expect } from "vitest"
import {
  Fr,
  PXE,
  AccountWallet,
  AztecNode,
  AztecAddress,
  deriveKeys,
  createLogger,
  FeeJuicePaymentMethod,
  SendMethodOptions,
  PublicFeePaymentMethod,
  ContractInstanceWithAddress,
  EthAddress,
} from "@aztec/aztec.js"
import {
  FPC_Sponsor_OnceContractArtifact,
  FPC_Sponsor_OnceContract,
} from "../../src/artifacts/FPC_Sponsor_Once.js"
import {
  ObsidionSponsorContractArtifact,
  ObsidionSponsorContract,
} from "../../src/artifacts/ObsidionSponsor.js"
import { EcdsaKAuthenticator } from "../../src/obsidion/authenticators/EcdsaKAuthenticator.js"
import { ObsidionAccountWalletWithKey } from "../../src/obsidion/ObsidionAccountWalletWithKey.js"
import {
  EcdsaK256ModuleContract,
  EcdsaK256ModuleContractArtifact,
} from "../../src/artifacts/EcdsaK256Module.js"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { setupSandbox, createAccount, FeesTest, createAztecNode, getAccount } from "../helper.js"
import { GasBridgingTestHarness } from "../aztec/gas_portal_test_harness.js"
import { createObsidionAccountWallet } from "../../src/obsidion/index.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { computePartialAddress } from "@aztec/stdlib/contract"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method.js"
import { TokenContract } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js"

const LITTLEMONEY = 1000
const MONEYMONEY = 1000000000000000000

describe("SponsorBatch", () => {
  let pxe1: PXE
  let pxe2: PXE
  let aztecNode1: AztecNode
  let aztecNode2: AztecNode
  let userWallet: AccountWallet
  let obsidionWalletPXE2: AccountWallet
  let obsidionWalletPXE1: AccountWallet
  let userAddress: AztecAddress
  let obsidionAddress: AztecAddress
  let fpcAddress_once: AztecAddress
  let fpcAddress_sponsor: AztecAddress
  let obsidianFeeJuiceContract: FeeJuiceContract
  let obsidianFpcSponsorInstance: ContractInstanceWithAddress
  let ecdsaInstance: ContractInstanceWithAddress
  let feeJuicePortalAddress: EthAddress
  let gasSettings: GasSettings
  let feeJuiceBridgeTestHarness: GasBridgingTestHarness
  let fpcContractInstance: ContractInstanceWithAddress
  let obsidionAccount: ObsidionAccountWalletWithKey
  let sponsor: SponsoredFeePaymentMethod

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
    obsidionWalletPXE2 = obsidionWall
    obsidionAddress = obsidionWalletPXE2.getAddress()
    obsidionWalletPXE1 = await getAccount(pxe1, obsidionSecretKey)
    // const instance = (await obsidionWallet.getContractMetadata(obsidionWallet.getAddress()))
    //   .contractInstance

    // if (instance) {
    //   const partialAddress = await computePartialAddress(instance)
    //   console.log("registering obsidion account to pxe1...")
    //   await pxe1.registerAccount(obsidionSecretKey, partialAddress)
    // }

    await t.initialize(pxe2, aztecNode2, "http://localhost:8545", 31337, obsidionWalletPXE2)
    feeJuiceBridgeTestHarness = t.feeJuiceBridgeTestHarness

    const {
      protocolContractAddresses: { feeJuice: feeJuiceAddress },
    } = await pxe2.getPXEInfo()

    obsidianFeeJuiceContract = await FeeJuiceContract.at(feeJuiceAddress, obsidionWalletPXE2)
  }, 100000)

  it("gets fee juice for obsidion acount", async () => {
    sponsor = await getSponsoredFeePaymentMethod(pxe1)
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
    await obsidianFeeJuiceContract.methods
      .check_balance(0n)
      .send({ fee: { paymentMethod: sponsor } })
      .wait()
    await obsidianFeeJuiceContract.methods
      .check_balance(0n)
      .send({ fee: { paymentMethod: sponsor } })
      .wait()
    console.log("Balance checks completed")

    console.log("Bridge complete. Claim details:", {
      claimAmount: claimAmount.toString(),
      messageLeafIndex: messageLeafIndex.toString(),
      claimSecret: claimSecret.toString(),
      obsidionAddress: obsidionAddress.toString(),
    })

    try {
      // call initializer
      await obsidianFeeJuiceContract.methods
        .set_portal(feeJuicePortalAddress)
        .send({ fee: { paymentMethod: sponsor } })
        .wait()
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
        .send({ fee: { paymentMethod: sponsor } })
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
      expect(obsidianFeeJuiceBalance).toBe(BigInt(MONEYMONEY))
    } catch (e) {
      console.error("Balance verification failed:", e)
      throw e
    }
  })

  it("deploys both the FPC_Sponsor_Once and FPC_Sponsor_Batch contracts on pxe2", async () => {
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

      const fpcContractDeployment = FPC_Sponsor_OnceContract.deployWithPublicKeys(
        fpcpublickeys,
        obsidionWalletPXE2,
        obsidionAddress,
      )
      console.log("Created contract deployment instance")

      fpcContractInstance = await fpcContractDeployment.getInstance()
      console.log("Got contract instance")

      await pxe2.registerAccount(fpckeys, await computePartialAddress(fpcContractInstance))
      console.log("Registered account with PXE")

      const fpcContract = await fpcContractDeployment.send(options).deployed()
      console.log("Contract deployed successfully at:", fpcContract.address.toString())

      fpcAddress_once = fpcContract.address

      const obsidianFpcContractInstance = await FPC_Sponsor_OnceContract.at(
        fpcAddress_once,
        obsidionWalletPXE2,
      )
      console.log("Created contract instance for obsidion wallet")

      expect(fpcContract).toBeDefined()
    } catch (e) {
      console.error("FPC contract deployment failed:", e)
      throw e
    }

    try {
      const fpcsponsorkeys = Fr.random()
      const fpcsponsorpublickeys = (await deriveKeys(fpcsponsorkeys)).publicKeys

      const fpcsponsorContractDeployment = ObsidionSponsorContract.deployWithPublicKeys(
        fpcsponsorpublickeys,
        obsidionWalletPXE2,
        obsidionAddress,
      )
      obsidianFpcSponsorInstance = await fpcsponsorContractDeployment.getInstance()
      await pxe2.registerAccount(
        fpcsponsorkeys,
        await computePartialAddress(obsidianFpcSponsorInstance),
      )
      const fpcsponsorContract = await fpcsponsorContractDeployment.send(options).deployed()
      fpcAddress_sponsor = fpcsponsorContract.address
    } catch (e) {
      console.error("FPC contract deployment failed:", e)
      throw e
    }
  })

  it("FPC contract has fee juice", async () => {
    try {
      console.log("Starting fee juice bridging to FPC contract...")
      const balance = await t.bridgeFeeJuiceToContract(BigInt(MONEYMONEY), fpcAddress_once)
      console.log("Successfully bridged fee juice to contract")
      console.log("FPC contract fee juice balance:", balance.toString())
      expect(balance).toBe(BigInt(MONEYMONEY))
    } catch (e) {
      console.error("Fee juice bridging failed:", e)
      throw e
    }

    try {
      const balance = await t.bridgeFeeJuiceToContract(BigInt(MONEYMONEY), fpcAddress_sponsor)
      console.log("Successfully bridged fee juice to contract")
      console.log("FPC contract fee juice balance:", balance.toString())
      expect(balance).toBe(BigInt(MONEYMONEY))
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
      obsidionWalletPXE2,
    )
    ecdsaInstance = await ecdsaDeploy.getInstance()
    const ecdsaContract = await ecdsaDeploy.send(options).deployed()
    console.log("ECDSA authenticator deployed successfully at:", ecdsaContract.address.toString())
  })

  it.skip("deploys without registering the fpc contract, should fail", async () => {
    //needing the instance might be a bit of a headache
    const fpcBalance0 = await t.getFeeJuiceBalance(fpcAddress_once)
    console.log("fpcBalance: ", fpcBalance0)

    //register the authenticator on pxe1
    await pxe1.registerContract({
      instance: ecdsaInstance,
      artifact: EcdsaK256ModuleContractArtifact,
    })

    //payment options
    const paymentMethod = new PublicFeePaymentMethod(fpcAddress_once, obsidionWalletPXE2)
    const options: SendMethodOptions = {
      fee: { paymentMethod },
    }

    const ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    const ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(ecdsaInstance.address, ecdsaSigningKey)

    const secretKey = Fr.random()

    //expect to throw an error
    await expect(
      createObsidionAccountWallet(
        pxe1,
        secretKey,
        ecdsaAuthWitnessProvider,
        obsidionWalletPXE1,
        undefined,
        {
          fpcAddress: fpcAddress_once,
        },
        false,
      ),
    ).rejects.toThrow()

    // console.log("obsidionAccount: ", obsidionAccount.getAddress().toString())

    //check FPC balance
    const fpcBalance = await t.getFeeJuiceBalance(fpcAddress_once)
    expect(fpcBalance).toBe(fpcBalance0)
  })

  it("deploy obsidion account", async () => {
    //changed from the batch to non-batching.
    // Get initial FPC balance
    const fpcBalance0 = await t.getFeeJuiceBalance(fpcAddress_once)
    console.log("fpcBalance: ", fpcBalance0)

    await pxe1.registerContract({
      instance: fpcContractInstance,
      artifact: FPC_Sponsor_OnceContractArtifact,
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

    //added flags to chose between public and private fees.
    obsidionAccount = await createObsidionAccountWallet(
      pxe1,
      secretKey,
      ecdsaAuthWitnessProvider,
      obsidionWalletPXE1,
      undefined,
      {
        fpcAddress: fpcAddress_once,
      },
      false,
    )
    console.log("created obsidion account")

    console.log("obsidionAccount: ", obsidionAccount.getAddress().toString())

    await obsidianFeeJuiceContract.methods
      .check_balance(0n)
      .send({ fee: { paymentMethod: sponsor } })
      .wait()
    await obsidianFeeJuiceContract.methods
      .check_balance(0n)
      .send({ fee: { paymentMethod: sponsor } })
      .wait()
    await obsidianFeeJuiceContract.methods
      .check_balance(0n)
      .send({ fee: { paymentMethod: sponsor } })
      .wait()

    // const userfpcinstance = await FPC_SponsorContract.at(fpcAddress, obsidionAccount)
    // // const counter = await userfpcinstance.methods.get_counter(obsidionAccount.getAddress()).simulate()
    // console.log("counter: ", counter)

    //check FPC balance
    const fpcBalance = await t.getFeeJuiceBalance(fpcAddress_once)
    expect(fpcBalance).toBeLessThan(fpcBalance0)
  })

  it.skip("fee contract cannot be used by the wallet after deployment", async () => {
    //deploy a token contract on pxe1
    const secretKey = Fr.random()
    const publicKeys = (await deriveKeys(secretKey)).publicKeys
    const obsidionAddress = obsidionAccount.getAddress()
    const deployment = TokenContract.deployWithPublicKeys(
      publicKeys,
      obsidionAccount,
      obsidionAddress,
      "TEST",
      "TEST",
      18,
    )

    const paymentMethod = new PublicFeePaymentMethod(fpcAddress_once, obsidionAccount)

    const options: SendMethodOptions = {
      fee: { paymentMethod },
    }

    //only for the FPC that is for sponsoring deployment.
    await expect(deployment.send(options).deployed()).rejects.toThrow()
  })

  it("deploy obsidion account with sponsor private", async () => {
    //changed from the batch to non-batching.
    // Get initial FPC balance
    const fpcBalance0 = await t.getFeeJuiceBalance(fpcAddress_sponsor)
    console.log("fpcBalance: ", fpcBalance0)

    await pxe1.registerContract({
      instance: obsidianFpcSponsorInstance,
      artifact: ObsidionSponsorContractArtifact,
    })
    console.log("registered fpc contract")

    //register the authenticator on pxe1
    console.log("registered authenticator")
    const ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    const ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(ecdsaInstance.address, ecdsaSigningKey)

    console.log("created ecdsa auth witness provider")

    const secretKey = Fr.random()

    obsidionAccount = await createObsidionAccountWallet(
      pxe1,
      secretKey,
      ecdsaAuthWitnessProvider,
      obsidionWalletPXE1,
      undefined,
      {
        fpcAddress: fpcAddress_sponsor,
        privateFees: true,
      },
      false,
    )
    console.log("created obsidion account")

    console.log("obsidionAccount: ", obsidionAccount.getAddress().toString())

    // const userfpcinstance = await FPC_SponsorContract.at(fpcAddress, obsidionAccount)
    // // const counter = await userfpcinstance.methods.get_counter(obsidionAccount.getAddress()).simulate()
    // console.log("counter: ", counter)

    //check FPC balance
    const fpcBalance = await t.getFeeJuiceBalance(fpcAddress_sponsor)
    expect(fpcBalance).toBeLessThan(fpcBalance0)
  })
})
