// Test for FPCService - demonstrates deploying FPCs, tokens, and making payments
// This test shows how all services work together: FPCService, ContractService, and TokenService

import { beforeAll, it, describe, expect } from "vitest"
import { deployTestToken, setupTest } from "../utils/helper.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ContractService,
  FPCPaymentType,
  FPCService,
  getSponsoredFeePaymentMethod,
  L1_CHAIN_ID,
  ObsidionWalletTest,
  sendEmptyTxs,
  TokenContract,
  TokenService,
  Visibility,
} from "../../src"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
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
import { profile, shouldProfile } from "../../test/utils/index.js"

const FEE_JUICE_AMOUNT = 1000000000000000000000n
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"
const INITIAL_BALANCE = 11000000000000000000000000n
const TRANSFER_AMOUNT = 100000000000000000000n

describe("FPCService Integration Test", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let senderAccount: BaseAccount
  let contractService: ContractService
  let fpcService: FPCService
  let tokenService: TokenService
  let wallet: ObsidionWalletTest
  let deployOptions: SendInteractionOptions

  // USDC-related variables
  let usdcToken: TokenContract
  let usdcTokenAddress: AztecAddress
  let usdcFPCAddress: AztecAddress

  // EURC-related variables
  let eurcToken: TokenContract
  let eurcTokenAddress: AztecAddress
  let eurcFPCAddress: AztecAddress

  // Fee juice for funding FPCs
  let feeJuiceContract: FeeJuiceContract
  let l1Clients: ExtendedViemWalletClient
  let portalManager: L1FeeJuicePortalManager

  beforeAll(async () => {
    const {
      node: _node,
      pxe: _pxe,
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      feePaymentMethod: _feePaymentMethod,
      deployOptions: _deployOptions,
    } = await setupTest()

    contractService = ContractService.getInstance()
    fpcService = FPCService.getInstance(_wallet, contractService)

    deployerAccount = _accounts[0]
    recipientAccount = _accounts[1]
    senderAccount = _accounts[2]
    deployOptions = _deployOptions
    wallet = _wallet

    // Setup L1 client for fee juice bridging
    const hdAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
    l1Clients = createExtendedL1Client(
      [L1_RPC_URL],
      hdAccount,
      createEthereumChain([L1_RPC_URL], L1_CHAIN_ID.LOCAL).chainInfo,
    )

    portalManager = await L1FeeJuicePortalManager.new(
      wallet.node,
      l1Clients,
      createLogger("FeeJuice"),
    )

    feeJuiceContract = FeeJuiceContract.at(
      (await wallet.node.getProtocolContractAddresses()).feeJuice,
      wallet,
    )
  })

  describe("Deploy tokens and FPCs", () => {
    it("should deploy USDC token", async () => {
      const usdc = await deployTestToken(
        wallet,
        deployerAccount.getAddress(),
        senderAccount.getAddress(),
        INITIAL_BALANCE,
        undefined,
        "USD Coin",
        "USDC",
        6n,
        deployOptions,
      )

      expect(usdc).toBeDefined()
      usdcToken = usdc.contract
      console.log("usdcToken: ", usdc.instance.currentContractClassId)
      usdcTokenAddress = usdc.contract.address
      console.log("USDC Token deployed at:", usdcTokenAddress.toString())
    })

    it("should deploy USDC FPC using FPCService", async () => {
      // in this case, payment is sponsored
      const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: {
          paymentMethod: sponsoredFeePaymentMethod,
        },
      }

      const usdcFPC = await fpcService.deployFPC(
        usdcTokenAddress,
        deployerAccount.getAddress(),
        FPCPaymentType.USDC,
        sendOptions,
      )

      expect(usdcFPC).toBeDefined()
      expect(usdcFPC.address).toBeDefined()
      expect(usdcFPC.assetAddress).toEqual(usdcTokenAddress)
      expect(usdcFPC.paymentType).toBe(FPCPaymentType.USDC)

      usdcFPCAddress = usdcFPC.address
      console.log("USDC FPC deployed at:", usdcFPCAddress.toString())

      // Verify we can retrieve it from the service (uses ContractService storage)
      const retrievedAddress = await contractService.getFPCContractAddress(FPCPaymentType.USDC)
      expect(retrievedAddress).toEqual(usdcFPCAddress)

      // Verify full details
      const retrievedFPC = await fpcService.getFPC(
        FPCPaymentType.USDC,
        deployerAccount.getAddress(),
      )
      expect(retrievedFPC?.address).toEqual(usdcFPCAddress)
      expect(retrievedFPC?.assetAddress).toEqual(usdcTokenAddress)
    })

    it("should fund USDC FPC with fee juice", async () => {
      const result = await portalManager.bridgeTokensPublic(usdcFPCAddress, FEE_JUICE_AMOUNT, true)

      await sendEmptyTxs(wallet, deployerAccount, 2)

      await waitForL1ToL2MessageReady(wallet.node, Fr.fromHexString(result.messageHash), {
        timeoutSeconds: 120,
        forPublicConsumption: true,
      })

      const claim = await feeJuiceContract.methods
        .claim(usdcFPCAddress, result.claimAmount, result.claimSecret, result.messageLeafIndex)
        .send({ from: deployerAccount.getAddress() })
        .wait()

      expect(claim).toBeDefined()

      const balance = await feeJuiceContract.methods
        .balance_of_public(usdcFPCAddress)
        .simulate({ from: deployerAccount.getAddress() })

      expect(balance).toBe(FEE_JUICE_AMOUNT)
      console.log("USDC FPC funded with fee juice:", balance.toString())
    })

    it("should deploy EURC token", async () => {
      const eurc = await deployTestToken(
        wallet,
        deployerAccount.getAddress(),
        senderAccount.getAddress(),
        INITIAL_BALANCE,
        undefined,
        "Euro Coin",
        "EURC",
        6n,
        deployOptions,
      )

      expect(eurc).toBeDefined()
      eurcToken = eurc.contract
      eurcTokenAddress = eurc.contract.address
      console.log("EURC Token deployed at:", eurcTokenAddress.toString())
    })

    it("should deploy EURC FPC using FPCService", async () => {
      const eurcFPC = await fpcService.deployFPC(
        eurcTokenAddress,
        deployerAccount.getAddress(),
        FPCPaymentType.EURC,
        { from: deployerAccount.getAddress() },
      )

      expect(eurcFPC).toBeDefined()
      expect(eurcFPC.address).toBeDefined()
      expect(eurcFPC.assetAddress).toEqual(eurcTokenAddress)
      expect(eurcFPC.paymentType).toBe(FPCPaymentType.EURC)

      eurcFPCAddress = eurcFPC.address
      console.log("EURC FPC deployed at:", eurcFPCAddress.toString())
    })

    it("should fund EURC FPC with fee juice", async () => {
      const result = await portalManager.bridgeTokensPublic(eurcFPCAddress, FEE_JUICE_AMOUNT, true)

      await sendEmptyTxs(wallet, deployerAccount, 2)

      await waitForL1ToL2MessageReady(wallet.node, Fr.fromHexString(result.messageHash), {
        timeoutSeconds: 120,
        forPublicConsumption: true,
      })

      const claim = await feeJuiceContract.methods
        .claim(eurcFPCAddress, result.claimAmount, result.claimSecret, result.messageLeafIndex)
        .send({ from: deployerAccount.getAddress() })
        .wait()

      expect(claim).toBeDefined()

      const balance = await feeJuiceContract.methods
        .balance_of_public(eurcFPCAddress)
        .simulate({ from: deployerAccount.getAddress() })

      expect(balance).toBe(FEE_JUICE_AMOUNT)
      console.log("EURC FPC funded with fee juice:", balance.toString())
    })
  })

  describe("Token transfers using FPC payments", () => {
    it("should make USDC transfer with private fee payment using USDC FPC", async () => {
      const balanceBefore = await usdcToken
        .withWallet(wallet)
        .methods.balance_of_private(senderAccount.getAddress())
        .simulate({ from: senderAccount.getAddress() })

      console.log("Sender USDC balance before:", balanceBefore.toString())
      expect(balanceBefore).toBe(INITIAL_BALANCE)

      // Create fee payment method using the USDC FPC
      const feePaymentOptions = await fpcService.createFeePaymentMethod(
        Visibility.PRIVATE,
        FPCPaymentType.USDC,
        senderAccount.getAddress(),
      )

      const transferMethod = usdcToken
        .withWallet(wallet)
        .methods.transfer_private_to_private(
          senderAccount.getAddress(),
          recipientAccount.getAddress(),
          TRANSFER_AMOUNT,
          0,
        )

      if (shouldProfile()) await profile(transferMethod, feePaymentOptions)

      const transfer = await transferMethod.send(feePaymentOptions).wait()

      expect(transfer).toBeDefined()
      expect(transfer.status).toBe("success")
      console.log("Transfer successful:", transfer.txHash.toString())

      const balanceAfter = await usdcToken
        .withWallet(wallet)
        .methods.balance_of_private(senderAccount.getAddress())
        .simulate({ from: senderAccount.getAddress() })

      console.log("Sender USDC balance after:", balanceAfter.toString())
      expect(balanceAfter).toBeLessThan(balanceBefore)
    })

    it("should make EURC transfer with public fee payment using EURC FPC", async () => {
      // First, convert some private EURC to public for the sender
      const convertTx = await eurcToken
        .withWallet(wallet)
        .methods.transfer_private_to_public(
          senderAccount.getAddress(),
          senderAccount.getAddress(),
          TRANSFER_AMOUNT * 2n,
          0,
        )
        .send({ from: senderAccount.getAddress() })
        .wait()

      expect(convertTx.status).toBe("success")

      const publicBalanceBefore = await eurcToken
        .withWallet(wallet)
        .methods.balance_of_public(senderAccount.getAddress())
        .simulate({ from: senderAccount.getAddress() })

      console.log("Sender EURC public balance before:", publicBalanceBefore.toString())

      // Create fee payment method using the EURC FPC
      const feePaymentOptions = await fpcService.createFeePaymentMethod(
        Visibility.PUBLIC,
        FPCPaymentType.EURC,
        senderAccount.getAddress(),
      )

      const transferMethod = eurcToken
        .withWallet(wallet)
        .methods.transfer_public_to_public(
          senderAccount.getAddress(),
          recipientAccount.getAddress(),
          TRANSFER_AMOUNT,
          0,
        )

      if (shouldProfile()) await profile(transferMethod, feePaymentOptions)

      const transfer = await transferMethod.send(feePaymentOptions).wait()

      expect(transfer).toBeDefined()
      expect(transfer.status).toBe("success")
      console.log("Transfer successful:", transfer.txHash.toString())

      const publicBalanceAfter = await eurcToken
        .withWallet(wallet)
        .methods.balance_of_public(senderAccount.getAddress())
        .simulate({ from: senderAccount.getAddress() })

      console.log("Sender EURC public balance after:", publicBalanceAfter.toString())
      expect(publicBalanceAfter).toBeLessThan(publicBalanceBefore)
    })

    it("should verify FPC fee juice was consumed", async () => {
      const usdcFPCBalance = await feeJuiceContract.methods
        .balance_of_public(usdcFPCAddress)
        .simulate({ from: deployerAccount.getAddress() })

      const eurcFPCBalance = await feeJuiceContract.methods
        .balance_of_public(eurcFPCAddress)
        .simulate({ from: deployerAccount.getAddress() })

      console.log("USDC FPC fee juice balance:", usdcFPCBalance.toString())
      console.log("EURC FPC fee juice balance:", eurcFPCBalance.toString())

      expect(usdcFPCBalance).toBeLessThan(FEE_JUICE_AMOUNT)
      expect(eurcFPCBalance).toBeLessThan(FEE_JUICE_AMOUNT)
    })
  })

  describe("TokenService integration with FPCService", () => {
    it("should use TokenService to check balances and make transfers with FPC", async () => {
      tokenService = await TokenService.create(wallet, senderAccount)

      // Get USDC balance using TokenService
      const usdcBalance = await tokenService.getPrivateBalance(
        usdcTokenAddress,
        senderAccount.getAddress(),
      )
      console.log("TokenService USDC private balance:", usdcBalance.toString())
      expect(usdcBalance).toBeGreaterThan(0n)

      // Get EURC public balance using TokenService
      const eurcPublicBalance = await tokenService.getPublicBalance(
        eurcTokenAddress,
        senderAccount.getAddress(),
      )
      console.log("TokenService EURC public balance:", eurcPublicBalance.toString())
      expect(eurcPublicBalance).toBeGreaterThan(0n)

      // Make a private USDC transfer using TokenService with USDC FPC
      const feePaymentOptions = await fpcService.createFeePaymentMethod(
        Visibility.PRIVATE,
        FPCPaymentType.USDC,
        senderAccount.getAddress(),
      )

      const balanceBefore = await tokenService.getPrivateBalance(
        usdcTokenAddress,
        senderAccount.getAddress(),
      )

      const transferMethod = usdcToken
        .withWallet(wallet)
        .methods.transfer_private_to_private(
          senderAccount.getAddress(),
          recipientAccount.getAddress(),
          TRANSFER_AMOUNT,
          0,
        )

      if (shouldProfile()) await profile(transferMethod, feePaymentOptions)

      const transferTx = await transferMethod.send(feePaymentOptions).wait()

      expect(transferTx).toBeDefined()
      expect(transferTx.status).toBe("success")
      console.log("TokenService transfer successful:", transferTx.txHash.toString())

      // Verify balance changed using TokenService
      const balanceAfter = await tokenService.getPrivateBalance(
        usdcTokenAddress,
        senderAccount.getAddress(),
      )
      expect(balanceAfter).toBeLessThan(balanceBefore)
      console.log("Balance decreased by:", (balanceBefore - balanceAfter).toString())

      // Get both balances at once using TokenService
      const balances = await tokenService.getBalances(
        [usdcTokenAddress],
        senderAccount,
      )
      console.log(
        "USDC balances - Public:",
        balances[usdcTokenAddress.toString()].publicBalance,
        "Private:",
        balances[usdcTokenAddress.toString()].privateBalance,
      )
      expect(balances.privateBalance).toEqual(balanceAfter)
    })
  })
})
