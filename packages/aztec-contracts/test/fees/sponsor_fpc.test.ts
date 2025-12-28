// Deployment Test for the Sponsor FPC contract

import { ObsidionDeployerFPCContractClass } from "../../src/services/ObsidionDeployerFPCContractClass.js"
import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { FPC } from "../../src/services/ObsidionDeployerFPCContractClass.js"
import {
  createAccountWithoutSecretKey,
  deployToken,
  getTokenArtifact,
  setupTest,
} from "../utils/helper.js"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  FEE_MULTIPLIER,
  FpcDeployer,
  L1_CHAIN_ID,
  ObsidionFeeJuicePaymentMethod,
  ObsidionWalletTest,
  sendEmptyTxs,
  TESTNET_TIMEOUT,
  Token,
  TokenContract,
  TokenService,
} from "../../src"
import { ContractInstanceWithAddress, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsorFPCContract } from "../../src/artifacts/SponsorFPC.js"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createLogger } from "@aztec/foundation/log"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { Fr } from "@aztec/aztec.js/fields"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { mnemonicToAccount } from "viem/accounts"
import { FeeJuicePaymentMethodWithClaim, PrivateFeePaymentMethod } from "@aztec/aztec.js/fee"
import { GasSettings } from "@aztec/stdlib/gas"

// goal here is to create the classes we need.

const MONEYMONEY = 1000000000000000000000n
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1000x less than the amount the wallet has, so we can run the tests multiple times
const MONEYMONEY_SANDBOX = 1000000000000000000000n
const MNEMONIC = "test test test test test test test test test test test junk"
const NODE_URL = "http://localhost:8080"
const L1_RPC_URL = "http://localhost:8545"

describe("Sponsor FPC contract deployment", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let options: SendInteractionOptions
  let tokenService: TokenService
  let sponsored_fpc: SponsorFPCContract
  let sponsoredFPCAddress: AztecAddress
  let contractService: ContractService
  let wallet: ObsidionWalletTest
  let l1RpcUrl: string
  let chainId: number
  let l1Clients1: ExtendedViemWalletClient
  let l1Clients2: ExtendedViemWalletClient
  let portalManager: L1FeeJuicePortalManager
  let sponsoredFPCInstance: ContractInstanceWithAddress | undefined
  let claimAmount: bigint
  let claimSecret: Fr
  let messageHash: string
  let messageLeafIndex: bigint
  let tokenContract: TokenContract
  let tokenInstance: ContractInstanceWithAddress | undefined
  let sponsoredPrivate: ObsidionFeeJuicePaymentMethod
  let userAccount: BaseAccount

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

    // create contract service instance
    contractService = ContractService.getInstance()

    // tokenService = await TokenService.create(_wallet, _accounts[0])

    deployerAccount = _accounts[0]
    recipientAccount = _accounts[1]
    userAccount = _accounts[2]
    options = _deployOptions
    wallet = _wallet
  })

  it("should deploy the sponsor fpc contract", async () => {
    const artifact = await contractService.getArtifactForContract(FPC.SPONSOR_FPC)

    const deploy = SponsorFPCContract.deploy(wallet, artifact)
      .send({
        from: deployerAccount.getAddress(),
      })
      .deployed({
        timeout: TESTNET_TIMEOUT,
      })

    expect(deploy).toBeDefined()
    sponsoredFPCAddress = (await deploy).address

    sponsoredFPCInstance = await wallet.node.getContract(sponsoredFPCAddress)

    if (!sponsoredFPCInstance) {
      throw new Error("sponsoredFPCInstance is undefined")
    }
    await wallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact,
    })
  })

  it("should setup L1 clients", async () => {
    const hdAccount1 = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })

    l1Clients1 = createExtendedL1Client(
      [L1_RPC_URL],
      hdAccount1,
      createEthereumChain([L1_RPC_URL], L1_CHAIN_ID.LOCAL).chainInfo,
    )

    expect(l1Clients1).toBeDefined()
    console.log("l1Clients1 object: ", JSON.stringify(l1Clients1, null, 2))
  }, 10000)

  it("creates protal manager and L1 fee juice balance", async () => {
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
  }, 10000)

  it("should bridge the fee juice to the FPC", async () => {
    const result = await portalManager.bridgeTokensPublic(
      sponsoredFPCAddress,
      FEE_JUICE_AMOUNT,
      true,
    )
    claimAmount = result.claimAmount
    claimSecret = result.claimSecret
    messageHash = result.messageHash
    messageLeafIndex = result.messageLeafIndex

    // send 2 empty transactions, this takes roughly 2 blocks
    await sendEmptyTxs(wallet, deployerAccount, 2)

    await waitForL1ToL2MessageReady(wallet.node, Fr.fromHexString(messageHash), {
      timeoutSeconds: 120,
      forPublicConsumption: true,
    })

    expect(claimAmount).toBe(FEE_JUICE_AMOUNT)
    expect(claimSecret).toBeDefined()
    expect(messageHash).toBeDefined()
    expect(messageLeafIndex).toBeDefined()
  }, 180000)

  it("claims the fee juice for the FPC", async () => {
    // get the feejuice contract
    const feeJuiceContract = FeeJuiceContract.at(
      (await wallet.node.getProtocolContractAddresses()).feeJuice,
      wallet,
    )
    const result = await feeJuiceContract.methods
      .claim(sponsoredFPCAddress, claimAmount, claimSecret, messageLeafIndex)
      .send({
        from: deployerAccount.getAddress(),
      })
      .wait()
    expect(result).toBeDefined()

    //query the balance of the FPC
    const balance = await feeJuiceContract.methods.balance_of_public(sponsoredFPCAddress).simulate({
      from: deployerAccount.getAddress(),
    })
    expect(balance).toBe(FEE_JUICE_AMOUNT)
  }, 60000)

  it("deploy token contract using the FPC", async () => {
    // Register the SponsorFPC contract with the wallet

    // const sponsoredPrivate = new PrivateFeePaymentMethod(
    //   sponsoredFPCAddress,
    //   deployerAccount.getAddress(),
    //   wallet,
    //   GasSettings.default({
    //     maxFeesPerGas: (await wallet.node.getCurrentBaseFees()).mul(1.5),
    //   }),
    // )

    // using the sponosor fee payment method
    sponsoredPrivate = new ObsidionFeeJuicePaymentMethod(
      sponsoredFPCAddress,
      GasSettings.default({
        maxFeesPerGas: (await wallet.node.getCurrentBaseFees()).mul(1.5),
      }),
    )

    const sendoptions = {
      from: deployerAccount.getAddress(),
      fee: {
        paymentMethod: sponsoredPrivate,
      },
    }

    const token = await deployToken(
      wallet,
      deployerAccount.getAddress(),
      recipientAccount.getAddress(),
      1000n,
      undefined,
      "Test Token",
      "TT",
      18n,
      sendoptions,
    )
    expect(token).toBeDefined()
    tokenContract = token.contract
    tokenInstance = token.instance
  })

  it("should transfer tokens from deployer to the fresh account", async () => {
    // Register the token contract with the PXE so the new account can see notes
    if (!tokenInstance) {
      throw new Error("tokenInstance is undefined")
    }

    const transfer = await tokenContract
      .withWallet(wallet)
      .methods.transfer_private_to_private(
        recipientAccount.getAddress(),
        userAccount.getAddress(),
        1000n,
        0,
      )
      .send({
        from: recipientAccount.getAddress(),
        fee: {
          paymentMethod: sponsoredPrivate,
        },
      })
      .wait()
    expect(transfer).toBeDefined()

    const balance = await tokenContract
      .withWallet(wallet)
      .methods.balance_of_private(userAccount.getAddress())
      .simulate({ from: userAccount.getAddress() })
    expect(balance).toBe(1000n)

    const transfer2 = await tokenContract
      .withWallet(wallet)
      .methods.transfer_private_to_private(
        userAccount.getAddress(),
        recipientAccount.getAddress(),
        100n,
        0,
      )
      .send({
        from: userAccount.getAddress(),
        fee: {
          paymentMethod: sponsoredPrivate,
        },
      })
      .wait()
    expect(transfer2).toBeDefined()

    const balance2 = await tokenContract
      .withWallet(wallet)
      .methods.balance_of_private(userAccount.getAddress())
      .simulate({ from: userAccount.getAddress() })
    expect(balance2).toBe(900n)
  })
})
