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
  SentTx,
} from "@aztec/aztec.js"
import { getL1ContractAddresses } from "node_modules/@aztec/aztec.js/dest/utils/l1_contracts.js"

import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import { EcdsaKAuthenticator } from "../src/kernel/authenticators/EcdsaKAuthenticator.js"
import { KernelAccountWalletWithKey } from "../src/kernel/KernelAccountWalletWithKey.js"
import { EcdsaK256ModuleContract } from "../src/artifacts/EcdsaK256Module.js"
import { FPCContractArtifact } from "../src/artifacts/FPC.js"
import {
  deployAndGetKernelAccountWallet,
  getKernelAccountWalletWithKey,
} from "../src/kernel/index.js"
import { KernelAccountContract } from "../src/artifacts/KernelAccount.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { FPCContract } from "@aztec/noir-contracts.js/FPC"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import {
  setupSandbox,
  createAccount,
  FeesTest,
  deployToken,
  mintTokensToPrivate,
  createSchnorrAccount,
} from "./helper.js"
import {
  computePartialAddress,
  EthAddress,
  FunctionSelector,
  GasFees,
  GasSettings,
} from "@aztec/circuits.js"
import {
  FeeJuicePortalTestingHarnessFactory,
  GasBridgingTestHarness,
} from "./aztec/gas_portal_test_harness.js"
import { bob } from "viem/chains"
import { FunctionType } from "@aztec/foundation/abi"
//test for the fee paying contract, will be similar to the tests in the main repo.
const LITTLEMONEY = 1000
const MONEY = 1000000000000000000000000000
const MONEYMONEY = 10000000000000000000000

//how the test should work
//deploy token contract
//deploy another token contract we will use to pay the fee

//deploy the fee paying contract
//get some fee juice

//sponsor the fee.

//can this be tested easily here?
//can they pay us in any token, or would it have to be our own usdc kinna thing, we would need price oracles to know
//what to charge.

//i am going in way to deep
//use the feepayer stuff

describe("FeePay", () => {
  let pxe: PXE
  let aztecNode: AztecNode
  let aliceWallet: AccountWallet
  let bobWallet: AccountWallet
  let aliceAddress: AztecAddress
  let bobAddress: AztecAddress
  let bananaCoin: TokenContract
  let feeToken: TokenContract
  let feePayContract: FPCContract
  let feeJuiceAddress: AztecAddress
  let aliceSecretKey: Fr
  let aliceBananaInstance: TokenContract
  let aliceFeeTokenInstance: TokenContract
  let aliceFeePayContractInstance: FPCContract
  let aliceFeeJuiceContractInstance: FeeJuiceContract
  let bobBananaInstance: TokenContract
  let bobFeeTokenInstance: TokenContract
  let bobFeePayContractInstance: FPCContract
  let bobFeeJuiceContractInstance: FeeJuiceContract
  let feeJuicePortalAddress: EthAddress
  let gasSettings: GasSettings
  let sequencerAddress: AztecAddress
  const t = new FeesTest()
  const logger = createLogger("feepay_test")

  beforeAll(async () => {
    ;({ pxe, aztecNode } = await setupSandbox())

    await aztecNode.setConfig({
      feeRecipient: aliceAddress,
    })

    //l1 contract addresses
    const l1ContractAddresses = (await pxe.getNodeInfo()).l1ContractAddresses
    feeJuicePortalAddress = l1ContractAddresses.feeJuicePortalAddress

    // Create accounts
    console.log(l1ContractAddresses)
    // Create accounts
    const { wallet: aliceWall, secretKey } = await createAccount(pxe)
    aliceSecretKey = secretKey
    aliceWallet = aliceWall
    aliceAddress = aliceWallet.getAddress()
    const { wallet: bobWall, secretKey: bobSecretKey } = await createAccount(pxe)
    bobWallet = bobWall
    bobAddress = bobWallet.getAddress()

    // Initialize with alice's secret key for L1 operations
    await t.initialize(pxe, aztecNode, "http://localhost:8545", 31337, aliceWallet)

    // Get FeeJuice contract info
    const {
      protocolContractAddresses: { feeJuice: feeJuiceAddress },
    } = await pxe.getPXEInfo()
    const info = await pxe.getPXEInfo()
    console.log(info)
    aliceFeeJuiceContractInstance = await FeeJuiceContract.at(feeJuiceAddress, aliceWallet)
    bobFeeJuiceContractInstance = await FeeJuiceContract.at(feeJuiceAddress, bobWallet)

    // Deploy tokens
    console.log("deploying banana coin")
    console.log("aliceWallet", aliceWallet.getAddress())
    bananaCoin = await deployToken(aliceWallet, BigInt(MONEY), logger, "Banana", "BAN", 18, pxe)
    console.log("deployed banana coin x")

    //mint bob a bunch of the tokens to pay the fee with.

    //make instance for alice
    aliceBananaInstance = await TokenContract.at(bananaCoin.address, aliceWallet)

    //make instances for bob
    bobBananaInstance = await TokenContract.at(bananaCoin.address, bobWallet)

    //mint tokens to bob, alice mints and sends. and mint in public
    //banana
    await aliceBananaInstance.methods.mint_to_private(aliceAddress, bobAddress, MONEY).send().wait()
    await aliceBananaInstance.methods.mint_to_public(aliceAddress, MONEY).send().wait()
    await aliceBananaInstance.methods.mint_to_public(bobAddress, MONEY).send().wait()

    // await t.setup()
  }, 100000)

  it("bob has tokens", async () => {
    //check bob has the tokens
    const bobBananaBalance = await bobBananaInstance.methods
      .balance_of_private(bobAddress)
      .simulate()

    expect(bobBananaBalance).toBe(BigInt(MONEY))
  })

  it("gets juice for alice", async () => {
    console.log("Starting fee juice bridging test...")

    // Bridge fee juice and wait for L1->L2 message inclusion
    const { claimAmount, claimSecret, messageLeafIndex } = await t.bridgeFeeJuiceOnL1(
      BigInt(MONEYMONEY),
      aliceAddress,
      true,
      true,
      5000,
    )
    await aliceFeeJuiceContractInstance.methods.check_balance(0n).send().wait()
    await aliceFeeJuiceContractInstance.methods.check_balance(0n).send().wait()
    console.log("Bridge complete. Claim details:", {
      claimAmount: claimAmount.toString(),
      messageLeafIndex: messageLeafIndex.toString(),
    })

    //call initializer
    // await aliceFeeJuiceContractInstance.methods.set_portal(feeJuicePortalAddress).send().wait()
    // console.log("set portal")

    // console.log("initializing")
    // await aliceFeeJuiceContractInstance.methods
    //   .initialize(feeJuicePortalAddress, 100000000000000000000)
    //   .send()
    //   .wait()
    // console.log("initialized")

    // Force a block to be created to ensure message inclusion
    await aliceFeeJuiceContractInstance.methods.check_balance(0n).simulate
    console.log("Forced block creation")

    // // Claim the bridged tokens, this is failing
    console.log("Attempting to claim tokens...")
    await aliceFeeJuiceContractInstance.methods
      .claim(aliceAddress, claimAmount, claimSecret, messageLeafIndex)
      .send()
      .wait()
    console.log("Tokens claimed successfully")

    // Verify the balance
    const aliceFeeJuiceBalance = await aliceFeeJuiceContractInstance.methods
      .balance_of_public(aliceAddress)
      .simulate()
    console.log("Final balance:", aliceFeeJuiceBalance.toString())
    expect(aliceFeeJuiceBalance).toBe(BigInt(MONEYMONEY))
  }, 120000)

  it("alice pays bob", async () => {
    //alice pays bob
    const paymentMethod = new FeeJuicePaymentMethod(aliceAddress)
    const options: SendMethodOptions = {
      fee: { paymentMethod },
    }
    const tx = await aliceBananaInstance.methods
      .transfer(bobAddress, LITTLEMONEY)
      .send(options)
      .wait()
    const fee = tx.transactionFee

    //alice fee juice balance
    const aliceFeeJuiceBalance = await aliceFeeJuiceContractInstance.methods
      .balance_of_public(aliceAddress)
      .simulate()
    console.log("alice fee juice balance", aliceFeeJuiceBalance)
    if (fee) {
      expect(aliceFeeJuiceBalance).toBe(BigInt(MONEYMONEY) - fee)
    }
  })

  //------------------------------cancel tx logic

  it("cancel tx", async () => {
    //estimate the gas

    //check alice balance
    const aliceBalance = await aliceBananaInstance.methods
      .balance_of_private(aliceAddress)
      .simulate()
    console.log("alice balance", aliceBalance)

    //check bob balance
    const bobBalance = await bobBananaInstance.methods.balance_of_private(bobAddress).simulate()
    console.log("bob balance", bobBalance)

    const currentBaseFees = await aliceWallet.getCurrentBaseFees()
    console.log("currentBaseFees", currentBaseFees)
    const currentBaseFeesx2 = await currentBaseFees.mul(2)
    console.log("currentBaseFees", currentBaseFeesx2)

    //setconfig
    await aztecNode.setConfig({
      maxTxsPerBlock: 3,
    })

    // Use a random nonce to ensure we can override the tx
    const nonce = Fr.random()

    // 1) Build & send a transaction with `cancellable: true`.
    const paymentMethod = new FeeJuicePaymentMethod(aliceAddress)
    const sendOptions: SendMethodOptions = {
      fee: {
        paymentMethod,
        gasSettings: GasSettings.default({
          maxFeesPerGas: await aliceWallet.getCurrentBaseFees(),
        }),
      },
      nonce: nonce,
      cancellable: true,
    }
    console.log("sendOptions", sendOptions)

    const call = aliceBananaInstance.methods.transfer(bobAddress, LITTLEMONEY)
    const gasLimits = await call.estimateGas(sendOptions)
    console.log("gasLimits", gasLimits)

    // Send the transaction in "cancellable" mode
    const tx = call.send({ ...sendOptions })
    const txHash = await tx.getTxHash()
    console.log("Original TX Hash:", txHash.toString())

    // 2) Verify it's pending (or wait a bit so that it hasn't been mined yet).
    let originalReceipt = await aliceWallet.getTxReceipt(txHash)
    if (originalReceipt.status !== TxStatus.PENDING) {
      console.log(`Transaction is in status ${originalReceipt.status} and cannot be cancelled`)
      return
    }
    expect(originalReceipt.status).toBe(TxStatus.PENDING)

    // 3) Construct the "cancel" transaction (same nonce, usually higher fees).
    // We do `calls: []` so it doesn't actually do anything except override.
    gasSettings = GasSettings.default({
      maxFeesPerGas: (await aliceWallet.getCurrentBaseFees()).mul(10),
    })

    const cancelFee = {
      paymentMethod,
      gasSettings: gasSettings,
    }

    const cancelTxRequest = await aliceWallet.createTxExecutionRequest({
      calls: [],
      fee: cancelFee,
      nonce,
      cancellable: true,
    })

    // (Optional) Simulate/prove the transaction (depending on whether your
    // environment requires explicit proveTx calls)
    const simResult = await aliceWallet.simulateTx(cancelTxRequest, true)
    const proveResult = await aliceWallet.proveTx(cancelTxRequest, simResult.privateExecutionResult)

    // 4) Send the replacement (“cancel”) tx and wait for it to be mined.
    const cancelSentTx = new SentTx(aliceWallet, aliceWallet.sendTx(proveResult.toTx()))
    const cancelReceipt = await cancelSentTx.getReceipt()

    console.log("cancelReceipt", cancelReceipt)

    await cancelSentTx.wait()

    console.log("Cancel TX Hash:", cancelSentTx.getTxHash().toString())
    console.log("Cancel TX Receipt:", cancelReceipt)

    originalReceipt = await aliceWallet.getTxReceipt(txHash)
    console.log("Original TX final status:", originalReceipt.status)

    // 5) Check that the original transaction is no longer PENDING
    // Depending on the Aztec node’s behavior, it may show up as “CANCELLED”
    // or never appear in a “mined” state.

    //dummy transcations, these should have no fees
    const dummyTx = await aliceBananaInstance.methods
      .transfer(bobAddress, LITTLEMONEY)
      .send()
      .wait()
    //2

    //config
    await aztecNode.setConfig({
      maxTxsPerBlock: 1,
    })
    const dummyTx2 = await aliceBananaInstance.methods
      .transfer(bobAddress, LITTLEMONEY)
      .send()
      .wait()

    originalReceipt = await aliceWallet.getTxReceipt(txHash)
    console.log("Original TX final status:", originalReceipt.status)

    //get new balances
    const aliceBalance2 = await aliceBananaInstance.methods
      .balance_of_private(aliceAddress)
      .simulate()
    const bobBalance2 = await bobBananaInstance.methods.balance_of_private(bobAddress).simulate()

    expect(bobBalance2).toEqual(bobBalance)
    expect(aliceBalance2).toEqual(aliceBalance)
  }, 120000)
})
//do i have to initialize the sequencer address somehow.
