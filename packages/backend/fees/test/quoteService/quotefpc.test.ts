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
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData, InitialAccountData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { Contract, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { deployTestToken } from "../../../../aztec-contracts/test/utils/helper.js"
import { ApprovalSigner } from "../../src/appAttest/approvalSigner.js"

import dotenv from "dotenv"
import { GasSettings } from "@aztec/stdlib/gas"
import { FPCManager } from "../../src/FPCManager.js"
import { RegisteredFPC } from "../../src/FPCDeployer.js"
import { QuoteResponse, QuoteService } from "../../src/quoteService/quoteService.js"
import { QuoteSigner } from "../../src/quoteService/quoteSigner.js"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"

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

describe("QuoteFPC Integration Test", () => {
  let deployerAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let deployOptions: SendInteractionOptions
  let tokenContract: Contract
  let recipientAccount: BaseAccount
  let otherAccount: BaseAccount
  let paymentMethod: QuoteFPCFeePaymentMethod

  let accountsData: InitialAccountData[]
  let deployedFPC: RegisteredFPC
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let tokenAddress: AztecAddress
  let share: bigint
  let quote: QuoteResponse

  beforeAll(async () => {
    // --- Setup Aztec sandbox ---
    const node = createAztecNodeClient(SANDBOX_URL)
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
    const { contract: usdcToken } = await deployTestToken(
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

    const notes = 2n

    share = INITIAL_BALANCE / notes

    // const coveGas = 100980000000000n

    // console.log("share:", share)

    // // mint the cover gas to the recipient
    // await tokenContract.methods
    //   .mint_to_private(recipientAccount.getAddress(), coveGas)
    //   .send(deployOptions)

    // mint tokens to the recipient
    for (let i = 0; i < notes; i++) {
      await tokenContract.methods
        .mint_to_private(recipientAccount.getAddress(), share)
        .send(deployOptions)
    }

    // // deploy aztec token
    // const tokenContract = await TokenContract.deploy(
    //   wallet,
    //   deployerAccount.getAddress(),
    //   "USDC",
    //   "USDC",
    //   18n,
    // ).send(deployOptions)

    // tokenAddress = tokenContract.address

    // const share = INITIAL_BALANCE / 8n

    // // wonder if having multiple notes helps here.
    // // mint tokens to the recipient
    // for (let i = 0; i < 8; i++) {
    //   await tokenContract.methods
    //     .mint_to_private(recipientAccount.getAddress(), share)
    //     .send(deployOptions)
    // }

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

    deployedFPC = await fpcManager.deployAndFundQuoteFPC(
      deployerAccount.getAddress(),
      Fr.fromBufferReduce(pubKey.x),
      Fr.fromBufferReduce(pubKey.y),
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
    expect(deployedFPC.paymentType).toBe(FPCPaymentType.QUOTE_FPC)
  })

  it("gets quote from quote service", async () => {
    const gasSettings = GasSettings.default({
      maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
    })
    const fjFeeLimitRaw = gasSettings.getFeeLimit()
    const fjFeeAmount = BigInt(fjFeeLimitRaw.toString())

    console.log("fjFeeAmount:", fjFeeAmount)

    const signer = new QuoteSigner(BACKEND_PRIVATE_KEY_BYTES)
    const quoteService = new QuoteService(signer, deployedFPC.address, 1000n, 1000n, 1000)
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
    // // deploy another token
    // const { contract: otherToken } = await deployTestToken(
    //   wallet,
    //   deployerAccount.getAddress(),
    //   deployerAccount.getAddress(),
    //   recipientAccount.getAddress(),
    //   INITIAL_BALANCE,
    //   undefined,
    //   "OTHER",
    //   "OTHER",
    //   18n,
    //   {
    //     fee: { paymentMethod: sponsoredFeePaymentMethod },
    //     from: deployerAccount.getAddress(),
    //   },
    // )

    // // check recipient balance
    // const recipientBalance = await otherToken.methods
    //   .balance_of_private(recipientAccount.getAddress())
    //   .simulate({ from: recipientAccount.getAddress() })
    // expect(recipientBalance).toBe(INITIAL_BALANCE)
    // console.log("recipientBalance:", recipientBalance)

    // const sendOptions: SendInteractionOptions = {
    //   from: recipientAccount.getAddress(),
    //   fee: { paymentMethod: paymentMethod },
    // }

    // // send tokens to the other account
    // const transfer = await otherToken.methods
    //   .transfer_private_to_private(recipientAccount.getAddress(), otherAccount.getAddress(), 1n, 0)
    //   .send(sendOptions)
    // expect(transfer).toBeDefined()
    // expect(transfer.txHash).not.toBe(undefined)
    // console.log("transfer.txHash:", transfer.txHash.toString())

    // //balance of the other account
    // const otherBalance = await otherToken.methods
    //   .balance_of_private(otherAccount.getAddress())
    //   .simulate({ from: otherAccount.getAddress() })
    // expect(otherBalance).toBe(1n)
    // console.log("otherBalance:", otherBalance)

    const recipientBalance = await tokenContract.methods
      .balance_of_private(recipientAccount.getAddress())
      .simulate({ from: recipientAccount.getAddress() })
    // expect(recipientBalance).toBe(INITIAL_BALANCE)

    console.log("recipientBalance:", recipientBalance)

    const sendOptions: SendInteractionOptions = {
      from: recipientAccount.getAddress(),
      fee: { paymentMethod: paymentMethod },
    }

    const transfer = await tokenContract.methods
      .transfer_private_to_private(
        recipientAccount.getAddress(),
        otherAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )
      .send(sendOptions)

    expect(transfer).toBeDefined()
    expect(transfer.txHash).not.toBe(undefined)
    console.log("transfer.txHash:", transfer.txHash.toString())

    //send empty trannies?
    // await sendEmptyTxs(wallet, deployerAccount, 2)

    //send some more?
    // const newsendOptions: SendInteractionOptions = {
    //   from: recipientAccount.getAddress(),
    //   fee: { paymentMethod: sponsoredFeePaymentMethod },
    // }
    // const transfer2 = await tokenContract.methods
    //   .transfer_private_to_private(recipientAccount.getAddress(), otherAccount.getAddress(), 1n, 0)
    //   .send(newsendOptions)
    // expect(transfer2).toBeDefined()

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

    const quikmaf = recipientBalance - BigInt(quote.aaPaymentAmount) - TRANSFER_AMOUNT
    console.log("quikmaf:", quikmaf)

    expect(recipientBalanceAfter).toBe(quikmaf)

    // expect(otherBalance).toBeGreaterThan(1000)
  })
})
