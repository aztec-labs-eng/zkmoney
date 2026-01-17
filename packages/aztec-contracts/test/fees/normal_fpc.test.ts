// Deployment Test for the Sponsor FPC contract

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { deployToken, setupTest } from "../utils/helper.js"
import { profile, shouldProfile } from "../../test/utils/index.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ContractService,
  FeeJuiceBridgingService,
  FPC,
  FPCPaymentType,
  FPCService,
  L1_CHAIN_ID,
  ObsidionWalletTest,
  sendEmptyTxs,
  TESTNET_TIMEOUT,
  TokenContract,
  TokenService,
  Visibility,
} from "../../src"
import {
  ContractInstanceWithAddress,
  getContractClassFromArtifact,
  SendInteractionOptions,
} from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createLogger } from "@aztec/foundation/log"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { Fr } from "@aztec/aztec.js/fields"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { mnemonicToAccount } from "viem/accounts"
import { PrivateFeePaymentMethod } from "../../src/fee/private_fee_payment_method.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { FPCContract } from "../../src/artifacts/FPC.js"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import { FPCContractArtifact } from "@aztec/noir-contracts.js/FPC"
import { PublicFeePaymentMethod } from "../../src/fee/public_fee_payment_method.js"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { createPXE, getPXEConfig } from "@aztec/pxe/server"

// only works with the wonderland token if we add the contact class to the allowlist.
// this is no beuno.

// PhasesValidator.ts in ap.
// Issue is the token and contract class are not whitelisted to be used during setup.
// This has to change, it really limits what people can do.
// They need to start doing all the testing with the Defi-wonderland standards, atm no one uses them.

//allowed_public_setup.ts

// nothing about this in the docs lmao

// allowlist that we need,
// FPC: 0x142bccf1025e0169e3e9e4ea81bf159cf4c4d799d5e122733d824bd04af03fb2,
// Token: 0x197ecfe51ac8a23b013c58ede90841ccf2bf1b14cd2526f4bc000f541227a11e,
// classRegistry: AztecAddress<0x0000000000000000000000000000000000000000000000000000000000000003>,
//   feeJuice: AztecAddress<0x0000000000000000000000000000000000000000000000000000000000000005>,
//   instanceRegistry: AztecAddress<0x0000000000000000000000000000000000000000000000000000000000000002>,
//   multiCallEntrypoint: AztecAddress<0x0000000000000000000000000000000000000000000000000000000000000004>
// FPC2: 0x2309978bb8171340cc8bfc79cc6733d2728dc459732acc1707c4cf695fd7bdac
// token 2: 0x2734c38a3cb3d0415ef682b72e008ef8af451c192afd827407beb2bc343763f7

// TX_PUBLIC_SETUP_ALLOWLIST="I:0x0000000000000000000000000000000000000000000000000000000000000001,I:0x0000000000000000000000000000000000000000000000000000000000000005,C:0x197ecfe51ac8a23b013
// c58ede90841ccf2bf1b14cd2526f4bc000f541227a11e,C:0x142bccf1025e0169e3e9e4ea81bf159cf4c4d799d5e122733d824bd04af03fb2,C:0x2309978bb8171340cc8bfc79cc6733d2728dc459732acc1707c4cf695fd7bdac,C:0x
// 2734c38a3cb3d0415ef682b72e008ef8af451c192afd827407beb2bc343763f7" aztec start --local-network

// SPONSOR FPC: 0x12f8ae11011ebdc78d5911380ad64e8a3d43ab0d853eb7fdba0412e7561f3b3b

// goal here is to create the classes we need.
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1000x less than the amount the wallet has, so we can run the tests multiple times
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"
const INITIAL_BALANCE = 11000000000000000000000000n
const TRANSFER_AMOUNT = 10000000000000000000000n

describe("Normal FPC contract deployment", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let userAccount: BaseAccount
  let options: SendInteractionOptions
  let tokenService: TokenService
  let contractService: ContractService
  let fpc: FPCContract
  let fpcAddress: AztecAddress
  let fpcInstance: ContractInstanceWithAddress | undefined
  let fpcService: FPCService
  let wallet: ObsidionWalletTest
  let l1RpcUrl: string
  let chainId: number
  let l1Clients1: ExtendedViemWalletClient
  let tokenContract: TokenContract
  let tokenInstance: ContractInstanceWithAddress | undefined
  let tokenAddress: AztecAddress
  let portalManager: L1FeeJuicePortalManager
  let feeJuiceContract: FeeJuiceContract
  let fpcArtifact: ContractArtifact

  beforeAll(async () => {
    // delpoy everything first, will use sponsored stuff to deploy first.
    const {
      node: _node,
      pxe: _pxe,
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      feePaymentMethod: _feePaymentMethod,
      deployOptions: _deployOptions,
    } = await setupTest()

    // assign wallet first
    wallet = _wallet
    contractService = _contractService

    // create FPC service instance
    console.log("FPC SERVICE", FPCService)
    fpcService = FPCService.getInstance(wallet, _contractService)

    // tokenService = await TokenService.create(_wallet, _accounts[0])

    deployerAccount = _accounts[0]
    recipientAccount = _accounts[1]
    userAccount = _accounts[2]
    options = _deployOptions

    const token = await deployToken(
      wallet,
      deployerAccount.getAddress(),
      recipientAccount.getAddress(),
      INITIAL_BALANCE,
      undefined,
      "Test Token",
      "TT",
      18n,
      _deployOptions,
    )
    tokenContract = token.contract
    tokenInstance = token.instance
    tokenAddress = tokenContract.address
    console.log("token address: ", tokenAddress)

    const tokenClassId2 = (await getContractClassFromArtifact(token.artifact)).id
    console.log("tokenClassId2: ", tokenClassId2)

    //register the token contract with the wallet
    await wallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: token.artifact,
    })
    await wallet.pxe.registerContractClass(token.artifact)

    //token class ID
    const tokenClassId = (await getContractClassFromArtifact(TokenContractArtifact)).id
    const fpcClassId = (await getContractClassFromArtifact(FPCContractArtifact)).id
    const ProtocolContractAddress = await wallet.node.getProtocolContractAddresses()
    console.log("ProtocolContractAddress: ", ProtocolContractAddress)
    console.log("tokenClassId: ", tokenClassId)
    console.log("fpcClassId: ", fpcClassId)
  })

  it("should deploy the fpc contract", async () => {
    fpcArtifact = await contractService.getArtifactForContract(FPC.FPC_CONTRACT)
    const fpcClassId = (await getContractClassFromArtifact(fpcArtifact)).id
    console.log("fpcClassId2: ", fpcClassId)

    const deploy = FPCContract.deploy(
      wallet,
      fpcArtifact,
      tokenAddress,
      deployerAccount.getAddress(),
    )
      .send({
        from: deployerAccount.getAddress(),
      })
      .deployed({
        timeout: TESTNET_TIMEOUT,
      })

    expect(deploy).toBeDefined()
    fpcAddress = (await deploy).address
    console.log("fpc address: ", fpcAddress)

    fpcInstance = await wallet.node.getContract(fpcAddress)

    if (!fpcInstance) {
      throw new Error("fpcInstance is undefined")
    }
    await wallet.pxe.registerContract({
      instance: fpcInstance,
      artifact: fpcArtifact,
    })
    await wallet.pxe.registerContractClass(fpcArtifact)
  })

  it("should fund the fpc contract with fee juice", async () => {
    const hdAccount1 = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })

    l1Clients1 = createExtendedL1Client(
      [L1_RPC_URL],
      hdAccount1,
      createEthereumChain([L1_RPC_URL], L1_CHAIN_ID.LOCAL).chainInfo,
    )

    expect(l1Clients1).toBeDefined()
    // This test account is preloaded with fee juice?

    portalManager = await L1FeeJuicePortalManager.new(
      wallet.node,
      l1Clients1,
      createLogger("FeeJuice"),
    )
    expect(portalManager).toBeDefined()

    const l1FeeJuiceBalance = await portalManager
      .getTokenManager()
      .getL1TokenBalance(l1Clients1.account.address)
    console.log("L1 Fee Juice Balance:", l1FeeJuiceBalance)
    // expect(l1FeeJuiceBalance).toBeGreaterThan(FEE_JUICE_AMOUNT)
    expect(l1FeeJuiceBalance).toBeDefined()

    const result = await portalManager.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, true)

    // send 2 empty transactions, this takes roughly 2 blocks
    await sendEmptyTxs(wallet, deployerAccount, 2)

    await waitForL1ToL2MessageReady(wallet.node, Fr.fromHexString(result.messageHash), {
      timeoutSeconds: 120,
      forPublicConsumption: true,
    })

    expect(result.claimAmount).toBe(FEE_JUICE_AMOUNT)
    expect(result.claimSecret).toBeDefined()
    expect(result.messageHash).toBeDefined()
    expect(result.messageLeafIndex).toBeDefined()

    // get the feejuice contract
    feeJuiceContract = FeeJuiceContract.at(
      (await wallet.node.getProtocolContractAddresses()).feeJuice,
      wallet,
    )
    const claim = await feeJuiceContract.methods
      .claim(fpcAddress, result.claimAmount, result.claimSecret, result.messageLeafIndex)
      .send({
        from: deployerAccount.getAddress(),
      })
      .wait()
    expect(claim).toBeDefined()

    //query the balance of the FPC
    const balance = await feeJuiceContract.methods.balance_of_public(fpcAddress).simulate({
      from: deployerAccount.getAddress(),
    })
    expect(balance).toBe(FEE_JUICE_AMOUNT)
  })

  it("should pay for a private tx using the fpc", async () => {
    //get the balance of the recipient
    const balance = await tokenContract
      .withWallet(wallet)
      .methods.balance_of_private(recipientAccount.getAddress())
      .simulate({ from: recipientAccount.getAddress() })
    expect(balance).toBe(INITIAL_BALANCE)

    //simulate the fpc accepted asset
    const acceptedAsset = await FPCContract.at(fpcAddress, fpcArtifact, wallet)
      .methods.get_accepted_asset()
      .simulate({
        from: deployerAccount.getAddress(),
      })
    console.log("accepted asset: ", acceptedAsset)

    console.log("recipient balance: ", balance)
    console.log("fpc address: ", fpcAddress)
    console.log("token address: ", tokenAddress)
    //create the private fee payment method
    const privateFeePaymentMethod = new PrivateFeePaymentMethod(
      fpcAddress,
      recipientAccount.getAddress(),
      wallet,
      GasSettings.default({
        maxFeesPerGas: (await wallet.node.getCurrentBaseFees()).mul(1.5),
      }),
    )

    const acceptedAsset2 = await privateFeePaymentMethod.getAsset()
    console.log("accepted asset2: ", acceptedAsset2)

    const sendoptions = {
      from: recipientAccount.getAddress(),
      fee: {
        paymentMethod: privateFeePaymentMethod,
      },
    }

    // payment from recipient to deployer
    const transferMethod = tokenContract
      .withWallet(wallet)
      .methods.transfer_private_to_public(
        recipientAccount.getAddress(),
        recipientAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )

    if (shouldProfile()) await profile(transferMethod, sendoptions)

    const transfer = await transferMethod.send(sendoptions).wait()
    expect(transfer).toBeDefined()
    console.log("transfer: ", transfer)

    //get the balance of the deployer
    const balanceAfter = await tokenContract
      .withWallet(wallet)
      .methods.balance_of_public(recipientAccount.getAddress())
      .simulate({ from: recipientAccount.getAddress() })
    expect(balanceAfter).toBeLessThan(INITIAL_BALANCE - TRANSFER_AMOUNT)
    console.log("recipient balance: ", balanceAfter)

    //get the balance of the FPC
    const fpcBalance = await feeJuiceContract.methods.balance_of_public(fpcAddress).simulate({
      from: deployerAccount.getAddress(),
    })
    expect(fpcBalance).toBeLessThan(FEE_JUICE_AMOUNT)
  })

  it("should pay with a public fee payment method", async () => {
    // not sure if this will work without the account being deployed first.

    const balanceBefore = await tokenContract
      .withWallet(wallet)
      .methods.balance_of_public(recipientAccount.getAddress())
      .simulate({ from: recipientAccount.getAddress() })

    console.log("balance before: ", balanceBefore)
    //fpc feejuice balance
    const fpcFeeJuiceBalance = await feeJuiceContract.methods
      .balance_of_public(fpcAddress)
      .simulate({
        from: deployerAccount.getAddress(),
      })
    console.log("fpc fee juice balance: ", fpcFeeJuiceBalance)

    const publicFeePaymentMethod = new PublicFeePaymentMethod(
      fpcAddress,
      recipientAccount.getAddress(),
      wallet,
      GasSettings.default({
        maxFeesPerGas: (await wallet.node.getCurrentBaseFees()).mul(1.5),
      }),
    )

    const paymentMethod = tokenContract
      .withWallet(wallet)
      .methods.transfer_private_to_public(
        recipientAccount.getAddress(),
        deployerAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )

    if (shouldProfile())
      await profile(paymentMethod, {
        from: recipientAccount.getAddress(),
        fee: { paymentMethod: publicFeePaymentMethod },
      })

    const payment = await paymentMethod
      .send({ from: recipientAccount.getAddress(), fee: { paymentMethod: publicFeePaymentMethod } })
      .wait()

    expect(payment).toBeDefined()
    console.log("payment: ", payment)

    const balanceAfter2 = await tokenContract
      .withWallet(wallet)
      .methods.balance_of_public(recipientAccount.getAddress())
      .simulate({ from: recipientAccount.getAddress() })
    console.log("balance after2: ", balanceAfter2)
    expect(balanceAfter2).toBeLessThan(balanceBefore)

    const fpcFeeJuiceBalance2 = await feeJuiceContract.methods
      .balance_of_public(fpcAddress)
      .simulate({
        from: deployerAccount.getAddress(),
      })
    console.log("fpc fee juice balance2: ", fpcFeeJuiceBalance2)
    expect(fpcFeeJuiceBalance2).toBeLessThan(fpcFeeJuiceBalance)
  })

  describe("deploying multiple FPC contracts", () => {
    it("should deploy the USDC FPC contract", async () => {
      // this is a full e2e flow of using a private fpc to pay for transaction

      //deploy usdc token
      const usdc = await deployToken(
        wallet,
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        INITIAL_BALANCE,
        undefined,
        "USDC",
        "USDC",
        18n,
        options,
      )
      expect(usdc).toBeDefined()

      //deploy usdc fpc
      const usdcFPC = await fpcService.deployFPC(
        usdc.contract.address,
        recipientAccount.getAddress(),
        FPCPaymentType.USDC,
        options,
      )
      expect(usdcFPC).toBeDefined()

      fpcService = FPCService.getInstance(wallet, contractService)

      const l1Client = FeeJuiceBridgingService.createL1ClientFromMnemonic(
        MNEMONIC,
        0,
        L1_RPC_URL,
        L1_CHAIN_ID.LOCAL,
      )

      //fund usdc fpc with fee juice
      // Initialize bridging service
      const feebridgingService = FeeJuiceBridgingService.getInstance(
        wallet,
        l1Client,
        L1_RPC_URL,
        L1_CHAIN_ID.LOCAL,
      )

      //bridge fee juice to usdc fpc
      const bridgeResult = await feebridgingService.bridgeAndClaim(
        FEE_JUICE_AMOUNT,
        usdcFPC.address,
        recipientAccount.getAddress(),
        true,
        undefined,
        recipientAccount,
      )
      expect(bridgeResult).toBeDefined()

      //check the balance of the fpc
      const fpcBalance = await feebridgingService.getL2Balance(
        usdcFPC.address,
        recipientAccount.getAddress(),
      )
      expect(fpcBalance).toBe(FEE_JUICE_AMOUNT)

      //send transaction with this fpc as the payment method
      const sendoptions = await fpcService.createFeePaymentMethod(
        Visibility.PRIVATE,
        FPCPaymentType.USDC,
        recipientAccount.getAddress(),
      )

      const transferMethod = usdc.contract
        .withWallet(wallet)
        .methods.transfer_private_to_public(
          recipientAccount.getAddress(),
          recipientAccount.getAddress(),
          TRANSFER_AMOUNT,
          0,
        )
        .send(sendoptions)
        .wait()
      expect(transferMethod).toBeDefined()

      //now a public to public transfer
      const publicPayment = await fpcService.createFeePaymentMethod(
        Visibility.PUBLIC,
        FPCPaymentType.USDC,
        recipientAccount.getAddress(),
      )

      const publicTransferMethod = usdc.contract
        .withWallet(wallet)
        .methods.transfer_public_to_public(
          recipientAccount.getAddress(),
          deployerAccount.getAddress(),
          TRANSFER_AMOUNT,
          0,
        )
        .send(publicPayment)
        .wait()
      expect(publicTransferMethod).toBeDefined()
    })
  })
})
