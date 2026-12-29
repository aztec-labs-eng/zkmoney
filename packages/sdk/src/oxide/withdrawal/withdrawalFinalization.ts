// L1 finalization reads for oxide withdrawals. This is the sdk-layer home for
// the contract calls the front-core watcher must NOT originate (monorepo layering
// rule): front-core depends on the `WithdrawalFinalizationReader` interface and is
// handed a concrete reader at boot.
//
// Two reads:
//   - `isSpent`         — the authoritative per-withdrawal "finalized" signal
//                         (`OxidePortal.$isWithdrawalSpent`). Propagates RPC errors
//                         so the watcher can fail loudly / retry.
//   - `resolveL1TxHash` — the release tx, once `isSpent` is true: the Etherscan link,
//                         and where the tracker reads what the release paid. A
//                         missing tx is fine, a wrong one is not.
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { StablecoinWithdrawalExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { MAINNET_WETH } from "@obsidion/app-client/executors/stablecoin_withdrawal_quote.js"
import {
  erc20Abi,
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  TransactionReceiptNotFoundError,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { readBlockTimeMs } from "../../services/sipa/sipaClaim.js"
import type { L1LogPosition } from "../escrow/l1LogPosition.js"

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
   * The L1 release tx: the portal's `WithdrawalOrRefund` log for `withdrawalId`. Undefined when the
   * window holds none. Propagates RPC errors: the release tells a recovered payout from a paid one.
   */
  resolveL1TxHash(withdrawalId: Hex, options?: ResolveL1TxHashOptions): Promise<Hex | undefined>
  /** Block time (ms) of a resolved release tx, so a record rebuilt on a new device settles at the
   *  release rather than at discovery. Undefined when unreadable. Never throws. */
  l1TxTimestampMs?(txHash: Hex): Promise<number | undefined>
  /**
   * What `txHash` transferred to `recipient` in `token`, or in any token without one, raw units. A
   * release can pay the recipient its tip in DAI beside a payout in another token. Undefined when
   * unreadable. Never throws.
   */
  receivedIn?(txHash: Hex, recipient: Address, token?: Address): Promise<bigint | undefined>
  /**
   * ETH that `unwrapper` unwrapped from WETH in release tx `txHash`, wei: a stablecoin executor's
   * gas share, or what an executor swap's WETH adapter paid. 0 when it unwrapped none. Propagates
   * RPC errors: the answer decides what the screens say arrived.
   */
  ethUnwrappedIn?(txHash: Hex, unwrapper: Address): Promise<bigint>
  /**
   * Who `executor`'s `recover` in release tx `txHash` paid for `withdrawalId`, and how much; undefined when the tx
   * released it the usual way. Propagates RPC errors: the answer decides the record's phase.
   */
  recoveryIn?(
    txHash: Hex,
    executor: Address,
    withdrawalId: Hex,
  ): Promise<WithdrawalRecovery | undefined>
  /**
   * Where release tx `txHash` logs the portal's `WithdrawalOrRefund` for `withdrawalId`; undefined when it
   * logs none or has no receipt, such as after a reorg dropped it. Propagates other RPC errors: an
   * escrow's run counts only when logged after it.
   */
  releaseIn?(txHash: Hex, withdrawalId: Hex): Promise<L1LogPosition | undefined>
}

/** A withdrawal its recovery account released to an address of its own, in the asset as is. */
export interface WithdrawalRecovery {
  recipient: Address
  amount: bigint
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

/** The portal's release of `withdrawalId` in `[fromBlock, toBlock]`: its `WithdrawalOrRefund` log. */
export async function readWithdrawalRelease(
  client: Pick<PublicClient, "getContractEvents">,
  portal: Hex,
  withdrawalId: Hex,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<{ txHash: Hex; blockNumber: bigint; logIndex: number } | undefined> {
  const logs = await client.getContractEvents({
    address: portal,
    abi: OxidePortalAbi,
    eventName: "WithdrawalOrRefund",
    args: { flow: WITHDRAWAL_FLOW, nullifier: withdrawalId },
    fromBlock,
    toBlock,
    strict: true,
  })
  // A withdrawalId is spent once, so exactly one release logs it.
  const [log] = logs
  return (
    log && { txHash: log.transactionHash, blockNumber: log.blockNumber, logIndex: log.logIndex }
  )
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

  async resolveL1TxHash(
    withdrawalId: Hex,
    options?: ResolveL1TxHashOptions,
  ): Promise<Hex | undefined> {
    const toBlock = options?.toBlock ?? (await this.client.getBlockNumber())
    const fromBlock =
      options?.fromBlock ??
      (toBlock > this.maxLookbackBlocks ? toBlock - this.maxLookbackBlocks : 0n)

    for (let start = fromBlock; start <= toBlock; start += this.logRangeBlocks) {
      const end =
        start + this.logRangeBlocks - 1n < toBlock ? start + this.logRangeBlocks - 1n : toBlock
      const release = await readWithdrawalRelease(
        this.client,
        this.portal,
        withdrawalId,
        start,
        end,
      )
      if (release) return release.txHash
    }
    return undefined
  }

  async l1TxTimestampMs(txHash: Hex): Promise<number | undefined> {
    try {
      const { blockNumber } = await this.client.getTransactionReceipt({ hash: txHash })
      return await readBlockTimeMs(this.client, blockNumber)
    } catch {
      return undefined
    }
  }

  async recoveryIn(
    txHash: Hex,
    executor: Address,
    withdrawalId: Hex,
  ): Promise<WithdrawalRecovery | undefined> {
    const { logs } = await this.client.getTransactionReceipt({ hash: txHash })
    const recovered = parseEventLogs({
      abi: StablecoinWithdrawalExecutorAbi,
      eventName: "Recovered",
      logs,
      args: { withdrawalId },
    }).find((log) => isAddressEqual(log.address, executor))
    return recovered && { recipient: recovered.args.recipient, amount: recovered.args.amount }
  }

  async releaseIn(txHash: Hex, withdrawalId: Hex): Promise<L1LogPosition | undefined> {
    const receipt = await this.client
      .getTransactionReceipt({ hash: txHash })
      .catch((e: unknown) => {
        if (e instanceof TransactionReceiptNotFoundError) return undefined
        throw e
      })
    if (!receipt) return undefined
    const { logs } = receipt
    const release = parseEventLogs({
      abi: OxidePortalAbi,
      eventName: "WithdrawalOrRefund",
      logs,
      args: { flow: WITHDRAWAL_FLOW, nullifier: withdrawalId },
    }).find((log) => isAddressEqual(log.address, this.portal))
    return release && { blockNumber: release.blockNumber, logIndex: release.logIndex }
  }

  async ethUnwrappedIn(txHash: Hex, unwrapper: Address): Promise<bigint> {
    const { logs } = await this.client.getTransactionReceipt({ hash: txHash })
    return parseEventLogs({
      abi: WETH_WITHDRAWAL_ABI,
      eventName: "Withdrawal",
      logs,
      args: { src: unwrapper },
    })
      .filter((log) => isAddressEqual(log.address, MAINNET_WETH.toString()))
      .reduce((sum, log) => sum + log.args.wad, 0n)
  }

  async receivedIn(txHash: Hex, recipient: Address, token?: Address): Promise<bigint | undefined> {
    try {
      const { logs } = await this.client.getTransactionReceipt({ hash: txHash })
      return parseEventLogs({
        abi: erc20Abi,
        eventName: "Transfer",
        logs,
        args: { to: recipient },
      })
        .filter((log) => !token || isAddressEqual(log.address, token))
        .reduce((sum, log) => sum + log.args.value, 0n)
    } catch {
      return undefined
    }
  }
}
