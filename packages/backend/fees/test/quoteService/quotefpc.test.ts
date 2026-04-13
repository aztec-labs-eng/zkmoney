// When i get back from lunch, will do this integration test
// then will test the interface for running out of credits and switching
// then we good.

// todo: check the interface i just changed, for the FPC top up
/**
 * Integration test for QuoteFPC contract with L1 EnrollmentPortal.
 *
 * Full pipeline:
 * 1. Deploy QuoteFPC to Aztec sandbox
 * 2. Fund FPC with fee juice
 * 3. Get quote from quote service
 * 4. Send tokens to the deployer
 *
 * Requires a running Aztec sandbox + Anvil.
 */

// There is a big issue with paying with the same asset as you are sending in private.
// The issue is having one large note and spending in the non-revert phase and then again in the revertable phase.
// drains balance?

// having the notes split into smaller chunks fixes this issue.

// but i wonder what acc happens to the tokens here, do they get lost forever, or are they recoverable.

// if u have enough for the fee but not enough for the transfer, the transfer fails as expected.

// to do more debugging, you could use another pxe and query the notes to see if its a pxe issue

import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  L1_CHAIN_ID,
  getSponsoredFeePaymentMethod,
  getSponsoredFPCInstance,
  FPCPaymentType,
  QuoteFPCFeePaymentMethod,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData, InitialAccountData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import {
  Contract,
  ContractInstanceWithAddress,
  SendInteractionOptions,
} from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

import { ObsidionWalletTest } from "@obsidion/sdk/test"
import { deployTestToken } from "../../../../aztec-contracts/test/utils/helper.js"
import { ApprovalSigner } from "../../src/appAttest/approvalSigner.js"

import dotenv from "dotenv"
import { GasSettings } from "@aztec/stdlib/gas"
import { FPCManager } from "../../src/FPCManager.js"
import { RegisteredFPC } from "../../src/FPCDeployer.js"
import { QuoteResponse } from "../../src/quoteService/quoteService.js"
import { StaticPriceProvider } from "../../src/quoteService/priceProvider.js"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { ObsidionFPCService } from "../../src/ObsidionFPC/ObsidionFPCService.js"
import { ObsidionSigner } from "../../src/ObsidionFPC/ObsidionSigner.js"

dotenv.config()

const __dirname = dirname(fileURLToPath(import.meta.url))

const SANDBOX_URL = "http://localhost:8080"
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e18
const INITIAL_BALANCE = 100000000000000000000000000000n
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"
const MIN_BALANCE_THRESHOLD = 1000n
const TRANSFER_AMOUNT = 10000n

// Deterministic test private key (same as fixture generator)
const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

const mockEnrollmentClient = {
  getEnrollment: async (_userIdHash: string) => null,
  isEnrolled: async (_userIdHash: string) => false,
} as any

describe("QuoteFPC Integration Test", () => {
  let deployerAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let deployOptions: SendInteractionOptions
  let tokenContract: Contract
  let recipientAccount: BaseAccount
  let otherAccount: BaseAccount
  let paymentMethod: QuoteFPCFeePaymentMethod
  let node: AztecNode
  let accountsData: InitialAccountData[]
  let deployedFPC: RegisteredFPC
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let tokenAddress: AztecAddress
  let share: bigint
  let quote: QuoteResponse
  let tokenContractInstance: ContractInstanceWithAddress
  let tokenContractArtifact: ContractArtifact

  beforeAll(async () => {
    // --- Setup Aztec sandbox ---
    node = createAztecNodeClient(SANDBOX_URL)
    wallet = await ObsidionWalletTest.create(node)
    wallet.enableSimulatedSimulations()

    accountsData = await getInitialTestAccountsData()
    const accounts = await Promise.all(
      accountsData.map(async (accountData) => {
        const manager = await wallet.createSchnorrAccount(
          accountData.secret,
          accountData.salt,
          accountData.signingKey,
        )
        const completeAddress = await manager.getCompleteAddress()
        return manager.getAccountContract().getAccount(completeAddress) as BaseAccount
      }),
    )

    deployerAccount = accounts[0]
    recipientAccount = accounts[1]
    otherAccount = accounts[2]

    //register the senders
    await wallet.registerSender(deployerAccount.getAddress())
    await wallet.registerSender(recipientAccount.getAddress())
    await wallet.registerSender(otherAccount.getAddress())

    // sponsor just for the deployment of the token
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await wallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })

    sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
    deployOptions = {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    }

    // deploy the token that will be used
    const {
      contract: usdcToken,
      artifact: tokenContractArtifact2,
      instance: tokenContractInstance2,
    } = await deployTestToken(
      //@ts-ignore
      wallet,
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      recipientAccount.getAddress(),
      0n,
      undefined,
      "USDC",
      "USDC",
      18n,
      deployOptions,
    )
    tokenContract = usdcToken
    tokenAddress = usdcToken.address
    tokenContractInstance = tokenContractInstance2
    tokenContractArtifact = tokenContractArtifact2

    const notes = 2n

    share = INITIAL_BALANCE / notes

    // mint tokens to the recipient
    for (let i = 0; i < notes; i++) {
      await tokenContract.methods
        .mint_to_private(recipientAccount.getAddress(), share)
        .send(deployOptions)
    }

    expect(tokenContract).toBeDefined()
  })

  it("should deploy QuoteFPC with backend public key", async () => {
    const fpcManager = await FPCManager.create({
      nodeUrl: SANDBOX_URL,
      l1RpcUrl: L1_RPC_URL,
      l1ChainId: L1_CHAIN_ID.LOCAL,
      mnemonic: MNEMONIC,
      hdIndex: 0,
      adminSecretKey: accountsData[0].secret,
      adminSalt: accountsData[0].salt,
      adminSigningKey: accountsData[0].signingKey,
    })

    const signer = new ApprovalSigner(BACKEND_PRIVATE_KEY_BYTES)
    const pubKey = await signer.getPublicKey()

    deployedFPC = await fpcManager.deployAndFundObsidionFPC(
      deployerAccount.getAddress(),
      Fr.fromBufferReduce(pubKey.x),
      Fr.fromBufferReduce(pubKey.y),
      Fr.ZERO, // cert_chain_vkey_hash (not used in backend-based sponsor flow)
      {
        network: "sandbox",
        feeJuiceAmount: FEE_JUICE_AMOUNT,
        minBalanceThreshold: MIN_BALANCE_THRESHOLD,
      },
    )

    //register the deployed FPC
    await wallet.pxe.registerContract({
      instance: deployedFPC.instance,
      artifact: deployedFPC.artifact,
    })

    // get the balance of the deployed FPC
    const balance = await fpcManager.getFPCBalance(deployedFPC.address)
    console.log("fpc fee juicebalance:", balance)

    expect(deployedFPC).toBeDefined()
    expect(deployedFPC.address).not.toBe(AztecAddress.ZERO)
    expect(deployedFPC.assetAddress).toBe(AztecAddress.ZERO)
    expect(deployedFPC.paymentType).toBe(FPCPaymentType.OBSIDION_FPC)
  })

  it("gets quote from quote service", async () => {
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await wallet.node.getCurrentMinFees(),
    })
    const fjFeeLimitRaw = gasSettings.getFeeLimit()
    const fjFeeAmount = BigInt(fjFeeLimitRaw.toString())
    const simulatedTransfer = await tokenContract.methods
      .transfer_private_to_private(
        recipientAccount.getAddress(),
        otherAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )
      .simulate({
        from: recipientAccount.getAddress(),
        fee: {
          gasSettings,
          estimateGas: true,
          estimatedGasPadding: 0.1,
        },
      })

    console.log("sim gas", simulatedTransfer.estimatedGas)

    const billedGas = simulatedTransfer.estimatedGas!.gasLimits.add(
      simulatedTransfer.estimatedGas!.teardownGasLimits,
    )
    const currentFees = await wallet.node.getCurrentMinFees()
    console.log("currentFees", currentFees)
    const estimatedFeeJuice = billedGas.computeFee(currentFees).toBigInt()

    console.log("fjFeeAmount:", fjFeeAmount)
    console.log("estimatedFeeJuice:", estimatedFeeJuice)

    // Ensure the quote input max fee can cover the simulation-based estimate.
    expect(fjFeeAmount).toBeGreaterThanOrEqual(estimatedFeeJuice)

    const signer = new ObsidionSigner(BACKEND_PRIVATE_KEY_BYTES)
    const quoteService = new ObsidionFPCService(
      signer,
      deployedFPC.address,
      new StaticPriceProvider(1000n, 1000n),
      1000,
      300,
      mockEnrollmentClient,
    )
    quote = await quoteService.getQuote(recipientAccount.getAddress(), tokenAddress, fjFeeAmount)
    console.log("quote:", quote)
    expect(quote).toBeDefined()
    expect(quote.signature).not.toBe(undefined)
    expect(quote.acceptedAsset).toBe(tokenAddress.toString())

    //build the payment method
    const quoteSigBytes = Array.from(Buffer.from(quote.signature, "hex")) //
    paymentMethod = new QuoteFPCFeePaymentMethod(
      deployedFPC.address,
      deployerAccount.getAddress(),
      tokenAddress,
      recipientAccount.getAddress(),
      wallet,
      gasSettings,
      BigInt(quote.aaPaymentAmount),
      BigInt(quote.validUntil),
      quoteSigBytes,
    )

    expect(paymentMethod).toBeDefined()
  })

  it("get sends tokens to the deployer", async () => {
    const recipientBalance = await tokenContract.methods
      .balance_of_private(recipientAccount.getAddress())
      .simulate({ from: recipientAccount.getAddress() })
    // expect(recipientBalance).toBe(INITIAL_BALANCE)

    console.log("recipientBalance:", recipientBalance)

    const sendOptions: SendInteractionOptions = {
      from: recipientAccount.getAddress(),
      fee: { paymentMethod: paymentMethod },
    }

    const interaction = await tokenContract.methods.transfer_private_to_private(
      recipientAccount.getAddress(),
      otherAccount.getAddress(),
      TRANSFER_AMOUNT,
      0,
    )

    await interaction.simulate({ from: recipientAccount.getAddress() })

    const transfer = await interaction.send(sendOptions)

    expect(transfer).toBeDefined()
    expect(transfer.receipt.txHash).not.toBe(undefined)
    console.log("transfer.txHash:", transfer.receipt.txHash.toString())

    // extract the fee from the receipt
    const gasUsed = transfer.receipt.transactionFee
    console.log("gasUsed:", gasUsed)

    //get the recipient balance
    const recipientBalanceAfter = await tokenContract.methods
      .balance_of_private(recipientAccount.getAddress())
      .simulate({ from: recipientAccount.getAddress() })
    // expect(recipientBalanceAfter).toBe(INITIAL_BALANCE - 1000n)
    console.log("recipientBalanceAfter:", recipientBalanceAfter)

    //get the deployer balance
    const otherBalance = await tokenContract.methods
      .balance_of_private(otherAccount.getAddress())
      .simulate({ from: otherAccount.getAddress() })

    console.log("otherBalance:", otherBalance)

    const deployerBalance = await tokenContract.methods
      .balance_of_private(deployerAccount.getAddress())
      .simulate({ from: deployerAccount.getAddress() })
    console.log("deployerBalance:", deployerBalance)

    console.log("fee being paid:", BigInt(quote.aaPaymentAmount))

    const quikmaf = recipientBalance.result - BigInt(quote.aaPaymentAmount) - TRANSFER_AMOUNT
    console.log("quikmaf:", quikmaf)

    expect(recipientBalanceAfter.result).toBe(quikmaf as bigint)

    // expect(otherBalance.result).toBeGreaterThan(1000)
  })

  // spinning up a fresh pxe to query the balances, with single note, the new pxe cannot find the notes.
  it.skip("creates another pxe and queries the balance of the usdc token", async () => {
    const wallet2 = await ObsidionWalletTest.create(node, {
      dataDirectory: `pxe-${Date.now()}`,
    })

    console.log("token address:", tokenAddress)
    console.log("fpc address:", deployedFPC.address)

    // Get initial test accounts - create all three accounts for flexibility
    const accountsData = await getInitialTestAccountsData()
    const accounts2 = await Promise.all(
      accountsData.map(async (accountData) => {
        const manager = await wallet.createSchnorrAccount(
          accountData.secret,
          accountData.salt,
          accountData.signingKey,
        )
        const completeAddress = await manager.getCompleteAddress()
        return manager.getAccountContract().getAccount(completeAddress) as BaseAccount
      }),
    )
    const deployerAccount2 = accounts2[0]
    const recipientAccount2 = accounts2[1]
    const otherAccount2 = accounts2[2]

    console.log("made it here")

    const tokenInstance = await wallet2.pxe.registerContract({
      instance: tokenContractInstance,
      artifact: tokenContractArtifact,
    })

    console.log("made it here 2")

    // register the fpc
    const fpcInstance = await wallet2.pxe.registerContract({
      instance: deployedFPC.instance,
      artifact: deployedFPC.artifact,
    })

    console.log("made it here 3")

    // register all as senders
    await wallet2.registerSender(deployerAccount2.getAddress())
    await wallet2.registerSender(recipientAccount2.getAddress())
    await wallet2.registerSender(otherAccount2.getAddress())

    console.log("made it here 4")

    const tokenContract2 = Contract.at(tokenAddress, tokenContractArtifact, wallet2)

    console.log("made it here 5")

    // register the token

    // get the balance of the token
    const recipientBalance = await tokenContract2.methods
      .balance_of_private(recipientAccount2.getAddress())
      .simulate({ from: recipientAccount2.getAddress() })
    console.log("recipientBalance:", recipientBalance)

    const otherBalance = await tokenContract2.methods
      .balance_of_private(otherAccount2.getAddress())
      .simulate({ from: otherAccount2.getAddress() })
    console.log("otherBalance:", otherBalance)

    const deployerBalance = await tokenContract2.methods
      .balance_of_private(deployerAccount2.getAddress())
      .simulate({ from: deployerAccount2.getAddress() })
    console.log("deployerBalance:", deployerBalance)
  })
})
