// Test for FPCDeployer - demonstrates deploying FPCs, tokens, and making payments
// This test shows how all services work together: FPCDeployer, ContractService, and TokenService

import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ContractService,
  FPCPaymentType,
  getSponsoredFeePaymentMethod,
  L1_CHAIN_ID,
  ObsidionWalletTest,
  sendEmptyTxs,
  TokenContract,
  TokenService,
  Visibility,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  getSponsoredFPCInstance,
  DEFAULT_CONTRACTS,
  getFPCContractName,
} from "@obsidion/sdk"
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
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { FPCDeployer } from "../src/FPCDeployer.js"

const SANDBOX_URL = "http://localhost:8080"
const FEE_JUICE_AMOUNT = 1000000000000000000n // 1e18 - sandbox has limited fee juice
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"
const INITIAL_BALANCE = 11000000000000000000000000n
const TRANSFER_AMOUNT = 100000000000000000000n

describe("FPCDeployer Integration Test", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let senderAccount: BaseAccount
  let contractService: ContractService
  let fpcDeployer: FPCDeployer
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
    const node = createAztecNodeClient(SANDBOX_URL)
    wallet = await ObsidionWalletTest.create(node)
    wallet.enableSimulatedSimulations()

    const accountsData = await getInitialTestAccountsData()
    const accounts = await Promise.all(
      accountsData.map(async (accountData) => {
        const account = await (
          await wallet.createSchnorrAccount(accountData.secret, accountData.salt)
        ).getAccount()
        await wallet.setAccounts([account])
        return account
      }),
    )

    const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")

    ContractService.resetInstance()
    contractService = ContractService.getInstance(storage, wallet.node, wallet.pxe, "sandbox", {
      useHardcodedArtifact: isLocalArtifact,
      useLocalArtifactForToken: isLocalArtifact,
    })

    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await wallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })

    // Create FPCDeployer (non-singleton)
    fpcDeployer = new FPCDeployer(wallet, contractService)

    deployerAccount = accounts[0]
    recipientAccount = accounts[1]
    senderAccount = accounts[2]

    const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
    deployOptions = {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    }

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
      const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.DAI)
      const deployment = await TokenContract.deploy(
        wallet,
        tokenArtifact,
        "USD Coin",
        "USDC",
        6n,
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
      )
        .send(deployOptions)
        .deployed()

      usdcToken = deployment
      usdcTokenAddress = deployment.address

      // Mint some to sender
      await usdcToken
        .withWallet(wallet)
        .methods.mint_to_private(senderAccount.getAddress(), INITIAL_BALANCE)
        .send(deployOptions)
        .wait()

      console.log("USDC Token deployed at:", usdcTokenAddress.toString())
    })

    it("should deploy USDC FPC using FPCDeployer", async () => {
      const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: {
          paymentMethod: sponsoredFeePaymentMethod,
        },
      }

      const usdcFPC = await fpcDeployer.deployFPC(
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
      const retrievedAddress = await contractService.getContractAddress(getFPCContractName(FPCPaymentType.USDC))
      expect(retrievedAddress).toEqual(usdcFPCAddress)

      // Verify full details
      const retrievedFPC = await fpcDeployer.getFPC(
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
  })

  describe("Token transfers using FPC payments", () => {
    it("should make USDC transfer with private fee payment using USDC FPC", async () => {
      const balanceBefore = await usdcToken
        .withWallet(wallet)
        .methods.balance_of_private(senderAccount.getAddress())
        .simulate({ from: senderAccount.getAddress() })

      console.log("Sender USDC balance before:", balanceBefore.toString())
      expect(balanceBefore).toBe(INITIAL_BALANCE)

      // Create fee payment method using wallet (moved from FPCService)
      const sendOptions = await wallet.getDefaultSendOptions(
        senderAccount.getAddress(),
        {
          visibility: Visibility.PRIVATE,
          fpcPaymentType: FPCPaymentType.USDC,
        },
      )

      const transfer = await usdcToken
        .withWallet(wallet)
        .methods.transfer_private_to_private(
          senderAccount.getAddress(),
          recipientAccount.getAddress(),
          TRANSFER_AMOUNT,
          0,
        )
        .send(sendOptions)
        .wait()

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

    it("should verify FPC fee juice was consumed", async () => {
      const usdcFPCBalance = await feeJuiceContract.methods
        .balance_of_public(usdcFPCAddress)
        .simulate({ from: deployerAccount.getAddress() })

      console.log("USDC FPC fee juice balance:", usdcFPCBalance.toString())

      expect(usdcFPCBalance).toBeLessThan(FEE_JUICE_AMOUNT)
    })
  })

  describe("Sponsored FPC Deployment", () => {
    let sponsoredFPCAddress: AztecAddress

    it("should deploy a Sponsored FPC", async () => {
      const sponsoredOptions = await getSponsoredFeePaymentMethod(wallet.pxe)
      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod: sponsoredOptions },
      }

      const sponsoredFPC = await fpcDeployer.deploySponsoredFPC(
        deployerAccount.getAddress(),
        sendOptions,
      )

      sponsoredFPCAddress = sponsoredFPC.address
      expect(sponsoredFPC).toBeDefined()
      expect(sponsoredFPC.paymentType).toBe(FPCPaymentType.SPONSOR_FPC)
      expect(sponsoredFPC.assetAddress).toEqual(AztecAddress.ZERO) // Sponsored FPC doesn't accept any asset

      console.log("Sponsored FPC deployed at:", sponsoredFPCAddress.toString())
    })

    it("should retrieve the deployed Sponsored FPC address", async () => {
      const address = await fpcDeployer.getSponsoredFPCAddress()
      expect(address).toEqual(sponsoredFPCAddress)
    })
  })

  describe("Aztec's Pre-deployed Sponsored FPC", () => {
    it("should register and return payment method for Aztec's Sponsored FPC", async () => {
      const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC()

      expect(paymentMethod).toBeDefined()
      expect(paymentMethod.getFeePayer()).toBeDefined()

      console.log(
        "Aztec's Sponsored FPC address:",
        paymentMethod.getFeePayer().toString(),
      )
    })

    it("should use Aztec's FPC to deploy something", async () => {
      const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC()

      // Use it to deploy something
      const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.DAI)
      const token = await TokenContract.deploy(
        wallet,
        tokenArtifact,
        "Aztec FPC Test Token",
        "AFPC",
        18n,
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
      )
        .send({ from: deployerAccount.getAddress(), fee: { paymentMethod } })
        .deployed()

      expect(token).toBeDefined()
      console.log("Token deployed using Aztec's FPC:", token.address.toString())
    }, 60000)
  })
})
