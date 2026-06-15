/**
 * L1 Withdrawer — Finalizes L2→L1 withdrawals for paylink claims.
 *
 * After the L2 bridge `withdraw(from, l1_recipient, amount)` runs, tokens
 * are burned on L2 and an L2→L1 message is placed in the Aztec outbox.
 * This module waits for the burn block to be proven, then drives oxide's
 * `withdrawPublished` helper which:
 *   1. Fetches the burn tx's `publish_withdrawal` log via `fromPublished`
 *      (yields `(l1Recipient, amount, processorTip, proverTip, randomness,
 *      withdrawalSignature, anchorBlockHash)` for the selected withdrawal index).
 *   2. Computes the L2→L1 outbox membership witness.
 *   3. Asks the TEE signer for `signWithdrawalFinalization` over
 *      `buildWithdrawalFinalDigest({ archiveRoot, withdrawalId, messageHash })`.
 *   4. Submits `TEEPortal.withdraw` with the real `withdrawalId` /
 *      `teeSignature`.
 *
 * Caller responsibility: fetch `archiveRoot = rollup.archiveAt(epochNumber)`
 * for the proven epoch the burn lives in, before invoking us. We resolve it
 * inline here from the existing rollup contract address in the relayer config.
 *
 * Wraps the call with an outer retry loop, an `AlreadyConsumedError`
 * sentinel + `MessageConsumed` event scan for recovering a prior L1 txHash
 * on a re-run, and the `waitForProvenBlock` poll for the burn epoch.
 */

import { EthAddress } from "@aztec/aztec.js/addresses"
import { createLogger, type Logger } from "@aztec/foundation/log"
import { TxHash } from "@aztec/stdlib/tx"
import type { BlockNumber } from "@aztec/foundation/branded-types"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { getContract, type Address, type Chain, type Hex, type LocalAccount } from "viem"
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
  /**
   * Relayer signer for L1 transactions. Exactly one of `relayerPrivateKey`
   * (dev tier — raw key) or `relayerAccount` (staging/prod — KMS-backed
   * viem LocalAccount) must be set. createExtendedL1Client accepts either
   * shape natively.
   */
  relayerPrivateKey?: Hex
  /** Pre-built viem LocalAccount (e.g., createKmsAccount) for KMS-backed signing. */
  relayerAccount?: LocalAccount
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
   * Ensure the witness-reference block (`checkpointEndBlock.number + 1`) for
   * a given archive root exists on the node. `withdrawPublished` resolves the
   * archive internally and needs that successor block as the membership-
   * witness anchor; if it doesn't exist, the helper throws before sending.
   *
   * In sandbox / test environments the sequencer only produces L2 blocks for
   * pending txs, so we nudge it with a single empty tx. In production blocks
   * advance continuously, so this is normally a no-op fast-path; we still
   * poll briefly in case the proof landed at the exact tip.
   */
  private async ensureWitnessReferenceBlock(archiveRoot: Fr): Promise<void> {
    const checkpointEndBlock = await this.aztecNode.getBlockByArchive(archiveRoot)
    if (!checkpointEndBlock) {
      throw new Error(`No L2 block found whose archive matches ${archiveRoot.toString()}`)
    }
    const requiredBlock = checkpointEndBlock.number + 1

    if ((await this.aztecNode.getBlockNumber()) >= requiredBlock) {
      return
    }

    if (this.config.network === Network.SANDBOX) {
      this.logger.info(
        `Witness-reference block ${requiredBlock} not produced yet; nudging sandbox with empty tx`,
      )
      await sendEmptyTxs(this.wallet, this.adminAccount, 1, this.config.feePaymentMethod)
      return
    }

    const deadline = Date.now() + this.config.timeoutSeconds! * 1000
    while (Date.now() < deadline) {
      if ((await this.aztecNode.getBlockNumber()) >= requiredBlock) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }
    throw new Error(`Timed out waiting for witness-reference block ${requiredBlock}`)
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
   * and submits the call.
   *
   * We skip computing the membership witness externally: oxide's
   * `AssertedTokenContract` emits an L2→L1 message that the obsidion-side
   * `L1TokenPortalManager.getL2ToL1MessageLeaf` can't reproduce, so the
   * external `computeL2ToL1MembershipWitness` lookup against that leaf
   * fails. `withdrawPublished` fetches the burn's `publish_withdrawal` log
   * and builds the right witness internally instead.
   *
   * @param burnTxHash    Hash of the L2 burn tx that emitted `publish_withdrawal`.
   * @param l2BridgeAddress L2 AssertedTokenContract address.
   * @param checkpointNumber Checkpoint that the burn block lives in — used
   *                      to look up the archive root via `rollup.archiveAt`.
   * @param extendedClient Pre-built ExtendedViemWalletClient.
   */
  public async withdrawFunds(
    burnTxHash: TxHash,
    l2BridgeAddress: AztecAddress,
    checkpointNumber: number | bigint,
    extendedClient: ExtendedViemWalletClient,
  ): Promise<Hex> {
    this.logger.info(
      `Finalizing L2→L1 withdrawal: burn=${burnTxHash.toString()}, checkpoint=${checkpointNumber}`,
    )

    // Resolve the archive root for the burn's checkpoint. `withdrawPublished`
    // verifies that the burn's `anchorBlockHash` is reachable from this
    // archive — if we pass a stale archive, the helper throws before sending.
    const rollup = getContract({
      address: this.config.rollupAddress,
      abi: RollupAbi,
      client: extendedClient,
    })
    const archiveRootHex = (await rollup.read.archiveAt([BigInt(checkpointNumber)])) as Hex
    const archiveRoot = Fr.fromString(archiveRootHex)
    this.logger.info(`Archive root @ checkpoint ${checkpointNumber}: ${archiveRoot.toString()}`)

    // `withdrawPublished` → `resolveArchive` requires the block AFTER the
    // checkpoint-end block (the "witness-reference block") to exist. In the
    // sandbox the sequencer only produces L2 blocks for pending txs — when
    // the burn was the chain tip, no successor block exists yet and the
    // helper throws before sending. Mirrors oxide's `ensureArchiveForBlock`.
    await this.ensureWitnessReferenceBlock(archiveRoot)

    // Build oxide's typed portal wrapper bound to the deployed address.
    // `withdrawPublished` uses this for the actual `.write.withdraw(...)`.
    const teePortal = new TEEPortalContract(
      extendedClient,
      EthAddress.fromString(this.config.portalAddress),
    )

    // Call oxide's withdrawPublished — runs the full flow:
    //   fromPublished(node, txHash, withdrawalIndex) → (l1Recipient, amount,
    //     processorTip, proverTip, randomness, withdrawalSignature, anchorBlockHash)
    //   computeWithdrawalWitness (outbox membership witness)
    //   signer.signWithdrawalFinalization({ archiveRoot, withdrawal, ... }) → finalDigest + ECDSA
    //   portal.withdraw(...)
    // `withdrawalIndex: 0` selects the first (only) published withdrawal — a
    // single relayer burn emits exactly one `publish_withdrawal` entry.
    const writeResult = await withdrawPublished(
      {
        portal: teePortal,
        node: this.aztecNode,
        signer: this.teeSigner,
        contract: l2BridgeAddress,
      },
      { txHash: burnTxHash, archiveRoot, withdrawalIndex: 0 },
      { waitForReceipt: true },
    )

    if (!writeResult.txHash) {
      throw new Error(
        `withdrawPublished returned no L1 txHash (checkpoint=${checkpointNumber}, burn=${burnTxHash.toString()})`,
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

    // Step 1: Wait for the burn block to be proven.
    await this.waitForProvenBlock(params.blockNumber)

    // Step 2: Create L1 client for portal operations.
    // createExtendedL1Client accepts string | LocalAccount | PrivateKeyAccount
    // | HDAccount; pass whichever signer source we got (KMS or raw PK).
    const signer = this.config.relayerAccount ?? this.config.relayerPrivateKey
    if (!signer) {
      throw new Error(
        "L1Withdrawer: neither relayerAccount nor relayerPrivateKey set on config",
      )
    }
    const extendedClient = createExtendedL1Client(
      [this.config.l1RpcUrl],
      signer,
      this.config.l1Chain,
    )

    // Step 3: Resolve the burn block's checkpoint — used to look up the
    // archive root that `withdrawPublished` verifies the burn against.
    // (We don't compute an L2→L1 leaf + membership witness externally
    // because `withdrawPublished` does that internally from the burn log.)
    const burnBlock = await this.aztecNode.getBlock(params.blockNumber as BlockNumber)
    if (!burnBlock) {
      throw new Error(`Burn block ${params.blockNumber} not found on node`)
    }
    const checkpointNumber = burnBlock.checkpointNumber
    this.logger.info(`  Checkpoint: ${checkpointNumber}`)

    // Step 4: Drive `withdrawPublished` via withdrawFunds — fetches the
    // burn log, computes the outbox witness internally, signs the final
    // digest with the TEE, submits the L1 call.
    const txHash = TxHash.fromString(params.l2TxHash)
    const l1txHash = await this.withdrawFunds(
      txHash,
      params.l2BridgeAddress,
      checkpointNumber,
      extendedClient,
    )
    return l1txHash
  }
}
