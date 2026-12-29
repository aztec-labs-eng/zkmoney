/**
 * L1 reads over a swap-on-withdraw escrow, for the client that has to notice when nobody runs the
 * swap. Oxide's relayer drops an operation whose `deployAndExecute` keeps reverting and exposes no
 * status, so the wallet watches the escrow itself: its DAI balance says whether it is still funded,
 * its code says whether a `deployAndExecute` (or deploy-only `deploy`) ever ran, and a
 * `deployAndExecute` simulation says whether the route can deliver at all.
 */
import {
  BaseError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
  RawContractError,
  erc20Abi,
  isAddressEqual,
  parseEventLogs,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import {
  LegacySwapEscrowEventsAbi,
  SwapEscrowAbi,
  SwapEscrowFactoryAbi,
} from "@obsidion/l1-contracts/swap_on_withdraw.js"
import { loggedBefore, type L1LogPosition } from "./l1LogPosition.js"

export interface SwapEscrowReader {
  /** DAI held at the escrow. Zero once the swap ran or the DAI was recovered. */
  daiBalance(escrow: Address): Promise<bigint>
  /** `token` held at the escrow: what a bridge refunded once its run deposited. */
  tokenBalance(token: Address, escrow: Address): Promise<bigint>
  /** Whether the escrow has code. A clone only appears through `deployAndExecute` or `deploy`. */
  isDeployed(escrow: Address): Promise<boolean>
  /**
   * Whether the escrow's `factory.deployAndExecute(args)` call `data`, sent by `sender`, would succeed now.
   * False only on a contract revert (a min-out miss, an ETH recipient that rejects ETH); an RPC failure
   * throws so the caller retries. `deployAndExecute` pays its sender the tip, and an ERC20 refuses the
   * zero address, so `sender` is a real payee.
   */
  deploySimulates(factory: Address, data: Hex, sender: Address): Promise<boolean>
  /**
   * The factory's first execution log for `escrow` logged after `after`. Anyone can fund and run an
   * escrow, so given the withdrawal's release log, a run logged before it moved someone else's DAI.
   * Undefined when none is in the lookback window; an RPC failure throws so the caller retries
   * rather than reading it as "no swap".
   */
  executedLog(
    factory: Address,
    escrow: Address,
    after?: L1LogPosition,
  ): Promise<EscrowLog | undefined>
  /**
   * The escrow's first recovery log after `after`, of `token` when given: which tx moved what out,
   * and where. Undefined when none is in the lookback window; an RPC failure throws.
   */
  recoveredLog(
    escrow: Address,
    filter?: { after?: L1LogPosition; token?: Address },
  ): Promise<SwapEscrowRecovery | undefined>
  /** The factory's run of `escrow` and the escrow's recovery that tx `txHash` logged. */
  logsIn(
    txHash: Hex,
    factory: Address,
    escrow: Address,
  ): Promise<{ executed?: EscrowLog; recovered?: SwapEscrowRecovery }>
}

/** An escrow's log: its tx, and where it sits in chain order. */
export interface EscrowLog extends L1LogPosition {
  txHash: Hex
}

export interface SwapEscrowRecovery extends EscrowLog {
  target: Address
  /** What the recovery moved: `amount` base units of `token`. */
  token: Address
  amount: bigint
}

export interface SwapEscrowReaderConfig {
  /** The withdrawn token (`tuple.token`). */
  dai: Address
  /** Cap on the backward log scan. Default 50_000. */
  maxLookbackBlocks?: bigint
  /** Per-`getLogs` chunk size, keeping ranges bounded (PAYG RPC). Default 10_000. */
  logRangeBlocks?: bigint
}

const DEFAULT_MAX_LOOKBACK_BLOCKS = 50_000n
const DEFAULT_LOG_RANGE_BLOCKS = 10_000n

export class L1SwapEscrowReader implements SwapEscrowReader {
  private readonly dai: Address
  private readonly maxLookbackBlocks: bigint
  private readonly logRangeBlocks: bigint

  constructor(private readonly client: PublicClient, config: SwapEscrowReaderConfig) {
    this.dai = config.dai
    this.maxLookbackBlocks = config.maxLookbackBlocks ?? DEFAULT_MAX_LOOKBACK_BLOCKS
    this.logRangeBlocks = config.logRangeBlocks ?? DEFAULT_LOG_RANGE_BLOCKS
  }

  daiBalance(escrow: Address): Promise<bigint> {
    return this.tokenBalance(this.dai, escrow)
  }

  tokenBalance(token: Address, escrow: Address): Promise<bigint> {
    return this.client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [escrow],
    })
  }

  async isDeployed(escrow: Address): Promise<boolean> {
    const code = await this.client.getCode({ address: escrow })
    return code !== undefined && code !== "0x"
  }

  async deploySimulates(factory: Address, data: Hex, sender: Address): Promise<boolean> {
    return await callSimulates(this.client, { to: factory, data, account: sender })
  }

  // Factories and escrows deployed before oxide's `EscrowBase` emit the legacy event names, and a
  // persisted withdrawal keeps the factory it was built against, so both names are read.
  async executedLog(
    factory: Address,
    escrow: Address,
    after?: L1LogPosition,
  ): Promise<EscrowLog | undefined> {
    const hit = await this.findLog(async (fromBlock, toBlock) => {
      const range = {
        address: factory,
        args: { escrow },
        fromBlock,
        toBlock,
        strict: true,
      } as const
      const [current, legacy] = await Promise.all([
        this.client.getContractEvents({
          ...range,
          abi: SwapEscrowFactoryAbi,
          eventName: "EscrowExecuted",
        }),
        this.client.getContractEvents({
          ...range,
          abi: LegacySwapEscrowEventsAbi,
          eventName: "SwapEscrowExecuted",
        }),
      ])
      return [...current, ...legacy]
    }, after)
    return hit && escrowLog(hit)
  }

  async recoveredLog(
    escrow: Address,
    filter: { after?: L1LogPosition; token?: Address } = {},
  ): Promise<SwapEscrowRecovery | undefined> {
    const args = filter.token ? { token: filter.token } : undefined
    const hit = await this.findLog(async (fromBlock, toBlock) => {
      const range = { address: escrow, args, fromBlock, toBlock, strict: true } as const
      const [current, legacy] = await Promise.all([
        this.client.getContractEvents({
          ...range,
          abi: SwapEscrowAbi,
          eventName: "EscrowRecovered",
        }),
        this.client.getContractEvents({
          ...range,
          abi: LegacySwapEscrowEventsAbi,
          eventName: "SwapEscrowRecovered",
        }),
      ])
      return [...current, ...legacy]
    }, filter.after)
    return hit && recovery(hit)
  }

  async logsIn(
    txHash: Hex,
    factory: Address,
    escrow: Address,
  ): Promise<{ executed?: EscrowLog; recovered?: SwapEscrowRecovery }> {
    const { logs } = await this.client.getTransactionReceipt({ hash: txHash })
    const from = (address: Address) => (log: { address: Address }) =>
      isAddressEqual(log.address, address)
    const executed = [
      ...parseEventLogs({
        abi: SwapEscrowFactoryAbi,
        eventName: "EscrowExecuted",
        logs,
        args: { escrow },
      }),
      ...parseEventLogs({
        abi: LegacySwapEscrowEventsAbi,
        eventName: "SwapEscrowExecuted",
        logs,
        args: { escrow },
      }),
    ].find(from(factory))
    const recovered = [
      ...parseEventLogs({ abi: SwapEscrowAbi, eventName: "EscrowRecovered", logs }),
      ...parseEventLogs({ abi: LegacySwapEscrowEventsAbi, eventName: "SwapEscrowRecovered", logs }),
    ].find(from(escrow))
    return {
      ...(executed ? { executed: escrowLog(executed) } : {}),
      ...(recovered ? { recovered: recovery(recovered) } : {}),
    }
  }

  /**
   * The first mined log `fetch` yields after `after`, scanning the lookback window, from `after`'s
   * block when that is later, in bounded chunks.
   */
  private async findLog<T extends MinedLog>(
    fetch: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>,
    after?: L1LogPosition,
  ): Promise<T | undefined> {
    // Uncached: viem caches the head for a polling interval, and a lagging head misses the log of the
    // execution whose emptied balance the caller just read.
    const head = await this.client.getBlockNumber({ cacheTime: 0 })
    const window = head > this.maxLookbackBlocks ? head - this.maxLookbackBlocks : 0n
    // An anchor older than the window is read for a window's length after it first, since its first
    // log most likely follows it closely, then the window before the head.
    const spans: [bigint, bigint][] =
      after && after.blockNumber < window
        ? [
            [after.blockNumber, min(after.blockNumber + this.maxLookbackBlocks, window - 1n)],
            [window, head],
          ]
        : [[after && after.blockNumber > window ? after.blockNumber : window, head]]
    for (const [fromBlock, toBlock] of spans) {
      for (let start = fromBlock; start <= toBlock; start += this.logRangeBlocks) {
        const end = min(start + this.logRangeBlocks - 1n, toBlock)
        const hit = (await fetch(start, end))
          .sort((a, b) => (loggedBefore(a, b) ? -1 : loggedBefore(b, a) ? 1 : 0))
          .find((log) => !after || loggedBefore(after, log))
        if (hit) return hit
      }
    }
    return undefined
  }
}

const min = (a: bigint, b: bigint) => (a < b ? a : b)

interface MinedLog extends L1LogPosition {
  transactionHash: Hex
}

const escrowLog = ({ transactionHash, blockNumber, logIndex }: MinedLog): EscrowLog => ({
  txHash: transactionHash,
  blockNumber,
  logIndex,
})

const recovery = (
  log: MinedLog & { args: { token: Address; target: Address; amount: bigint } },
): SwapEscrowRecovery => ({
  ...escrowLog(log),
  target: log.args.target,
  token: log.args.token,
  amount: log.args.amount,
})

/** Whether `call` runs on L1 now: false when it reverts, a throw when the read itself fails. */
export async function callSimulates(
  client: Pick<PublicClient, "call">,
  call: { to: Address; data: Hex; account?: Address },
): Promise<boolean> {
  try {
    await client.call(call)
    return true
  } catch (err) {
    if (
      err instanceof BaseError &&
      err.walk(
        (e) =>
          e instanceof ContractFunctionRevertedError ||
          e instanceof ExecutionRevertedError ||
          e instanceof RawContractError,
      )
    ) {
      return false
    }
    // A revert without decodable data still surfaces as an execution error carrying "reverted".
    if (err instanceof BaseError && /revert/i.test(err.shortMessage)) return false
    throw err
  }
}
