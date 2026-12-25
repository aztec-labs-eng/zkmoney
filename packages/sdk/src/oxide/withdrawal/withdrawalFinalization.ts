// L1 finalization reads for oxide withdrawals. This is the sdk-layer home for
// the contract calls the front-core watcher must NOT originate (monorepo layering
// rule): front-core depends on the `WithdrawalFinalizationReader` interface and is
// handed a concrete reader at boot.
//
// The reads:
//   - `isSpent`         — the authoritative per-withdrawal "finalized" signal
//                         (`OxidePortal.$isWithdrawalSpent`). Propagates RPC errors
//                         so the watcher can fail loudly / retry. `spentMany` reads it
//                         for a burn's several withdrawals at one block.
//   - `releasesOf`      — the release txs, once spent: the Etherscan links, the order the
//                         releases ran in, and where the tracker reads what each paid
//                         (`receiptOf`). A missing tx is fine, a wrong one is not.
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { MAINNET_WETH } from "@obsidion/app-client/executors/stablecoin_withdrawal_quote.js"
import {
  getAddress,
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  TransactionReceiptNotFoundError,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem"
import { MULTICALL3_ADDRESS, readBlockTimeMs } from "../../services/sipa/sipaClaim.js"
import type { L1LogPosition } from "../escrow/l1LogPosition.js"

export interface ReleaseSearch {
  /** Explicit scan bounds. Omitted → the last `maxLookbackBlocks` up to head. */
  fromBlock?: bigint
  toBlock?: bigint
}

/** Where L1 logged a withdrawal's release, and the tx that ran it. */
export interface WithdrawalRelease extends L1LogPosition {
  txHash: Hex
}

/** What L1 answered of one withdrawal of several: whether it is spent, or why it did not say. */
export type SpentRead = { status: "success"; result: boolean } | { status: "failure"; error: Error }

/**
 * Read-only view of L1 withdrawal finalization. front-core depends on this type;
 * the concrete `L1WithdrawalFinalizationReader` is injected at boot.
 */
export interface WithdrawalFinalizationReader {
  /** Authoritative done-signal: `OxidePortal.$isWithdrawalSpent(withdrawalId)`. */
  isSpent(withdrawalId: Hex): Promise<boolean>
  /**
   * {@link isSpent} of each of `withdrawalIds`, in their order and all at one L1 block, so no reorg
   * between two reads can show as spent a set that no block holds. A failed answer leaves the
   * others theirs.
   */
  spentMany(withdrawalIds: readonly Hex[]): Promise<readonly SpentRead[]>
  /**
   * The portal's `WithdrawalOrRefund` log of each of `withdrawalIds`, in their order, by one search
   * for all of them. Undefined for one the window holds none of. Propagates RPC errors: a release
   * tells a recovered payout from a paid one.
   */
  releasesOf(
    withdrawalIds: readonly Hex[],
    search?: ReleaseSearch,
  ): Promise<readonly (WithdrawalRelease | undefined)[]>
  /**
   * The receipt of release tx `txHash`, which says what each release in it paid; undefined where L1
   * has none, such as after a reorg dropped it. Propagates RPC errors.
   */
  receiptOf?(txHash: Hex): Promise<Pick<TransactionReceipt, "logs"> | undefined>
  /** The token the portal holds: its `UNDERLYING`. Propagates RPC errors. */
  asset?(): Promise<Address>
  /** Time (ms) of the L1 block a release logged in, so a withdrawal ends at its release rather than
   *  at discovery. Undefined when unreadable. Never throws. */
  blockTimeMs?(blockNumber: bigint): Promise<number | undefined>
  /**
   * Where release tx `txHash` logs the portal's `WithdrawalOrRefund` for `withdrawalId`; undefined when it
   * logs none or has no receipt, such as after a reorg dropped it. Propagates other RPC errors: an
   * escrow's run counts only when logged after it.
   */
  releaseIn?(txHash: Hex, withdrawalId: Hex): Promise<L1LogPosition | undefined>
}

export interface WithdrawalFinalizationReaderConfig {
  /** L1 TEE portal (`tuple.portal`) — home of `$isWithdrawalSpent` + `WithdrawalOrRefund`. */
  portal: Hex
  /** Cap on the backward scan when explicit bounds aren't given. Default 50_000. */
  maxLookbackBlocks?: bigint
  /** Per-`getLogs` chunk size, keeping ranges bounded (PAYG RPC). Default 10_000. */
  logRangeBlocks?: bigint
}

/** The WETH the stablecoin withdrawal executor unwraps a gas share from: it swaps only on mainnet. */
const WETH_WITHDRAWAL_ABI = parseAbi(["event Withdrawal(address indexed src, uint256 wad)"])

/** `IExecutor.Flow.Withdrawal`. */
const WITHDRAWAL_FLOW = 0

const DEFAULT_MAX_LOOKBACK_BLOCKS = 50_000n
const DEFAULT_LOG_RANGE_BLOCKS = 10_000n

/**
 * `OxidePortal.$isWithdrawalSpent(withdrawalId)` — the authoritative "already finalized" read.
 */
export function isWithdrawalSpent(
  client: Pick<PublicClient, "readContract">,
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

/** The portal's `WithdrawalOrRefund` log of each of `withdrawalIds` in `[fromBlock, toBlock]`. */
async function readWithdrawalReleases(
  client: Pick<PublicClient, "getContractEvents">,
  portal: Hex,
  withdrawalIds: readonly Hex[],
  fromBlock: bigint,
  toBlock: bigint,
): Promise<readonly (WithdrawalRelease | undefined)[]> {
  const logs = await client.getContractEvents({
    address: portal,
    abi: OxidePortalAbi,
    eventName: "WithdrawalOrRefund",
    args: { flow: WITHDRAWAL_FLOW, nullifier: [...withdrawalIds] },
    fromBlock,
    toBlock,
    strict: true,
  })
  // A withdrawalId is spent once, so exactly one release logs it.
  return withdrawalIds.map((withdrawalId) => {
    const log = logs.find(({ args }) => args.nullifier === withdrawalId.toLowerCase())
    return (
      log && { txHash: log.transactionHash, blockNumber: log.blockNumber, logIndex: log.logIndex }
    )
  })
}

/** The portal's release of `withdrawalId` in `[fromBlock, toBlock]`: its `WithdrawalOrRefund` log. */
export async function readWithdrawalRelease(
  client: Pick<PublicClient, "getContractEvents">,
  portal: Hex,
  withdrawalId: Hex,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<WithdrawalRelease | undefined> {
  const [release] = await readWithdrawalReleases(client, portal, [withdrawalId], fromBlock, toBlock)
  return release
}

/**
 * Where `receipt` logs `portal`'s `WithdrawalOrRefund` for `withdrawalId`; undefined when it logs
 * none, as the receipt of a tx a reorg ran again can.
 */
export function releaseLoggedIn(
  receipt: Pick<TransactionReceipt, "logs">,
  portal: Hex,
  withdrawalId: Hex,
): L1LogPosition | undefined {
  const release = parseEventLogs({
    abi: OxidePortalAbi,
    eventName: "WithdrawalOrRefund",
    logs: receipt.logs,
    args: { flow: WITHDRAWAL_FLOW, nullifier: withdrawalId },
  }).find((log) => isAddressEqual(log.address, portal))
  return release && { blockNumber: release.blockNumber, logIndex: release.logIndex }
}

/**
 * ETH the stablecoin withdrawal `executor` bought for a gas share in the release tx `receipt` is of,
 * wei: 0 when it skipped the share.
 */
export function gasShareIn(receipt: Pick<TransactionReceipt, "logs">, executor: Address): bigint {
  return parseEventLogs({
    abi: WETH_WITHDRAWAL_ABI,
    eventName: "Withdrawal",
    logs: receipt.logs,
    args: { src: executor },
  })
    .filter((log) => isAddressEqual(log.address, MAINNET_WETH.toString()))
    .reduce((sum, log) => sum + log.args.wad, 0n)
}

export class L1WithdrawalFinalizationReader implements WithdrawalFinalizationReader {
  private readonly portal: Hex
  private readonly maxLookbackBlocks: bigint
  private readonly logRangeBlocks: bigint

  constructor(private readonly client: PublicClient, config: WithdrawalFinalizationReaderConfig) {
    this.portal = config.portal.toLowerCase() as Hex
    this.maxLookbackBlocks = config.maxLookbackBlocks ?? DEFAULT_MAX_LOOKBACK_BLOCKS
    this.logRangeBlocks = config.logRangeBlocks ?? DEFAULT_LOG_RANGE_BLOCKS
  }

  isSpent(withdrawalId: Hex): Promise<boolean> {
    return isWithdrawalSpent(this.client, this.portal, withdrawalId)
  }

  spentMany(withdrawalIds: readonly Hex[]): Promise<readonly SpentRead[]> {
    return this.client.multicall({
      contracts: withdrawalIds.map(
        (withdrawalId) =>
          ({
            address: this.portal,
            abi: OxidePortalAbi,
            functionName: "$isWithdrawalSpent",
            args: [withdrawalId],
          } as const),
      ),
      multicallAddress: MULTICALL3_ADDRESS,
      allowFailure: true,
      // Never split: two calls can answer from two blocks.
      batchSize: 0,
    })
  }

  async releasesOf(
    withdrawalIds: readonly Hex[],
    search?: ReleaseSearch,
  ): Promise<readonly (WithdrawalRelease | undefined)[]> {
    const toBlock = search?.toBlock ?? (await this.client.getBlockNumber())
    const fromBlock =
      search?.fromBlock ??
      (toBlock > this.maxLookbackBlocks ? toBlock - this.maxLookbackBlocks : 0n)

    const found = new Map<Hex, WithdrawalRelease>()
    let left = withdrawalIds
    for (let start = fromBlock; left.length && start <= toBlock; start += this.logRangeBlocks) {
      const end =
        start + this.logRangeBlocks - 1n < toBlock ? start + this.logRangeBlocks - 1n : toBlock
      const releases = await readWithdrawalReleases(this.client, this.portal, left, start, end)
      left.forEach((id, i) => {
        const release = releases[i]
        if (release) found.set(id, release)
      })
      left = left.filter((id) => !found.has(id))
    }
    return withdrawalIds.map((id) => found.get(id))
  }

  async receiptOf(txHash: Hex): Promise<TransactionReceipt | undefined> {
    try {
      return await this.client.getTransactionReceipt({ hash: txHash })
    } catch (e) {
      if (e instanceof TransactionReceiptNotFoundError) return undefined
      throw e
    }
  }

  async asset(): Promise<Address> {
    const asset = await this.client.readContract({
      address: this.portal,
      abi: OxidePortalAbi,
      functionName: "UNDERLYING",
    })
    return getAddress(asset)
  }

  async blockTimeMs(blockNumber: bigint): Promise<number | undefined> {
    try {
      return await readBlockTimeMs(this.client, blockNumber)
    } catch {
      return undefined
    }
  }

  async releaseIn(txHash: Hex, withdrawalId: Hex): Promise<L1LogPosition | undefined> {
    const receipt = await this.receiptOf(txHash)
    return receipt && releaseLoggedIn(receipt, this.portal, withdrawalId)
  }
}
