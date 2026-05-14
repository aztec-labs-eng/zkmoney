/**
 * L1 Withdrawer — Finalizes L2→L1 withdrawals for paylink claims.
 *
 * After the L2 bridge `withdraw(from, l1_recipient, amount)` runs, tokens
 * are burned on L2 and an L2→L1 message is placed in the Aztec outbox.
 * This module waits for the burn block to be proven, then drives oxide's
 * `withdrawPublished` helper which:
 *   1. Fetches the burn tx's `publish_withdrawal` log via
 *      `fetchPublishedWithdrawal` (yields `(l1Recipient, amount, exitSig,
 *      anchorBlockHash)`).
 *   2. Computes the L2→L1 outbox membership witness.
 *   3. Asks the TEE signer for `signExitFinalization` over
 *      `buildWithdrawalFinalDigest({ archiveRoot, withdrawalDigest, messageHash })`.
 *   4. Submits `TEEPortal.withdraw` with the real `_withdrawalDigest` /
 *      `_teeSignature`.
 *
 * Caller responsibility: fetch `archiveRoot = rollup.archiveAt(epochNumber)`
 * for the proven epoch the burn lives in, before invoking us. We resolve it
 * inline here from the existing rollup contract address in the relayer config.
 *
 * Retained from the pre-Phase-4 implementation: outer retry loop,
 * AlreadyConsumedError sentinel, MessageConsumed event scan for recovering
 * a prior L1 txHash, and `waitForProvenBlock`.
 */

import { EthAddress } from "@aztec/aztec.js/addresses"
import { createLogger, type Logger } from "@aztec/foundation/log"
import { TxHash } from "@aztec/stdlib/tx"
import { computeL2ToL1MembershipWitness, getL2ToL1MessageLeafId } from "@aztec/stdlib/messaging"
import { L1TokenPortalManager } from "@aztec/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { getContract, type Address, type Chain, type Hex } from "viem"
import { sendEmptyTxs, Network } from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { OutboxAbi } from "@aztec/l1-artifacts/OutboxAbi"
import { RollupAbi } from "@aztec/l1-artifacts/RollupAbi"
// Use the vendored oxide TEEPortal ABI rather than @aztec/l1-artifacts/
// TokenPortalAbi (the generic Aztec sample portal). The withdraw signature
// is `(address, uint256, uint256, uint256, bytes32[], uint256, bytes32, bytes)`.
import { TEEPortalAbi } from "@obsidion/l1-bridge"
import type { ExtendedViemWalletClient, ViemContract } from "@aztec/ethereum/types"
import type { EpochNumber } from "@aztec/foundation/schemas"
import type { SiblingPath } from "@aztec/foundation/trees"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { TEEPortalContract } from "@oxide/l1-contracts"
import { withdrawPublished } from "@oxide/oxide-client/l1_operations.js"
import type { ITEESigner } from "./tee/index.js"

/**
 * Configuration for L1Withdrawer
 */
export interface L1WithdrawerConfig {
  /** TEEPortal address on L1 */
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
  portal: ViemContract<typeof TEEPortalAbi>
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

/**
 * L1 Withdrawer - Consumes L2→L1 outbox messages to release ERC20 on L1
 *
 * Usage:
 * 1. After claim() tx is checkpointed, call withdrawToL1 with the block number
 * 2. The withdrawer waits for the block to be proven
 * 3. Computes the membership witness for the L2→L1 message
 * 4. Calls TEEPortal.withdraw() to release tokens to the recipient
 */
export class L1Withdrawer {
  private config: L1WithdrawerConfig
  private logger: Logger
  private contracts: L1Contracts | undefined

  constructor(
    private aztecNode: AztecNode,
    private wallet: ObsidionWalletBackend,
    private adminAccount: BaseAccount,
    private teeSigner: ITEESigner,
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
          `getProvenBlockNumber attempt failed (${consecutiveErrors}/${MAX_CONSECUTIVE_NODE_ERRORS}): ${err instanceof Error ? err.message : err}`,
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
        abi: TEEPortalAbi,
        client: extendedClient,
      }),
    }
    return this.contracts
  }

  /**
   * Drive `TEEPortal.withdraw` via oxide's `withdrawPublished` helper —
   * fetches the burn tx's `publish_withdrawal` log, builds the outbox
   * membership witness, asks the TEE for the final-digest ECDSA signature,
   * and submits the call. Wraps with the already-consumed recovery path.
   *
   * @param burnTxHash    Hash of the L2 burn tx that emitted `publish_withdrawal`.
   * @param l2BridgeAddress L2 AssertedTokenContract address.
   * @param epochNumber   Outbox epoch the burn lives in; used for the
   *                      already-consumed precheck and `rollup.archiveAt`.
   * @param messageIndex  Outbox leaf index of the burn's L2→L1 message.
   * @param siblingPath   Membership-witness sibling path.
   * @param extendedClient Pre-built ExtendedViemWalletClient.
   */
  public async withdrawFunds(
    burnTxHash: TxHash,
    l2BridgeAddress: AztecAddress,
    epochNumber: EpochNumber,
    messageIndex: bigint,
    siblingPath: SiblingPath<number>,
    extendedClient: ExtendedViemWalletClient,
  ): Promise<Hex> {
    this.logger.info(
      `Finalizing L2→L1 withdrawal: burn=${burnTxHash.toString()}, epoch=${epochNumber}, index=${messageIndex}`,
    )
    if (!this.contracts) {
      this.contracts = await this.getContracts(extendedClient)
    }

    // Already-consumed precheck — preserves the recovery path so a re-run
    // after a partial success surfaces as `done` with the prior L1 txHash
    // rather than reverting.
    const messageLeafId = getL2ToL1MessageLeafId({ leafIndex: messageIndex, siblingPath })
    const isConsumedBefore = await this.contracts.outbox.read.hasMessageBeenConsumedAtEpoch([
      BigInt(epochNumber),
      messageLeafId,
    ])
    if (isConsumedBefore) {
      this.logger.info(
        `L2→L1 message at epoch ${epochNumber} index ${messageIndex} already consumed; recovering l1 txHash`,
      )
      const messageHashHex: Hex = `0x${messageLeafId.toString(16).padStart(64, "0")}`
      const priorTxHash = await this.findMessageConsumedTxHash(
        extendedClient,
        BigInt(epochNumber),
        messageHashHex,
      )
      if (priorTxHash) {
        return priorTxHash
      }
      throw new AlreadyConsumedError(
        `L2→L1 message at epoch ${epochNumber} index ${messageIndex} already consumed (prior tx hash unavailable)`,
      )
    }

    // Resolve the archive root for the burn's checkpoint. The relayer treats
    // epoch as checkpoint today (1:1 in sandbox); production may diverge.
    const rollup = getContract({
      address: this.config.rollupAddress,
      abi: RollupAbi,
      client: extendedClient,
    })
    const archiveRootHex = (await rollup.read.archiveAt([BigInt(epochNumber)])) as Hex
    const archiveRoot = Fr.fromString(archiveRootHex)
    this.logger.info(`Archive root @ checkpoint ${epochNumber}: ${archiveRoot.toString()}`)

    // Build oxide's typed portal wrapper bound to the deployed address.
    // `withdrawPublished` uses this for the actual `.write.withdraw(...)`.
    const teePortal = new TEEPortalContract(
      extendedClient,
      EthAddress.fromString(this.config.portalAddress),
    )

    // Call oxide's withdrawPublished — runs the full flow:
    //   fetchPublishedWithdrawal(node, txHash) → (l1Recipient, amount, exitSig, anchorBlockHash)
    //   signer.signExitFinalization({ archiveRoot, withdrawalDigest, messageHash }) → finalDigest + ECDSA
    //   portal.withdraw(...) with all 8 args
    const writeResult = await withdrawPublished(
      {
        portal: teePortal,
        node: this.aztecNode,
        signer: this.teeSigner,
        contract: l2BridgeAddress,
      },
      { txHash: burnTxHash, archiveRoot },
      { waitForReceipt: true },
    )

    if (!writeResult.txHash) {
      throw new Error(
        `withdrawPublished returned no L1 txHash (epoch=${epochNumber}, index=${messageIndex})`,
      )
    }

    // Post-write integrity check: ensure the message is actually consumed.
    // (Belt-and-suspenders — withdrawPublished already verified the receipt.)
    const isConsumedAfter = await this.contracts.outbox.read.hasMessageBeenConsumedAtEpoch([
      BigInt(epochNumber),
      messageLeafId,
    ])
    if (!isConsumedAfter) {
      throw new Error(
        `L2 to L1 message at epoch ${epochNumber} index ${messageIndex} not consumed after withdrawal`,
      )
    }

    return writeResult.txHash
  }

  /**
   * Finalize an L2→L1 withdrawal by consuming the outbox message on L1.
   *
   * Steps:
   * 1. Wait for the L2 block to be proven
   * 2. Get the epoch number for the checkpoint containing the block
   * 3. Compute the L2→L1 message leaf
   * 4. Compute the membership witness (sibling path)
   * 5. Call TEEPortal.withdraw() to release ERC20 to recipient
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

    // Step 5: Drive `withdrawPublished` via withdrawFunds — fetches the
    // burn log, signs the final digest with the TEE, submits the L1 call.
    const l1txHash = await this.withdrawFunds(
      txHash,
      params.l2BridgeAddress,
      witness.epochNumber,
      witness.leafIndex,
      witness.siblingPath,
      extendedClient,
    )
    return l1txHash
  }
}
