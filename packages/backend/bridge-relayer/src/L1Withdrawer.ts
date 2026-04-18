/**
 * L1 Withdrawer - Finalizes L2→L1 withdrawals for paylink claims
 *
 * After L1SendToEmail.claim() calls exit_to_l1_private() on the L2 bridge,
 * tokens are burned on L2 and an L2→L1 message is placed in the Aztec outbox.
 * This module waits for the block to be proven, then submits the outbox proof
 * to ObsidionTokenPortal.withdraw() to release ERC20 to the L1 recipient.
 */

import { EthAddress } from "@aztec/aztec.js/addresses"
import { createLogger, type Logger } from "@aztec/foundation/log"
import { computeL2ToL1MembershipWitness, getL2ToL1MessageLeafId } from "@aztec/stdlib/messaging"
import { TxHash } from "@aztec/stdlib/tx"
import { L1TokenPortalManager } from "@aztec/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { getContract, type Address, type Chain, type Hex } from "viem"
import { sendEmptyTxs, Network } from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { OutboxAbi } from "@aztec/l1-artifacts/OutboxAbi"
import { TokenPortalAbi } from "@aztec/l1-artifacts/TokenPortalAbi"
import type { ExtendedViemWalletClient, ViemContract } from "@aztec/ethereum/types"
import type { EpochNumber } from "@aztec/foundation/schemas"
import type { SiblingPath } from "@aztec/foundation/trees"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"

/**
 * Configuration for L1Withdrawer
 */
export interface L1WithdrawerConfig {
  /** ObsidionTokenPortal address on L1 */
  portalAddress: Address
  /** L1 ERC20 token address */
  tokenAddress: Address
  /** L1 Outbox contract address (from nodeInfo.l1ContractAddresses) */
  outboxAddress: Address
  /** L1 Rollup contract address (from nodeInfo.l1ContractAddresses) */
  rollupAddress: Address
  /** L1 RPC URL */
  l1RpcUrl: string
  /** Relayer private key for signing L1 transactions */
  relayerPrivateKey: Hex
  /** L1 chain */
  l1Chain: Chain
  /** Timeout for waiting operations (in seconds) */
  timeoutSeconds?: number
  /** Whether running in sandbox mode (enables block advancement) */
  network: Network
  /** Fee payment method */
  feePaymentMethod?: FeePaymentMethod
}

/**
 * Parameters for withdrawing tokens to L1
 */
export interface WithdrawParams {
  /** Block number of the claim tx that created the L2→L1 message */
  blockNumber: number
  /** Amount of tokens to withdraw */
  amount: bigint
  /** L1 recipient address */
  recipient: Address
  /** L2 bridge contract address */
  l2BridgeAddress: AztecAddress
  /** L2 claim transaction hash (needed for membership witness computation) */
  l2TxHash: Hex
}

export interface L1Contracts {
  outbox: ViemContract<typeof OutboxAbi>
  portal: ViemContract<typeof TokenPortalAbi>
}

/**
 * L1 Withdrawer - Consumes L2→L1 outbox messages to release ERC20 on L1
 *
 * Usage:
 * 1. After claim() tx is checkpointed, call withdrawToL1 with the block number
 * 2. The withdrawer waits for the block to be proven
 * 3. Computes the membership witness for the L2→L1 message
 * 4. Calls ObsidionTokenPortal.withdraw() to release tokens to the recipient
 */
export class L1Withdrawer {
  private config: L1WithdrawerConfig
  private logger: Logger
  private contracts: L1Contracts | undefined

  constructor(
    private aztecNode: AztecNode,
    private wallet: ObsidionWalletBackend,
    private adminAccount: BaseAccount,
    config: L1WithdrawerConfig,
    logger?: Logger,
  ) {
    this.config = {
      ...config,
      timeoutSeconds: config.timeoutSeconds ?? 300,
      network: config.network,
    }
    this.logger = logger ?? createLogger("L1Withdrawer")
  }

  /**
   * Wait for the L2 block to be proven.
   *
   * In sandbox mode, interleaves empty tx submission with proven block checks
   * to advance the chain state.
   */
  private async waitForProvenBlock(blockNumber: number): Promise<void> {
    this.logger.info(`Waiting for block ${blockNumber} to be proven...`)

    if (this.config.network === Network.SANDBOX) {
      const deadline = Date.now() + this.config.timeoutSeconds! * 1000
      while (Date.now() < deadline) {
        const provenBlock = await this.aztecNode.getProvenBlockNumber()
        this.logger.info(`Proven block: ${provenBlock}, waiting for: ${blockNumber}`)
        if (provenBlock >= blockNumber) {
          this.logger.info(`Block ${blockNumber} is now proven`)
          return
        }
        // Advance the chain by sending empty txs
        this.logger.info("Sandbox mode: sending empty txs to advance blocks")
        await sendEmptyTxs(this.wallet, this.adminAccount, 2, this.config.feePaymentMethod)
      }
      throw new Error(`Timed out waiting for block ${blockNumber} to be proven`)
    }

    // Production mode: poll until proven
    const deadline = Date.now() + this.config.timeoutSeconds! * 1000
    while (Date.now() < deadline) {
      const provenBlock = await this.aztecNode.getProvenBlockNumber()
      if (provenBlock >= blockNumber) {
        this.logger.info(`Block ${blockNumber} is now proven`)
        return
      }
      this.logger.debug(`Proven block: ${provenBlock}, waiting for: ${blockNumber}`)
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }
    throw new Error(`Timed out waiting for block ${blockNumber} to be proven`)
  }

  private async getContracts(extendedClient: ExtendedViemWalletClient): Promise<L1Contracts> {
    if (this.contracts) {
      return this.contracts
    }
    this.contracts = {
      outbox: getContract({
        address: this.config.outboxAddress,
        abi: OutboxAbi,
        client: extendedClient,
      }),
      portal: getContract({
        address: this.config.portalAddress,
        abi: TokenPortalAbi,
        client: extendedClient,
      }),
    }
    return this.contracts
  }

  /**
   * Withdraws funds from the portal by consuming an L2 to L1 message. Returns once the tx is mined on L1.
   * @param amount - Amount to withdraw.
   * @param recipient - Who will receive the funds.
   * @param epochNumber - Epoch number of the message.
   * @param messageIndex - Index of the message.
   * @param siblingPath - Sibling path of the message.
   */
  public async withdrawFunds(
    amount: bigint,
    recipient: EthAddress,
    epochNumber: EpochNumber,
    messageIndex: bigint,
    siblingPath: SiblingPath<number>,
    extendedClient: ExtendedViemWalletClient,
  ): Promise<Hex> {
    this.logger.info(
      `Sending L1 tx to consume message at epoch ${epochNumber} index ${messageIndex} to withdraw ${amount}`,
    )
    if (!this.contracts) {
      this.contracts = await this.getContracts(extendedClient)
    }

    const messageLeafId = getL2ToL1MessageLeafId({ leafIndex: messageIndex, siblingPath })
    const isConsumedBefore = await this.contracts.outbox.read.hasMessageBeenConsumedAtEpoch([
      BigInt(epochNumber),
      messageLeafId,
    ])
    if (isConsumedBefore) {
      throw new Error(
        `L2 to L1 message at epoch ${epochNumber} index ${messageIndex} height ${siblingPath.pathSize} has already been consumed`,
      )
    }

    // Call function on L1 contract to consume the message
    const { request: withdrawRequest } = await this.contracts.portal.simulate.withdraw([
      recipient.toString(),
      amount,
      false,
      BigInt(epochNumber),
      messageIndex,
      siblingPath.toBufferArray().map((buf: Buffer): Hex => `0x${buf.toString("hex")}`),
    ])

    const txReceipt = await extendedClient.waitForTransactionReceipt({
      hash: await extendedClient.writeContract(withdrawRequest),
    })
    const txHash = txReceipt.transactionHash

    const isConsumedAfter = await this.contracts.outbox.read.hasMessageBeenConsumedAtEpoch([
      BigInt(epochNumber),
      messageLeafId,
    ])
    if (!isConsumedAfter) {
      throw new Error(
        `L2 to L1 message at epoch ${epochNumber} index ${messageIndex} height ${siblingPath.pathSize} not consumed after withdrawal`,
      )
    }

    return txHash
  }

  /**
   * Finalize an L2→L1 withdrawal by consuming the outbox message on L1.
   *
   * Steps:
   * 1. Wait for the L2 block to be proven
   * 2. Get the epoch number for the checkpoint containing the block
   * 3. Compute the L2→L1 message leaf
   * 4. Compute the membership witness (sibling path)
   * 5. Call ObsidionTokenPortal.withdraw() to release ERC20 to recipient
   *
   * @param params - Withdrawal parameters
   * @returns L1 transaction hash
   */
  async withdrawToL1(params: WithdrawParams): Promise<Hex> {
    this.logger.info(`Finalizing L2→L1 withdrawal`)
    this.logger.info(`  Block: ${params.blockNumber}`)
    this.logger.info(`  Amount: ${params.amount}`)
    this.logger.info(`  Recipient: ${params.recipient}`)
    this.logger.info(`  L2 Bridge: ${params.l2BridgeAddress.toString()}`)

    // Step 1: Wait for the block to be proven
    await this.waitForProvenBlock(params.blockNumber)

    // Step 2: Create L1 client for portal operations
    const extendedClient = createExtendedL1Client(
      [this.config.l1RpcUrl],
      this.config.relayerPrivateKey,
      this.config.l1Chain,
    )

    // Step 3: Compute the L2→L1 message leaf
    const portalManager = new L1TokenPortalManager(
      EthAddress.fromString(this.config.portalAddress),
      EthAddress.fromString(this.config.tokenAddress),
      undefined, // no handler (faucet) address
      EthAddress.fromString(this.config.outboxAddress),
      extendedClient,
      this.logger,
    )

    const leaf = await portalManager.getL2ToL1MessageLeaf(
      params.amount,
      EthAddress.fromString(params.recipient),
      params.l2BridgeAddress,
      EthAddress.ZERO, // callerOnL1 = address(0) = permissionless withdrawal
    )
    this.logger.info(`  Message leaf: ${leaf.toString()}`)

    // Step 4: Compute membership witness using txHash
    const txHash = TxHash.fromString(params.l2TxHash)
    const witness = await computeL2ToL1MembershipWitness(this.aztecNode, leaf, txHash)
    if (!witness) {
      throw new Error(
        `L2→L1 message not found. ` +
          `Leaf: ${leaf.toString()}, TxHash: ${params.l2TxHash}, Block: ${params.blockNumber}`,
      )
    }
    this.logger.info(`  Leaf index: ${witness.leafIndex}, Epoch: ${witness.epochNumber}`)

    // Step 5: Call portal.withdraw() inline (mirrors L1TokenPortalManager.withdrawFunds)
    // so we can capture the tx hash that withdrawFunds discards.
    const l1txHash = await this.withdrawFunds(
      params.amount,
      EthAddress.fromString(params.recipient),
      witness.epochNumber,
      witness.leafIndex,
      witness.siblingPath,
      extendedClient,
    )
    return l1txHash
  }
}
