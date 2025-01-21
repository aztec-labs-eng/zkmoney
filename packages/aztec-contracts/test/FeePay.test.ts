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
import {
  deployAndGetKernelAccountWallet,
  getKernelAccountWalletWithKey,
} from "../src/kernel/index.js"
import { KernelAccountContract } from "../src/artifacts/KernelAccount.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { FPCContract, FPCContractArtifact } from "@aztec/noir-contracts.js/FPC"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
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
  deriveMasterIncomingViewingSecretKey,
  EthAddress,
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
  let pxe1: PXE
  let pxe2: PXE
  let aztecNode1: AztecNode
  let aztecNode2: AztecNode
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

  const { PXE_URL = "http://localhost:8080" } = process.env
  const { PXE_URL2 = "http://localhost:8081" } = process.env

  beforeAll(async () => {
    pxe1 = await setupSandbox(PXE_URL)
    pxe2 = await setupSandbox(PXE_URL2)

    aztecNode1 = await createAztecNode(PXE_URL)
    aztecNode2 = await createAztecNode(PXE_URL2)

    await aztecNode1.setConfig({
      feeRecipient: aliceAddress,
    })

    //l1 contract addresses
    const l1ContractAddresses = (await pxe1.getNodeInfo()).l1ContractAddresses
    feeJuicePortalAddress = l1ContractAddresses.feeJuicePortalAddress

    // Create accounts
    console.log(l1ContractAddresses)
    // Create accounts
    const { wallet: aliceWall, secretKey } = await createAccount(pxe1)
    aliceSecretKey = secretKey
    aliceWallet = aliceWall
    aliceAddress = aliceWallet.getAddress()

    //bob is going to be on pxe 2
    const { wallet: bobWall, secretKey: bobSecretKey } = await createAccount(pxe2)
    bobWallet = bobWall
    bobAddress = bobWallet.getAddress()

    // Initialize with alice's secret key for L1 operations
    await t.initialize(pxe1, aztecNode1, "http://localhost:8545", 31337, aliceWallet)

    // Initialize the feeJuiceBridgeTestHarness from the FeesTest instance
    feeJuiceBridgeTestHarness = t.feeJuiceBridgeTestHarness

    // Get FeeJuice contract info
    const {
      protocolContractAddresses: { feeJuice: feeJuiceAddress },
    } = await pxe1.getPXEInfo()
    const info = await pxe1.getPXEInfo()
    console.log(info)
    aliceFeeJuiceContractInstance = await FeeJuiceContract.at(feeJuiceAddress, aliceWallet)
    bobFeeJuiceContractInstance = await FeeJuiceContract.at(feeJuiceAddress, bobWallet)

    // Deploy tokens

    console.log("deploying banana coin")
    console.log("aliceWallet", aliceWallet.getAddress())
    let {
      contract,
      instance: bananaCoinInstance,
      artifact: bananaCoinArtifact,
    } = await deployToken(aliceWallet, BigInt(MONEY), logger, "Banana", "BAN", 18, pxe1)
    bananaCoin = contract
    console.log("deployed banana coin x")

    const {
      contract: feeToken,
      instance: feeTokenInstance,
      artifact: feeTokenArtifact,
    } = await deployToken(aliceWallet, BigInt(MONEY), logger, "FeeToken", "FT", 18, pxe1)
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
    const feePayInstance = feePayContractDeployment.getInstance()
    feePayContract = await feePayContractDeployment.send().deployed()
    console.log("deployed fee pay contract x")

    //mint bob a bunch of the tokens to pay the fee with.

    //make instance for alice
    aliceBananaInstance = await TokenContract.at(bananaCoin.address, aliceWallet)
    aliceFeeTokenInstance = await TokenContract.at(feeToken.address, aliceWallet)
    aliceFeePayContractInstance = await FPCContract.at(feePayContract.address, aliceWallet)

    //make instances for bob, he is on pxe 2, the token account needs to be registered on pxe2

    await pxe2.registerContract({ instance: bananaCoinInstance, artifact: bananaCoinArtifact })
    await pxe2.registerContract({ instance: feeTokenInstance, artifact: feeTokenArtifact })
    await pxe2.registerContract({ instance: feePayInstance, artifact: FPCContractArtifact })

    bobBananaInstance = await TokenContract.at(bananaCoin.address, bobWallet)
    bobFeeTokenInstance = await TokenContract.at(feeToken.address, bobWallet)
    bobFeePayContractInstance = await FPCContract.at(feePayContract.address, bobWallet)

    //alice needs to register bob as contact and vice versa

    await pxe1.registerSender(bobAddress)
    await pxe2.registerSender(aliceAddress)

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

    try {
      // call initializer
      await aliceFeeJuiceContractInstance.methods.set_portal(feeJuicePortalAddress).send().wait()
      console.log("set portal")
    } catch (e) {
      console.log("error", e)
    }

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
    console.log("fee", fee)

    //alice fee juice balance
    const aliceFeeJuiceBalance = await aliceFeeJuiceContractInstance.methods
      .balance_of_public(aliceAddress)
      .simulate()
    console.log("alice fee juice balance", aliceFeeJuiceBalance)

    expect(aliceFeeJuiceBalance).toBe(BigInt(MONEYMONEY) - fee!)
  })

  it("mint bob fee juice", async () => {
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
  it("can use the FPC", async () => {
    //make new account called charlie
    const { wallet: charlieWallet, secretKey: charlieSecretKey } = await createAccount(pxe2)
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
    console.log("fee pay contract fee juice ", feePayContractFeeJuiceBalance)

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

    const bobfeeJuice = await bobFeeJuiceContractInstance.methods
      .balance_of_public(bobAddress)
      .simulate()
    console.log("bob fee juice balance", bobfeeJuice)
    if (fee) {
      expect(feePayContractFeeJuiceBalance2).toBe(BigInt(feePayContractFeeJuiceBalance) - fee)
    }
  })

  it("can use FPC to pay for kernel account creation", async () => {
    // Create random secret key for new account

    //fee juice balance of the fee pay contract
    const feePayContractFeeJuiceBalance = await aliceFeeJuiceContractInstance.methods
      .balance_of_public(aliceAddress)
      .simulate()
    console.log("alice  fee juice balance 2", feePayContractFeeJuiceBalance)

    // Create a dummy WebAuthn authenticator for testingbobsSecretKey = Fr.random();
    const jamesSecretKey = Fr.random()
    const jamesPrivateSigningKey = Fq.random()
    const jamesAccountManager = getSchnorrAccount(
      pxe2,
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

    //authwit from first pxe send to second

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await pxe1.getCurrentBaseFees(),
    })

    const options: DeployAccountOptions = {
      fee: { gasSettings, paymentMethod },
      skipPublicDeployment: false,
    }

    console.log("deploying account")

    const tx = await jamesAccountManager.deploy(options).wait() //should fail
    const actualFee = tx.transactionFee!
    expect(actualFee).toBeGreaterThan(0n)
    console.log("deployed account")

    //check the fee juice balance of the fee pay contract
    const feePayContractFeeJuiceBalance2 = await aliceFeeJuiceContractInstance.methods
      .balance_of_public(aliceAddress)
      .simulate()
    console.log("alice fee juice balance 3", feePayContractFeeJuiceBalance2)

    if (actualFee) {
      expect(feePayContractFeeJuiceBalance2).toBe(feePayContractFeeJuiceBalance - actualFee)
    }
  })

  it("account on PXE1 can pay for account creation on PXE2", async () => {
    // Create a new account on PXE1 that will pay for the gas
    const { wallet: gasPayerWallet, secretKey: gasPayerSecretKey } = await createAccount(pxe1)
    const gasPayerAddress = gasPayerWallet.getAddress()

    // Give gas payer some fee juice to pay for fees
    const { claimAmount, claimSecret, messageLeafIndex } = await t.bridgeFeeJuiceOnL1(
      BigInt(MONEYMONEY),
      gasPayerAddress,
      true,
      true,
      5000,
    )

    // Force block creation and claim tokens
    await aliceFeeJuiceContractInstance.methods.check_balance(0n).send().wait()
    await aliceFeeJuiceContractInstance.methods.check_balance(0n).send().wait()

    const {
      protocolContractAddresses: { feeJuice: feeJuiceAddress },
    } = await pxe1.getPXEInfo()

    const gasPayerFeeJuiceInstance = await FeeJuiceContract.at(feeJuiceAddress, gasPayerWallet)
    await gasPayerFeeJuiceInstance.methods
      .claim(gasPayerAddress, claimAmount, claimSecret, messageLeafIndex)
      .send()
      .wait()

    // Verify gas payer has fee juice
    const gasPayerBalance = await gasPayerFeeJuiceInstance.methods
      .balance_of_public(gasPayerAddress)
      .simulate()
    console.log("Gas payer fee juice balance:", gasPayerBalance.toString())
    expect(gasPayerBalance).toBe(BigInt(MONEYMONEY))

    // Create new account on PXE2 (not yet registered)
    const newAccountSecretKey = Fr.random()
    const newAccountPrivateSigningKey = Fq.random()
    const newAccountManager = getSchnorrAccount(
      pxe2,
      newAccountSecretKey,
      newAccountPrivateSigningKey,
      Fr.random(),
    )
    const newAccountAddress = newAccountManager.getCompleteAddress().address

    // Register the account structure but don't deploy yet
    await newAccountManager.register()

    // Create payment method using gas payer's address
    const paymentMethod = new FeeJuicePaymentMethod(gasPayerAddress)

    // Get current gas settings
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await pxe2.getCurrentBaseFees(),
    })

    const options: DeployAccountOptions = {
      fee: { gasSettings, paymentMethod },
      skipPublicDeployment: false,
    }

    // Deploy the account using gas payer's fee juice
    console.log("Deploying new account...")
    const tx = await newAccountManager.deploy(options).wait()
    const actualFee = tx.transactionFee!
    expect(actualFee).toBeGreaterThan(0n)

    // Verify the account was deployed successfully
    const newAccountWallet = await newAccountManager.getWallet()
    expect(newAccountWallet.getAddress()).toEqual(newAccountAddress)

    // Verify gas was paid by gas payer
    const gasPayerBalanceAfter = await gasPayerFeeJuiceInstance.methods
      .balance_of_public(gasPayerAddress)
      .simulate()
    expect(gasPayerBalanceAfter).toBe(gasPayerBalance - actualFee)

    console.log("New account successfully deployed using gas payer's fee juice")
  })
})

//do i have to initialize the sequencer address somehow.
