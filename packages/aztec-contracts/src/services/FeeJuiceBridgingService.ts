// This will handle bringing FeeJuice from L1 to L2

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createLogger, Logger } from "@aztec/foundation/log"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { sendEmptyTxs } from "../utils/helper.js"
import { FeeJuicePaymentMethodWithClaim } from "@aztec/aztec.js/fee"
import { GasSettings } from "@aztec/stdlib/gas"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { ObsidionAccount } from "../obsidion/ObsidionAccount.js"

/**
 * Result of bridging fee juice from L1 to L2
 */
export interface BridgeResult {
  /** Amount claimed on L2 */
  claimAmount: bigint
  /** Secret for claiming */
  claimSecret: Fr
  /** Message hash on L1 */
  messageHash: string
  /** Message leaf index */
  messageLeafIndex: bigint
}

/**
 * Options for creating fee payment method with claim
 */
export interface FeePaymentWithClaimOptions {
  /** Sender address */
  sender: AztecAddress
  /** Bridge result containing claim info */
  bridgeResult: BridgeResult
  /** Custom gas settings */
  gasSettings?: GasSettings
}

/**
 * Service for bridging fee juice from L1 to L2
 * Simplifies the process of:
 * 1. Setting up L1 clients
 * 2. Bridging tokens from L1
 * 3. Waiting for L1->L2 messages
 * 4. Claiming on L2
 */
export class FeeJuiceBridgingService {
  private static instance: FeeJuiceBridgingService | null = null
  private portalManager?: L1FeeJuicePortalManager
  private feeJuiceContract?: FeeJuiceContract
  private logger: Logger

  private constructor(
    private wallet: ObsidionWallet,
    private l1Client: ExtendedViemWalletClient,
    private l1RpcUrl: string,
    private chainId: number,
  ) {
    this.logger = createLogger("FeeJuiceBridgingService")
  }

  /**
   * Get the singleton instance
   */
  public static getInstance(
    wallet?: ObsidionWallet,
    l1Client?: ExtendedViemWalletClient,
    l1RpcUrl?: string,
    chainId?: number,
  ): FeeJuiceBridgingService {
    if (!FeeJuiceBridgingService.instance) {
      if (!wallet || !l1Client || !l1RpcUrl || chainId === undefined) {
        throw new Error(
          "First call to getInstance requires wallet, l1Client, l1RpcUrl, and chainId parameters",
        )
      }
      FeeJuiceBridgingService.instance = new FeeJuiceBridgingService(
        wallet,
        l1Client,
        l1RpcUrl,
        chainId,
      )
    }
    return FeeJuiceBridgingService.instance
  }

  /**
   * Reset the singleton instance
   */
  public static resetInstance(): void {
    FeeJuiceBridgingService.instance = null
  }

  /**
   * Create L1 client from mnemonic
   *
   * @param mnemonic - BIP39 mnemonic
   * @param addressIndex - HD wallet address index
   * @param l1RpcUrl - L1 RPC URL
   * @param chainId - L1 chain ID
   * @returns Extended L1 client
   *
   * @example
   * const l1Client = FeeJuiceBridgingService.createL1ClientFromMnemonic(
   *   "test test test test test test test test test test test junk",
   *   0,
   *   "http://localhost:8545",
   *   31337
   * )
   */
  public static createL1ClientFromMnemonic(
    mnemonic: string,
    addressIndex: number,
    l1RpcUrl: string,
    chainId: number,
  ): ExtendedViemWalletClient {
    const hdAccount = mnemonicToAccount(mnemonic, { addressIndex })
    return createExtendedL1Client(
      [l1RpcUrl],
      hdAccount,
      createEthereumChain([l1RpcUrl], chainId).chainInfo,
    )
  }

  /**
   * Create L1 client from private key
   *
   * @param privateKey - Private key as hex string
   * @param l1RpcUrl - L1 RPC URL
   * @param chainId - L1 chain ID
   * @returns Extended L1 client
   */
  public static createL1ClientFromPrivateKey(
    privateKey: `0x${string}`,
    l1RpcUrl: string,
    chainId: number,
  ): ExtendedViemWalletClient {
    const account = privateKeyToAccount(privateKey)
    return createExtendedL1Client(
      [l1RpcUrl],
      account,
      createEthereumChain([l1RpcUrl], chainId).chainInfo,
    )
  }

  /**
   * Initialize the portal manager and fee juice contract
   */
  private async initialize(): Promise<void> {
    if (!this.portalManager) {
      this.portalManager = await L1FeeJuicePortalManager.new(
        this.wallet.node,
        this.l1Client,
        this.logger,
      )
    }

    if (!this.feeJuiceContract) {
      const feeJuiceAddress = (await this.wallet.node.getProtocolContractAddresses()).feeJuice
      this.feeJuiceContract = FeeJuiceContract.at(feeJuiceAddress, this.wallet)
    }
  }

  /**
   * Get L1 fee juice balance for the L1 client's account
   *
   * @returns L1 fee juice balance
   */
  async getL1Balance(): Promise<bigint> {
    await this.initialize()
    return await this.portalManager!.getTokenManager().getL1TokenBalance(
      this.l1Client.account.address,
    )
  }

  /**
   * Get L2 fee juice balance for an address
   *
   * @param address - L2 address to check
   * @param from - Address to simulate from (optional)
   * @returns L2 fee juice balance
   */
  async getL2Balance(address: AztecAddress, from?: AztecAddress): Promise<bigint> {
    await this.initialize()
    return await this.feeJuiceContract!.methods.balance_of_public(address).simulate({
      from: from || address,
    })
  }

  /**
   * Bridge fee juice from L1 to L2 and return claim info
   * Does NOT automatically claim - use claim() or createFeePaymentMethodWithClaim()
   *
   * @param options - Bridge options
   * @returns Bridge result with claim info
   */
  async bridge(
    /** Amount of fee juice to bridge */
    amount: bigint,
    /** L2 recipient address */
    recipient: AztecAddress,
    /** Whether to mint on L1 (true for local/testing) */
    mint?: boolean,
    /** Timeout for waiting for message (default: 120s) */
    timeoutSeconds: number = 120,
    /** Account to use for bridging (if different from recipient) */
    account?: BaseAccount,
  ): Promise<BridgeResult> {
    await this.initialize()

    this.logger.info(`Bridging ${amount} fee juice to ${recipient.toString()}`)

    // Bridge tokens from L1 to L2
    const result = await this.portalManager!.bridgeTokensPublic(recipient, amount, mint)

    this.logger.info(`Bridged tokens, waiting for L1->L2 message...`)

    // Wait for message to be ready (send empty txs to advance blocks if needed)
    // This is needed for local testing
    // do not need this on testnet/mainnet
    if (mint && account) {
      console.log("sending empty txs to advance blocks")
      await sendEmptyTxs(this.wallet, account, 2)
    }

    await waitForL1ToL2MessageReady(this.wallet.node, Fr.fromHexString(result.messageHash), {
      timeoutSeconds,
      forPublicConsumption: true,
    })

    // this.logger.info(`Message ready for claiming`)

    return {
      claimAmount: result.claimAmount,
      claimSecret: result.claimSecret,
      messageHash: result.messageHash,
      messageLeafIndex: result.messageLeafIndex,
    }
  }

  /**
   * Claim fee juice on L2 using claim info from bridge()
   *
   * @param bridgeResult - Result from bridge()
   * @param recipient - L2 recipient address
   * @param claimAddress - Account to use for claiming
   */

  // TODO: return a success here
  async claim(
    bridgeResult: BridgeResult,
    recipient: AztecAddress,
    claimAddress: AztecAddress,
    noVerifyBalance: boolean = false,
  ): Promise<void> {
    this.logger.info(`Claiming ${bridgeResult.claimAmount} fee juice for ${recipient.toString()}`)

    const tx = await this.feeJuiceContract!.methods.claim(
      recipient,
      bridgeResult.claimAmount,
      bridgeResult.claimSecret,
      bridgeResult.messageLeafIndex,
    )
      .send({ from: claimAddress })
      .wait()

    // TODO: this will only work if they are already funded with fee juice, and if they need to top up we can just use the function with the claim
    // so TLDR, this isn't very useful
    this.logger.info(`Claimed fee juice: ${tx.txHash.toString()}`)

    // Verify balance
    if (!noVerifyBalance) {
      const balance = await this.getL2Balance(recipient, claimAddress)
      this.logger.info(`New balance: ${balance}`)
    }
  }

  /**
   * Bridge and claim in one step
   *
   * @param options - Bridge options
   * @param account - Account to use for bridging and claiming (optional, testing)
   * @returns Final L2 balance
   */
  async bridgeAndClaim(
    amount: bigint,
    recipient: AztecAddress,
    claimAccount: BaseAccount,
    mint?: boolean,
    timeoutSeconds?: number,
    account?: BaseAccount,
  ): Promise<bigint> {
    const bridgeResult = await this.bridge(amount, recipient, mint, timeoutSeconds, account)
    await this.claim(bridgeResult, recipient, claimAccount.getAddress())

    return await this.getL2Balance(recipient, claimAccount.getAddress())
  }

  // TODO: Some thoughts, once they have a claim, this is how they are going to have to "claim" le juice

  /**
   * Create a fee payment method that includes the claim
   * This allows claiming fee juice as part of a deployment transaction
   *
   * @param options - Fee payment options with claim
   * @returns Send interaction options
   */
  async createFeePaymentMethodWithClaim(
    options: FeePaymentWithClaimOptions,
  ): Promise<SendInteractionOptions> {
    const { sender, bridgeResult, gasSettings } = options

    const gas =
      gasSettings ||
      GasSettings.default({
        maxFeesPerGas: (await this.wallet.node.getCurrentBaseFees()).mul(1.5),
      })

    return {
      from: sender,
      fee: {
        paymentMethod: new FeeJuicePaymentMethodWithClaim(sender, {
          claimAmount: bridgeResult.claimAmount,
          claimSecret: bridgeResult.claimSecret,
          messageLeafIndex: bridgeResult.messageLeafIndex,
        }),
        gasSettings: gas,
      },
    }
  }

  /**
   * Get the fee juice contract on L2
   *
   * @returns Fee juice contract
   */
  async getFeeJuiceContractL2(): Promise<FeeJuiceContract> {
    await this.initialize()
    return FeeJuiceContract.at(
      (await this.wallet.node.getProtocolContractAddresses()).feeJuice,
      this.wallet,
    )
  }
}
