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
  deriveMasterIncomingViewingSecretKey,
  EthAddress,
  Fq,
  FunctionSelector,
  GasSettings,
} from "@aztec/circuits.js"
import {
  FeeJuicePortalTestingHarnessFactory,
  GasBridgingTestHarness,
} from "./aztec/gas_portal_test_harness.js"
import { bob } from "viem/chains"
import { FunctionType } from "@aztec/foundation/abi"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"
import { WebauthnAuthenticator } from "./aztec/obsidion/MockWebauthnAuth.js"
import { FeeOptions } from "@aztec/aztec.js/entrypoint"
import { getSchnorrAccount } from "@aztec/accounts/schnorr"

//test for the fee paying contract, will be similar to the tests in the main repo.
const LITTLEMONEY = 1000
const MONEY = 1000000000000000000000000000
const MONEYMONEY = 10000000000000000000000
const FEE_FUNDING_FOR_TESTER_ACCOUNT = BigInt(1_000e18)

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
  let feeJuiceBridgeTestHarness: GasBridgingTestHarness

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
    const { wallet: aliceWall, secretKey } = await createSchnorrAccount(pxe)
    aliceSecretKey = secretKey
    aliceWallet = aliceWall
    aliceAddress = aliceWallet.getAddress()
    const { wallet: bobWall, secretKey: bobSecretKey } = await createSchnorrAccount(pxe)
    bobWallet = bobWall
    bobAddress = bobWallet.getAddress()

    // Initialize with alice's secret key for L1 operations
    await t.initialize(pxe, aztecNode, "http://localhost:8545", 31337, aliceWallet)

    // Initialize the feeJuiceBridgeTestHarness from the FeesTest instance
    feeJuiceBridgeTestHarness = t.feeJuiceBridgeTestHarness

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

    feeToken = await deployToken(aliceWallet, BigInt(MONEY), logger, "FeeToken", "FT", 18, pxe)
    console.log("deployed fee token x")

    //deploy the fee paying contract as alice, just going to to this with the same flow as the others for now.
    let feePayContractSecretKey = Fr.random()
    let feePayContractPublicKeys = deriveKeys(feePayContractSecretKey).publicKeys
    const feePayContractDeployment = FPCContract.deployWithPublicKeys(
      feePayContractPublicKeys,
      aliceWallet,
      feeToken.address,
      aliceAddress,
    )
    feePayContract = await feePayContractDeployment.send().deployed()
    console.log("deployed fee pay contract x")

    //mint bob a bunch of the tokens to pay the fee with.

    //make instance for alice
    aliceBananaInstance = await TokenContract.at(bananaCoin.address, aliceWallet)
    aliceFeeTokenInstance = await TokenContract.at(feeToken.address, aliceWallet)
    aliceFeePayContractInstance = await FPCContract.at(feePayContract.address, aliceWallet)

    //make instances for bob
    bobBananaInstance = await TokenContract.at(bananaCoin.address, bobWallet)
    bobFeeTokenInstance = await TokenContract.at(feeToken.address, bobWallet)
    bobFeePayContractInstance = await FPCContract.at(feePayContract.address, bobWallet)

    //mint tokens to bob, alice mints and sends. and mint in public
    //banana
    await aliceBananaInstance.methods.mint_to_private(aliceAddress, bobAddress, MONEY).send().wait()
    await aliceBananaInstance.methods.mint_to_public(aliceAddress, MONEY).send().wait()
    await aliceBananaInstance.methods.mint_to_public(bobAddress, MONEY).send().wait()
    //fee token
    await aliceFeeTokenInstance.methods
      .mint_to_private(aliceAddress, bobAddress, MONEY)
      .send()
      .wait()
    await aliceFeeTokenInstance.methods.mint_to_public(aliceAddress, MONEY).send().wait()
    await aliceFeeTokenInstance.methods.mint_to_public(bobAddress, MONEY).send().wait()

    // await t.setup()
  }, 100000)

  it.skip("bob has tokens", async () => {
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

    // call initializer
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

  it.skip("alice pays bob", async () => {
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

  it.skip("mint bob fee juice", async () => {
    //same stuff as alice

    const { claimAmount, claimSecret, messageLeafIndex } = await t.bridgeFeeJuiceOnL1(
      BigInt(MONEYMONEY),
      bobAddress,
      true,
      true,
      5000,
    )

    await aliceFeeJuiceContractInstance.methods.check_balance(0n).send().wait()
    await aliceFeeJuiceContractInstance.methods.check_balance(0n).send().wait()

    await bobFeeJuiceContractInstance.methods
      .claim(bobAddress, claimAmount, claimSecret, messageLeafIndex)
      .send()
      .wait()

    const bobFeeJuiceBalance = await bobFeeJuiceContractInstance.methods
      .balance_of_public(bobAddress)
      .simulate()
    console.log("Final balance:", bobFeeJuiceBalance.toString())
    expect(bobFeeJuiceBalance).toBe(BigInt(MONEYMONEY))
  })

  it("FPC contract has fee juice", async () => {
    // Bridge fee juice directly to the FPC contract
    const balance = await t.bridgeFeeJuiceToContract(
      FEE_FUNDING_FOR_TESTER_ACCOUNT,
      feePayContract.address,
    )

    console.log("FPC contract fee juice balance:", balance.toString())
    expect(balance).toBe(FEE_FUNDING_FOR_TESTER_ACCOUNT)
  })

  //---------------------------------------------FPC LOGIC--------------------------------------------
  it.skip("can use the FPC", async () => {
    //make new account called charlie
    const { wallet: charlieWallet, secretKey: charlieSecretKey } = await createAccount(pxe)
    const charlieAddress = charlieWallet.getAddress()
    const charlieBananaInstance = await TokenContract.at(bananaCoin.address, charlieWallet)

    // Get current gas settings
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await bobWallet.getCurrentBaseFees(),
    })

    // Create payment method with Bob's wallet since he's making the transfer
    let paymentMethod = new PrivateFeePaymentMethod(feePayContract.address, bobWallet)

    // Create auth witness for the fee token spending
    // Note: The auth witness is created automatically by the PrivateFeePaymentMethod
    // We don't need to create it manually

    const options: SendMethodOptions = {
      fee: { gasSettings, paymentMethod },
      nonce: Fr.random(),
    }

    //fee juice balance of the fee pay contract
    const feePayContractFeeJuiceBalance = await bobFeeJuiceContractInstance.methods
      .balance_of_public(feePayContract.address)
      .simulate()
    console.log("fee pay contract fee juice balance", feePayContractFeeJuiceBalance)

    // Make the transfer
    const interaction = await bobBananaInstance.methods
      .transfer(charlieAddress, LITTLEMONEY)
      .send(options)
      .wait()

    const fee = interaction.transactionFee

    console.log("interaction", interaction)

    // Verify the transfer worked
    const charlieBananaBalance = await charlieBananaInstance.methods
      .balance_of_private(charlieAddress)
      .simulate()
    expect(charlieBananaBalance).toBe(BigInt(LITTLEMONEY))

    //fee juice balance of the fee pay contract
    const feePayContractFeeJuiceBalance2 = await bobFeeJuiceContractInstance.methods
      .balance_of_public(feePayContract.address)
      .simulate()
    console.log("fee pay contract fee juice balance", feePayContractFeeJuiceBalance)

    if (fee) {
      expect(feePayContractFeeJuiceBalance2).toBe(BigInt(feePayContractFeeJuiceBalance) - fee)
    }
  })

  it.skip("can use FPC to pay for kernel account creation", async () => {
    // Create random secret key for new account

    //fee juice balance of the fee pay contract
    const feePayContractFeeJuiceBalance = await bobFeeJuiceContractInstance.methods
      .balance_of_public(aliceAddress)
      .simulate()
    console.log("fee pay contract fee juice balance", feePayContractFeeJuiceBalance)

    // Create a dummy WebAuthn authenticator for testingbobsSecretKey = Fr.random();
    const jamesSecretKey = Fr.random()
    const jamesPrivateSigningKey = Fq.random()
    const jamesAccountManager = getSchnorrAccount(
      pxe,
      jamesSecretKey,
      jamesPrivateSigningKey,
      Fr.random(),
    )
    const jamesCompleteAddress = jamesAccountManager.getCompleteAddress()
    const jamesAddress = jamesCompleteAddress.address
    const jamesWallet = await jamesAccountManager.getWallet()

    console.log("james wallet", jamesWallet.getAddress())

    await jamesAccountManager.register()

    const paymentMethod = new FeeJuicePaymentMethod(aliceAddress)

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await jamesWallet.getCurrentBaseFees(),
    })

    const options: DeployAccountOptions = {
      fee: { gasSettings, paymentMethod },
      skipPublicDeployment: false,
    }

    console.log("deploying account")

    const tx = await jamesAccountManager.deploy(options).wait()
    const actualFee = tx.transactionFee!
    expect(actualFee).toBeGreaterThan(0n)

    console.log("deployed account")

    //check the fee juice balance of the fee pay contract
    const feePayContractFeeJuiceBalance2 = await bobFeeJuiceContractInstance.methods
      .balance_of_public(aliceAddress)
      .simulate()
    console.log("fee pay contract fee juice balance", feePayContractFeeJuiceBalance2)

    if (actualFee) {
      expect(feePayContractFeeJuiceBalance2).toBe(feePayContractFeeJuiceBalance - actualFee)
    }
  })
})

//do i have to initialize the sequencer address somehow.
