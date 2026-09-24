// L1 finalization reads for oxide withdrawals. This is the sdk-layer home for
// the contract calls the front-core watcher must NOT originate (monorepo layering
// rule): front-core depends on the `WithdrawalFinalizationReader` interface and is
// handed a concrete reader at boot.
//
// Two reads:
//   - `isSpent`         — the authoritative per-withdrawal "finalized" signal
//                         (`OxidePortal.$isWithdrawalSpent`). Propagates RPC errors
//                         so the watcher can fail loudly / retry.
//   - `resolveL1TxHash` — a best-effort Etherscan-link lookup. Cosmetic; runs only
//                         after `isSpent` is already true, so it never throws and
//                         never blocks `done` — a missing link is fine, a wrong
//                         link is not.
import { OxidePortalAbi } from "@oxide/l1-contracts"
import { type Hex, type PublicClient, decodeFunctionData } from "viem"
import { readBlockTimeMs } from "../services/sipaClaim.js"

/**
 * Minimal mirror of the Atlatl `Pool` withdrawal-settlement functions the relayer
 * submits to (`vendor/oxide/l1-contracts/src/periphery/Pool.sol`). Only what's
 * needed to decode calldata — the `@oxide/l1-contracts` barrel is not imported
 * (browser-bundle safety + realm decoupling).
 *
 * Four Pool process-entrypoint eras are carried: the current one (3-arg, no floor
 * argument — skip-on-failure is the only behavior, so there is no `AllowingSkip`
 * variant), plus the three earlier deployed shapes (6-field `subsidyContext` with a
 * `RewardFloors` floor pair; 5-field `subsidyContext` with a `_minProcessorReward`
 * floor; 7-field `subsidyContext` with `checkpointNumber`).
 * They have distinct 4-byte selectors, so `decodeFunctionData` dispatches to
 * whichever shape the relayer actually submitted. The reader consumes only
 * `args[0]` (portal) and `args[2]` (withdrawals), whose positions are identical
 * in all shapes. `processData` is the ABI-encoded `OxidePortal.withdraw(WithdrawArgs)`
 * calldata, decoded via `OxidePortalAbi` to recover each `withdrawalId`.
 */
const POOL_WITHDRAWAL_ABI = [
  {
    type: "function",
    name: "processWithdrawals",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "pathLength", type: "uint256" },
              { name: "tip", type: "uint256" },
              { name: "policyData", type: "bytes" },
            ],
          },
        ],
      },
    ],
    outputs: [
      { name: "results", type: "tuple[]", components: [{ name: "success", type: "bool" }] },
    ],
  },
  {
    type: "function",
    name: "processWithdrawals",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "pathLength", type: "uint256" },
              { name: "tip", type: "uint256" },
              { name: "policyData", type: "bytes" },
            ],
          },
        ],
      },
      {
        name: "_floors",
        type: "tuple",
        components: [
          { name: "perOp", type: "uint256" },
          { name: "batch", type: "uint256" },
        ],
      },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "processWithdrawalsAllowingSkip",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "pathLength", type: "uint256" },
              { name: "tip", type: "uint256" },
              { name: "policyData", type: "bytes" },
            ],
          },
        ],
      },
      {
        name: "_floors",
        type: "tuple",
        components: [
          { name: "perOp", type: "uint256" },
          { name: "batch", type: "uint256" },
        ],
      },
    ],
    outputs: [
      { name: "results", type: "tuple[]", components: [{ name: "success", type: "bool" }] },
    ],
  },
  {
    type: "function",
    name: "processWithdrawals",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "checkpointNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "tip", type: "uint256" },
            ],
          },
        ],
      },
      { name: "_minProcessorReward", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "processWithdrawalsAllowingSkip",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "checkpointNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "tip", type: "uint256" },
            ],
          },
        ],
      },
      { name: "_minProcessorReward", type: "uint256" },
    ],
    outputs: [
      { name: "results", type: "tuple[]", components: [{ name: "success", type: "bool" }] },
    ],
  },
  {
    type: "function",
    name: "processWithdrawals",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "checkpointNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "pathLength", type: "uint256" },
              { name: "tip", type: "uint256" },
              { name: "policyData", type: "bytes" },
            ],
          },
        ],
      },
      {
        name: "_floors",
        type: "tuple",
        components: [
          { name: "perOp", type: "uint256" },
          { name: "batch", type: "uint256" },
        ],
      },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "processWithdrawalsAllowingSkip",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "checkpointNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "pathLength", type: "uint256" },
              { name: "tip", type: "uint256" },
              { name: "policyData", type: "bytes" },
            ],
          },
        ],
      },
      {
        name: "_floors",
        type: "tuple",
        components: [
          { name: "perOp", type: "uint256" },
          { name: "batch", type: "uint256" },
        ],
      },
    ],
    outputs: [
      { name: "results", type: "tuple[]", components: [{ name: "success", type: "bool" }] },
    ],
  },
] as const

export interface ResolveL1TxHashOptions {
  /** Explicit scan bounds. Omitted → the last `maxLookbackBlocks` up to head. */
  fromBlock?: bigint
  toBlock?: bigint
}

/**
 * Read-only view of L1 withdrawal finalization. front-core depends on this type;
 * the concrete `L1WithdrawalFinalizationReader` is injected at boot.
 */
export interface WithdrawalFinalizationReader {
  /** Authoritative done-signal: `OxidePortal.$isWithdrawalSpent(withdrawalId)`. */
  isSpent(withdrawalId: Hex): Promise<boolean>
  /**
   * Best-effort L1 release tx for the Etherscan link. `amount` is the recipient amount
   * `WithdrawFromAztec` carries: the withdrawal amount minus both tips minus the portal's funding
   * cut. Returns `undefined` on ambiguity, an exhausted window, or no proof of release.
   * Never throws.
   */
  resolveL1TxHash(
    withdrawalId: Hex,
    recipient: Hex,
    amount: bigint,
    options?: ResolveL1TxHashOptions,
  ): Promise<Hex | undefined>
  /** Block time (ms) of a resolved release tx, so a record rebuilt on a new device settles at the
   *  release rather than at discovery. Undefined when unreadable. Never throws. */
  l1TxTimestampMs?(txHash: Hex): Promise<number | undefined>
}

export interface WithdrawalFinalizationReaderConfig {
  /** L1 TEE portal (`tuple.portal`) — home of `$isWithdrawalSpent` + `WithdrawFromAztec`. */
  portal: Hex
  /** Atlatl Pool (`tuple.pool`) — the relayer submits `processWithdrawals*` here. */
  pool: Hex
  /** Cap on the backward scan when explicit bounds aren't given. Default 50_000. */
  maxLookbackBlocks?: bigint
  /** Per-`getLogs` chunk size, keeping ranges bounded (PAYG RPC). Default 10_000. */
  logRangeBlocks?: bigint
}

const DEFAULT_MAX_LOOKBACK_BLOCKS = 50_000n
const DEFAULT_LOG_RANGE_BLOCKS = 10_000n

/**
 * `OxidePortal.$isWithdrawalSpent(withdrawalId)` — the authoritative "already finalized" read.
 */
export function isWithdrawalSpent(
  client: PublicClient,
  portal: Hex,
  withdrawalId: Hex,
): Promise<boolean> {
  return client.readContract({
    address: portal,
    abi: OxidePortalAbi,
    functionName: "$isWithdrawalSpent",
    args: [withdrawalId],
  }) as Promise<boolean>
}

export class L1WithdrawalFinalizationReader implements WithdrawalFinalizationReader {
  private readonly portal: Hex
  private readonly pool: Hex
  private readonly maxLookbackBlocks: bigint
  private readonly logRangeBlocks: bigint

  constructor(private readonly client: PublicClient, config: WithdrawalFinalizationReaderConfig) {
    this.portal = config.portal.toLowerCase() as Hex
    this.pool = config.pool.toLowerCase() as Hex
    this.maxLookbackBlocks = config.maxLookbackBlocks ?? DEFAULT_MAX_LOOKBACK_BLOCKS
    this.logRangeBlocks = config.logRangeBlocks ?? DEFAULT_LOG_RANGE_BLOCKS
  }

  isSpent(withdrawalId: Hex): Promise<boolean> {
    return isWithdrawalSpent(this.client, this.portal, withdrawalId)
  }

  async resolveL1TxHash(
    withdrawalId: Hex,
    recipient: Hex,
    amount: bigint,
    options?: ResolveL1TxHashOptions,
  ): Promise<Hex | undefined> {
    try {
      const target = withdrawalId.toLowerCase()
      const toBlock = options?.toBlock ?? (await this.client.getBlockNumber())
      const fromBlock =
        options?.fromBlock ??
        (toBlock > this.maxLookbackBlocks ? toBlock - this.maxLookbackBlocks : 0n)

      // Anchor on the portal's `WithdrawFromAztec(recipient indexed, amount)` — the
      // proof of release. Only a tx that actually released to `recipient` produces
      // one, so a calldata reference alone (a skipped `processWithdrawalsAllowingSkip`
      // entry) is never a candidate.
      const candidateTxHashes = new Set<Hex>()
      for (let start = fromBlock; start <= toBlock; start += this.logRangeBlocks) {
        const end =
          start + this.logRangeBlocks - 1n < toBlock ? start + this.logRangeBlocks - 1n : toBlock
        const logs = await this.client.getContractEvents({
          address: this.portal,
          abi: OxidePortalAbi,
          eventName: "WithdrawFromAztec",
          args: { recipient },
          fromBlock: start,
          toBlock: end,
          strict: true,
        })
        for (const log of logs) {
          if (log.args.amount === amount && log.transactionHash) {
            candidateTxHashes.add(log.transactionHash)
          }
        }
      }

      // A withdrawalId is spent-once, so exactly one released tx can carry it.
      // Collect all calldata+proof matches and return only when unambiguous.
      const matches: Hex[] = []
      for (const txHash of candidateTxHashes) {
        if (await this.txReleasesWithdrawal(txHash, target)) {
          matches.push(txHash)
        }
      }
      return matches.length === 1 ? matches[0] : undefined
    } catch {
      // Cosmetic link only — never block `done` on an RPC hiccup.
      return undefined
    }
  }

  async l1TxTimestampMs(txHash: Hex): Promise<number | undefined> {
    try {
      const { blockNumber } = await this.client.getTransactionReceipt({ hash: txHash })
      return await readBlockTimeMs(this.client, blockNumber)
    } catch {
      return undefined
    }
  }

  /** True iff `txHash` is a Pool `processWithdrawals*` to our portal that both carries
   *  `target` in its calldata AND succeeded (the `WithdrawFromAztec` log that made it a
   *  candidate is its proof of release). */
  private async txReleasesWithdrawal(txHash: Hex, target: string): Promise<boolean> {
    const tx = await this.client.getTransaction({ hash: txHash })
    if (!tx.to || tx.to.toLowerCase() !== this.pool) return false

    const decoded = this.decodePoolWithdrawals(tx.input)
    if (!decoded) return false
    if (decoded.portalArg.toLowerCase() !== this.portal) return false
    if (!decoded.withdrawalIds.some((id) => id.toLowerCase() === target)) return false

    const receipt = await this.client.getTransactionReceipt({ hash: txHash })
    return receipt.status === "success"
  }

  private decodePoolWithdrawals(input: Hex): { portalArg: Hex; withdrawalIds: Hex[] } | undefined {
    let decoded
    try {
      decoded = decodeFunctionData({ abi: POOL_WITHDRAWAL_ABI, data: input })
    } catch {
      return undefined
    }
    if (
      decoded.functionName !== "processWithdrawals" &&
      decoded.functionName !== "processWithdrawalsAllowingSkip"
    ) {
      return undefined
    }
    // Only args[0] (portal) and args[2] (withdrawals) are read; the trailing element is bigint
    // in the old shapes and a floors struct in the new ones, so it stays `unknown`.
    const args = decoded.args as readonly [Hex, Hex, ReadonlyArray<{ processData: Hex }>, unknown]
    const withdrawalIds: Hex[] = []
    for (const withdrawal of args[2]) {
      const id = this.decodeWithdrawalId(withdrawal.processData)
      if (id) withdrawalIds.push(id)
    }
    return { portalArg: args[0], withdrawalIds }
  }

  private decodeWithdrawalId(processData: Hex): Hex | undefined {
    let decoded
    try {
      decoded = decodeFunctionData({ abi: OxidePortalAbi, data: processData })
    } catch {
      return undefined
    }
    if (decoded.functionName !== "withdraw") return undefined
    const [withdrawArgs] = decoded.args as readonly [{ withdrawalId: Hex }]
    return withdrawArgs.withdrawalId
  }
}
