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
import { Fr } from "@aztec/foundation/curves/bn254"
import {
  computeL2ToL1MembershipWitnessFromMessagesInEpoch,
  getL2ToL1MessageLeafId,
  type L2ToL1MembershipWitness,
} from "@aztec/stdlib/messaging"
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
 * Sentinel error for the case where the outbox message was already consumed
 * by a prior attempt and we can't recover the l1 txHash from logs. The worker
 * treats this as a soft success (mark job done, no l1TxHash) rather than a
 * failure, since the user's funds did arrive on L1.
 */
export class AlreadyConsumedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AlreadyConsumedError"
  }
}

const ZERO_BYTES32: Hex = `0x${"0".repeat(64)}`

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

    // Proven-block waits regularly span 20–40 minutes in production. A single
    // transient 5xx from the Aztec node should not abort the whole job —
    // retry-per-attempt with a small consecutive-failure cap instead.
    const MAX_CONSECUTIVE_NODE_ERRORS = 3
    let consecutiveErrors = 0

    const tryGetProvenBlock = async (): Promise<number | null> => {
      try {
        const n = await this.aztecNode.getProvenBlockNumber()
        consecutiveErrors = 0
        return n
      } catch (err) {
        consecutiveErrors++
        this.logger.warn(
          `getProvenBlockNumber attempt failed (${consecutiveErrors}/${MAX_CONSECUTIVE_NODE_ERRORS}): ${
            err instanceof Error ? err.message : err
          }`,
        )
        if (consecutiveErrors >= MAX_CONSECUTIVE_NODE_ERRORS) {
          throw err
        }
        return null
      }
    }

    if (this.config.network === Network.SANDBOX) {
      const deadline = Date.now() + this.config.timeoutSeconds! * 1000
      while (Date.now() < deadline) {
        const provenBlock = await tryGetProvenBlock()
        if (provenBlock !== null) {
          this.logger.info(`Proven block: ${provenBlock}, waiting for: ${blockNumber}`)
          if (provenBlock >= blockNumber) {
            this.logger.info(`Block ${blockNumber} is now proven`)
            return
          }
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
      const provenBlock = await tryGetProvenBlock()
      if (provenBlock !== null) {
        if (provenBlock >= blockNumber) {
          this.logger.info(`Block ${blockNumber} is now proven`)
          return
        }
        this.logger.debug(`Proven block: ${provenBlock}, waiting for: ${blockNumber}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }
    throw new Error(`Timed out waiting for block ${blockNumber} to be proven`)
  }

  /**
   * Scan the outbox for a `MessageConsumed` event matching this epoch and
   * messageHash. Returns the L1 tx hash that consumed it, or `null` if none
   * is found within the search window or the lookup fails.
   *
   * Used by the already-consumed recovery path so a successful prior withdraw
   * surfaces as `done` (with the real l1TxHash) rather than `failed`.
   * The search window is bounded to ~10k blocks to stay under eth_getLogs
   * provider limits — outbox consumption happens close in time to the submit,
   * so that's generous.
   *
   * Null return is benign: the worker falls back to `AlreadyConsumedError` →
   * marks the job `done` without an `l1TxHash`. The user's funds still
   * arrived on L1 — the only missing piece is the Etherscan link.
   */
  private async findMessageConsumedTxHash(
    extendedClient: ExtendedViemWalletClient,
    epoch: bigint,
    messageHash: Hex,
  ): Promise<Hex | null> {
    try {
      const latest = await extendedClient.getBlockNumber()
      const SEARCH_WINDOW = 10_000n
      const fromBlock = latest > SEARCH_WINDOW ? latest - SEARCH_WINDOW : 0n
      const logs = await extendedClient.getContractEvents({
        address: this.config.outboxAddress,
        abi: OutboxAbi,
        eventName: "MessageConsumed",
        args: { epoch, messageHash },
        fromBlock,
        toBlock: latest,
      })
      const hit = logs[0]
      return hit?.transactionHash ?? null
    } catch (err) {
      this.logger.warn(
        `findMessageConsumedTxHash failed: ${err instanceof Error ? err.message : err}`,
      )
      return null
    }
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
      // A previous withdraw attempt already consumed this message — the
      // withdrawal succeeded. Resolve the tx hash from the MessageConsumed
      // event so the client bubble shows "done" with a working Etherscan
      // link, rather than `failed`. If event lookup fails (log compaction,
      // RPC issue), fall back to surfacing a distinct "already-consumed"
      // sentinel so the job worker marks it done with no tx hash.
      this.logger.info(
        `L2→L1 message at epoch ${epochNumber} index ${messageIndex} already consumed; recovering l1 txHash`,
      )
      // messageLeafId is a bigint; convert to the 32-byte hex the event log
      // uses. Pad to 64 nibbles so the topic filter matches.
      const messageHashHex: Hex = `0x${messageLeafId.toString(16).padStart(64, "0")}`
      const priorTxHash = await this.findMessageConsumedTxHash(
        extendedClient,
        BigInt(epochNumber),
        messageHashHex,
      )
      if (priorTxHash) {
        return priorTxHash
      }
      // Last resort: throw a distinguishable error so the worker can decide
      // whether to mark the job done without an l1TxHash.
      throw new AlreadyConsumedError(
        `L2→L1 message at epoch ${epochNumber} index ${messageIndex} already consumed (prior tx hash unavailable)`,
      )
    }

    // Call function on L1 contract to consume the message. The witness was
    // already matched against the on-chain epoch root by `withdrawToL1`, so
    // simulate is now just the TOCTOU guard against the rollup overwriting
    // `roots[epoch].root` between our root read and this call.
    const { request: withdrawRequest } = await this.contracts.portal.simulate.withdraw([
      recipient.toString(),
      amount,
      false,
      BigInt(epochNumber),
      messageIndex,
      siblingPath.toBufferArray().map((buf: Buffer): Hex => `0x${buf.toString("hex")}`),
    ])

    // Hard timeout on the L1 receipt wait so a stuck RPC can't park a worker
    // slot indefinitely. The 180s budget covers the block-time window plus a
    // few retries; anything longer is a stuck mempool and a human-visible
    // incident worth surfacing.
    const RECEIPT_TIMEOUT_MS = 180_000
    const txHashSent = await extendedClient.writeContract(withdrawRequest)
    const txReceipt = await extendedClient.waitForTransactionReceipt({
      hash: txHashSent,
      timeout: RECEIPT_TIMEOUT_MS,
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

    // Step 4: Pick a membership witness that matches the epoch root currently
    // committed on L1. The Aztec node's view of the epoch can be ahead of
    // whatever (possibly partial) proof the rollup last submitted; submitting
    // a witness built from the node's full view would then revert on L1 with
    // MerkleLib__InvalidRoot. Truncating `messagesInEpoch` to the prefix the
    // rollup actually committed produces the witness L1 accepts.
    const txHash = TxHash.fromString(params.l2TxHash)
    const receipt = await this.aztecNode.getTxReceipt(txHash)
    if (receipt.epochNumber === undefined) {
      throw new Error(
        `L2 tx ${params.l2TxHash} has no epoch yet — block ${params.blockNumber} may not be settled`,
      )
    }

    if (!this.contracts) {
      this.contracts = await this.getContracts(extendedClient)
    }
    const l1Root = (await this.contracts.outbox.read.getRootData([
      BigInt(receipt.epochNumber),
    ])) as Hex
    if (l1Root === ZERO_BYTES32) {
      throw new Error(
        `Epoch ${receipt.epochNumber} root not yet submitted to L1 outbox; will retry job`,
      )
    }

    const match = await findWitnessMatchingL1Root(this.aztecNode, leaf, txHash, l1Root)
    if (match.kind !== "match") {
      this.logger.warn(
        `No witness matches L1 root ${l1Root} for epoch ${receipt.epochNumber}: ` +
          `${match.kind} (node checkpoints=${match.checkpointCount ?? "?"})`,
      )
      throw new Error(
        `No truncation of epoch ${receipt.epochNumber} produces L1 root ${l1Root}; ` +
          `node appears ahead of rollup proof — will retry job`,
      )
    }

    return this.withdrawFunds(
      params.amount,
      EthAddress.fromString(params.recipient),
      match.witness.epochNumber,
      match.witness.leafIndex,
      match.witness.siblingPath,
      extendedClient,
    )
  }
}

type FindWitnessResult =
  | { kind: "match"; witness: L2ToL1MembershipWitness; truncatedTo: number }
  | { kind: "no-match"; checkpointCount: number }
  | { kind: "missing-data"; checkpointCount?: number }

/**
 * Find a membership witness whose locally-computed epoch root equals the
 * root currently committed on L1.
 *
 * The Aztec node may have seen more checkpoints for the epoch than the
 * rollup has rolled up. Iterating truncations of `messagesInEpoch` from
 * the node's full view down to the prefix that just includes this
 * message's checkpoint covers every partial-proof shape L1 might be
 * holding.
 */
async function findWitnessMatchingL1Root(
  node: AztecNode,
  leaf: Fr,
  txHash: TxHash,
  l1Root: Hex,
): Promise<FindWitnessResult> {
  const { epochNumber, blockNumber } = await node.getTxReceipt(txHash)
  if (epochNumber === undefined || blockNumber === undefined) {
    return { kind: "missing-data" }
  }

  const [messagesInEpoch, block, txEffect, checkpointsData] = await Promise.all([
    node.getL2ToL1Messages(epochNumber),
    node.getBlock(blockNumber),
    node.getTxEffect(txHash),
    node.getCheckpointsDataForEpoch(epochNumber),
  ])
  if (messagesInEpoch.length === 0 || !block || !txEffect) {
    return { kind: "missing-data", checkpointCount: messagesInEpoch.length }
  }

  const checkpointIndex = checkpointsData.findIndex(
    (c) => c.checkpointNumber === block.checkpointNumber,
  )
  if (checkpointIndex === -1) {
    return { kind: "missing-data", checkpointCount: messagesInEpoch.length }
  }

  const l1RootBuf = Buffer.from(l1Root.slice(2), "hex")

  for (let n = messagesInEpoch.length; n > checkpointIndex; n--) {
    const truncated = messagesInEpoch.slice(0, n)
    const { root, leafIndex, siblingPath } = computeL2ToL1MembershipWitnessFromMessagesInEpoch(
      truncated,
      leaf,
      checkpointIndex,
      block.indexWithinCheckpoint,
      txEffect.txIndexInBlock,
    )
    if (root.toBuffer().equals(l1RootBuf)) {
      return {
        kind: "match",
        witness: { root, leafIndex, siblingPath, epochNumber },
        truncatedTo: n,
      }
    }
  }

  return { kind: "no-match", checkpointCount: messagesInEpoch.length }
}
