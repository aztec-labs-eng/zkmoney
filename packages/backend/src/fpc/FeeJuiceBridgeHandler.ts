// This will handle bringing FeeJuice from L1 to L2

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { EthAddress } from "@aztec/foundation/eth-address"
import { createLogger, Logger } from "@aztec/foundation/log"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { retryUntil } from "@aztec/foundation/retry"
import { Account } from "@aztec/aztec.js/account"
import { FeeJuicePaymentMethodWithClaim, FeePaymentMethod } from "@aztec/aztec.js/fee"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { waitForSandboxL1ToL2Message, ObsidionWallet } from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"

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
 * Handler for bridging fee juice from L1 to L2
 * Simplifies the process of:
 * 1. Setting up L1 clients
 * 2. Bridging tokens from L1
 * 3. Waiting for L1->L2 messages
 * 4. Claiming on L2
 *
 * This class is intended for backend/admin use only.
 */
export class FeeJuiceBridgeHandler {
  private portalManager?: L1FeeJuicePortalManager
  private feeJuiceContract?: FeeJuiceContract
  private logger: Logger

  constructor(
    private wallet: ObsidionWalletBackend,
    private l1Client: ExtendedViemWalletClient,
    private l1RpcUrl: string,
    private chainId: number,
  ) {
    this.logger = createLogger("FeeJuiceBridgeHandler")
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
   * import { ANVIL_TEST_MNEMONIC, L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"
   * const l1Client = FeeJuiceBridgingService.createL1ClientFromMnemonic(
   *   ANVIL_TEST_MNEMONIC,
   *   0,
   *   L1_RPC_URL.LOCAL,
   *   L1_CHAIN_ID.LOCAL,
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
      const {
        l1ContractAddresses: {
          feeJuiceAddress,
          feeJuicePortalAddress,
          feeAssetHandlerAddress,
        },
      } = await this.wallet.node.getNodeInfo()
      if (feeJuiceAddress.isZero() || feeJuicePortalAddress.isZero()) {
        throw new Error("Portal or token not deployed on L1")
      }
      const configuredHandler = process.env.FEE_ASSET_HANDLER
      const handlerAddress =
        feeAssetHandlerAddress && !feeAssetHandlerAddress.isZero()
          ? feeAssetHandlerAddress
          : configuredHandler
            ? EthAddress.fromString(configuredHandler)
            : undefined
      this.portalManager = new L1FeeJuicePortalManager(
        feeJuicePortalAddress,
        feeJuiceAddress,
        handlerAddress,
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
   * Get the mintable amount of fee juice from L1 handler
   *
   * @returns Mintable amount
   */
  async getMintableAmount(): Promise<bigint> {
    await this.initialize()
    return await this.portalManager!.getTokenManager().getMintAmount()
  }

  /**
   * Mint fee juice on L1 for the L1 client's account
   * NOTE: The Aztec SDK's bridgeTokensPublic `mint` param is broken (commented out),
   * so we need to manually mint before bridging
   *
   * @returns void
   */
  async mintOnL1(): Promise<void> {
    await this.initialize()
    this.logger.info(`Minting fee juice on L1 for ${this.l1Client.account.address}`)
    await this.portalManager!.getTokenManager().mint(this.l1Client.account.address)
    const balance = await this.getL1Balance()
    this.logger.info(`L1 balance after mint: ${balance}`)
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
    const { result } = await this.feeJuiceContract!.methods.balance_of_public(address).simulate({
      from: from || address,
    })
    return BigInt(result.toString())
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
    account?: Account,
  ): Promise<BridgeResult> {
    await this.initialize()

    this.logger.info(`Bridging ${amount} fee juice to ${recipient.toString()}`)

    // Mint locally only when the L1 sender is actually short. The aztec.js
    // bridge helper mints unconditionally when `mint=true`, so after any manual
    // mint we still deposit with `mint=false`.
    let l1Balance = await this.getL1Balance()
    if (mint) {
      this.logger.info(`Current L1 balance: ${l1Balance}`)

      if (l1Balance < amount) {
        this.logger.info(`Insufficient L1 balance, minting fee juice...`)
        await this.mintOnL1()
        l1Balance = await this.getL1Balance()
      }
    }

    // Bridge tokens from L1 to L2
    // Minting, when needed, has already happened above.
    // For testnet, L1 account must already hold fee juice tokens
    const shouldMint = false
    this.logger.info(
      `bridgeTokensPublic: recipient=${recipient.toString()}, amount=${amount}, mint=${shouldMint}`,
    )

    // Check L1 balance before bridging
    this.logger.info(`L1 fee juice balance: ${l1Balance}`)
    if (!shouldMint && l1Balance < amount) {
      this.logger.warn(
        `WARNING: L1 balance (${l1Balance}) < bridge amount (${amount}). Bridge will likely fail.`,
      )
    }

    const result = await this.portalManager!.bridgeTokensPublic(recipient, amount, shouldMint)

    this.logger.info(`Bridged tokens, waiting for L1->L2 message...`)

    const messageHash = Fr.fromHexString(result.messageHash)
    // Local tx-driven sequencers (sandbox, migration harness) mine a block only when a tx arrives,
    // and a message is stamped `inbox lag + 1` checkpoints ahead of the tip. Drive empty blocks via
    // the node admin RPC (minTxsPerBlock:0) until the message ripens — no account signing, no client
    // proving; falls back to proven empty txs if the admin API is unreachable.
    // Callers must pass `account` only for local sequencers. Wall-clock sequencers (testnet/mainnet)
    // advance on their own — pass undefined so we poll readiness instead of sendEmptyTx.
    if (account) {
      await waitForSandboxL1ToL2Message(this.wallet as unknown as ObsidionWallet, account, messageHash, {
        timeoutSeconds,
      })
    } else {
      await waitForL1ToL2MessageReady(this.wallet.node, messageHash, { timeoutSeconds })
    }

    // Also wait for the message to be synced by the archiver
    // This is important on testnet where the PXE might not have synced the message yet
    this.logger.info(`Waiting for message ${result.messageHash} to be synced by archiver...`)
    // v5 replaced isL1ToL2MessageSynced with getL1ToL2MessageCheckpoint,
    // which resolves to a checkpoint number once the message is synced.
    const isSynced = async () =>
      (await this.wallet.node.getL1ToL2MessageCheckpoint(Fr.fromHexString(result.messageHash))) !==
      undefined
    await retryUntil(isSynced, `L1 to L2 message ${result.messageHash} sync`, timeoutSeconds, 1)
    this.logger.info(`Message ${result.messageHash} synced by archiver`)

    // Wall-clock sequencers (testnet/mainnet, no block-advancer) need 2 more blocks for the
    // message to become consumable. With a block-advancer the loop above already drove it ready.
    if (!account) {
      const blockAtSync = await this.wallet.node.getBlockNumber()
      const targetBlock = blockAtSync + 2
      this.logger.info(`Waiting for L2 block ${targetBlock} (current: ${blockAtSync})...`)
      await retryUntil(
        async () => (await this.wallet.node.getBlockNumber()) >= targetBlock,
        `L2 block ${targetBlock}`,
        timeoutSeconds,
        2, // Check every 2 seconds
      )
      this.logger.info(`Reached block ${await this.wallet.node.getBlockNumber()}`)
    }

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
   * @param noVerifyBalance - Whether to skip balance verification
   * @param feePaymentMethod - Optional fee payment method (for testnet, use existing Sponsored FPC)
   * @param gasSettings - Optional explicit gas settings for the claim tx; callers that size a
   *   reserve check against a fee limit pass the same settings here so the check and the tx agree
   */
  async claim(
    bridgeResult: BridgeResult,
    recipient: AztecAddress,
    claimAddress: AztecAddress,
    noVerifyBalance: boolean = false,
    feePaymentMethod?: FeePaymentMethod,
    gasSettings?: NonNullable<SendInteractionOptions["fee"]>["gasSettings"],
  ): Promise<void> {
    await this.initialize()

    this.logger.info(`Claiming ${bridgeResult.claimAmount} fee juice for ${recipient.toString()}`)

    // Build send options
    const sendOptions: SendInteractionOptions = { from: claimAddress }

    // If fee payment method is provided, use it (for testnet with existing Sponsored FPC)
    if (feePaymentMethod) {
      const gas =
        gasSettings ??
        GasSettings.fallback({
          maxFeesPerGas: await this.wallet.node.getCurrentMinFees(),
          gasLimits: Gas.from((await this.wallet.node.getNodeInfo()).txsLimits.gas),
        })
      sendOptions.fee = { paymentMethod: feePaymentMethod, gasSettings: gas }
    }

    const { receipt } = await this.feeJuiceContract!.methods.claim(
      recipient,
      bridgeResult.claimAmount,
      bridgeResult.claimSecret,
      bridgeResult.messageLeafIndex,
    ).send(sendOptions)

    this.logger.info(`Claimed fee juice: ${receipt.txHash.toString()}`)

    // Verify balance
    if (!noVerifyBalance) {
      const balance = await this.getL2Balance(recipient, claimAddress)
      this.logger.info(`New balance: ${balance}`)
    }
  }

  /**
   * Bridge and claim in one step
   *
   * @param amount - Amount of fee juice to bridge
   * @param recipient - L2 recipient address
   * @param claimAccount - Account address to use for claiming
   * @param mint - Whether to mint on L1 (true for local/testing)
   * @param timeoutSeconds - Timeout for waiting for message
   * @param account - Account to use for bridging and claiming (optional, testing)
   * @param feePaymentMethod - Optional fee payment method for claim tx (for testnet)
   * @param gasSettings - Optional explicit gas settings for the claim tx (see claim())
   * @returns Final L2 balance
   */
  async bridgeAndClaim(
    amount: bigint,
    recipient: AztecAddress,
    claimAccount: AztecAddress,
    mint?: boolean,
    timeoutSeconds?: number,
    account?: Account,
    feePaymentMethod?: FeePaymentMethod,
    gasSettings?: NonNullable<SendInteractionOptions["fee"]>["gasSettings"],
  ): Promise<bigint> {
    const bridgeResult = await this.bridge(amount, recipient, mint, timeoutSeconds, account)
    await this.claim(bridgeResult, recipient, claimAccount, false, feePaymentMethod, gasSettings)

    return await this.getL2Balance(recipient, claimAccount)
  }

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
      GasSettings.fallback({
        maxFeesPerGas: (await this.wallet.node.getCurrentMinFees()).mul(1.5),
        gasLimits: Gas.from((await this.wallet.node.getNodeInfo()).txsLimits.gas),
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
