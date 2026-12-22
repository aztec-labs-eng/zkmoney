import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress, isAddress, parseAbiItem, type Address, type PublicClient } from "viem"

const TRANSFER = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
)

const PORTAL_RELEASE = parseAbiItem(
  "event WithdrawalOrRefund(uint8 indexed flow, bytes32 indexed nullifier, address indexed executor, uint256 executionAmount)",
)

/** `IExecutor.Flow.Withdrawal`: a release a user's burn asked for, never a refund. */
const WITHDRAWAL_FLOW = 0

/** Public RPCs cap the blocks one `eth_getLogs` may span; 10,000 is the common cap. */
const DONATION_LOG_WINDOW = 10_000n

/** What a donation link has raised, in the token's base units, and how many donations. */
export interface DonationTotal {
  total: bigint
  count: number
}

/** Windows read at once. */
const PARALLEL_WINDOWS = 4

/**
 * What a donation link has raised: the sum and count of `token` transfers on Ethereum to `recipient`
 * from the withdrawal executors (`payers`) that the zk.money `portal` ran as a withdrawal. It names
 * no sender.
 *
 * The portal's `withdraw` pays its executor, runs it (the executor's transfer out) and then emits
 * `WithdrawalOrRefund`, and every refund path does the same. `withdraw` is nonReentrant but not
 * one per tx, so one tx can carry several releases. Each release therefore claims the transfers its
 * executor made to the recipient after that executor's previous release in the same tx, and counts
 * once when its flow is a withdrawal: refunds, and anything an executor pays outside a release, are
 * left out.
 *
 * It reads `fromBlock` to `toBlock` (the head by default) in windows of `window` blocks. A release
 * and its transfer share a tx, so they share a block and a window, and each window joins its own.
 */
export async function donationTotal(
  client: Pick<PublicClient, "getLogs" | "getBlockNumber">,
  args: {
    token: Address
    recipient: Address
    payers: readonly Address[]
    /** The zk.money portal whose withdrawals count. */
    portal: Address
    /** The first block that can hold a release, such as the deployment's. */
    fromBlock?: bigint
    /** The last block read; the head when absent. */
    toBlock?: bigint
    /** The most blocks one log read spans. */
    window?: bigint
  },
): Promise<DonationTotal> {
  if (args.payers.length === 0) return { total: 0n, count: 0 }
  const window = args.window ?? DONATION_LOG_WINDOW
  if (window < 1n) throw new Error("a donation log window spans at least one block")
  const fromBlock = args.fromBlock ?? 0n
  const toBlock = args.toBlock ?? (await client.getBlockNumber({ cacheTime: 0 }))
  const windows: [bigint, bigint][] = []
  for (let start = fromBlock; start <= toBlock; start += window) {
    const end = start + window - 1n
    windows.push([start, end < toBlock ? end : toBlock])
  }
  const read = async ([from, to]: [bigint, bigint]) => {
    const [transfers, releases] = await Promise.all([
      client.getLogs({
        address: args.token,
        event: TRANSFER,
        args: { from: [...args.payers], to: args.recipient },
        fromBlock: from,
        toBlock: to,
        strict: true,
      }),
      client.getLogs({
        address: args.portal,
        event: PORTAL_RELEASE,
        args: { executor: [...args.payers] },
        fromBlock: from,
        toBlock: to,
        strict: true,
      }),
    ])
    const logs = [
      ...transfers.map((log) => ({ log, executor: log.args.from, value: log.args.value })),
      ...releases.map((log) => ({ log, executor: log.args.executor, flow: log.args.flow })),
    ].sort(
      (a, b) => Number(a.log.blockNumber - b.log.blockNumber) || a.log.logIndex - b.log.logIndex,
    )
    const pending = new Map<string, bigint>()
    const donations: bigint[] = []
    for (const entry of logs) {
      const key = `${entry.log.transactionHash}:${entry.executor.toLowerCase()}`
      if ("value" in entry) {
        pending.set(key, (pending.get(key) ?? 0n) + entry.value)
        continue
      }
      const claimed = pending.get(key)
      pending.delete(key)
      if (claimed !== undefined && entry.flow === WITHDRAWAL_FLOW) donations.push(claimed)
    }
    return donations
  }
  let total = 0n
  let count = 0
  for (let i = 0; i < windows.length; i += PARALLEL_WINDOWS) {
    for (const donations of await Promise.all(windows.slice(i, i + PARALLEL_WINDOWS).map(read))) {
      total += donations.reduce((sum, value) => sum + value, 0n)
      count += donations.length
    }
  }
  return { total, count }
}

/** Blocks behind the head a tally waits for, so a reorg cannot move a block it has counted. */
export const SETTLED_BLOCKS = 12n

/** What a donation total reads on a deployment. */
export interface DonationSource {
  token: Address
  /** The withdrawal executors that pay donations out. */
  payers: readonly Address[]
  /** The zk.money portal whose withdrawals count. */
  portal: Address
  /** The first block that can hold a release. */
  fromBlock: bigint
}

/**
 * What a donation total on `tuple` reads, retired executors included: they paid the donations of their time.
 * `multiStepExecutor` is the deployment's, which its tuple does not name.
 */
export function donationSource(
  tuple: Pick<
    OxideEnvTuple,
    | "token"
    | "portal"
    | "deployedAtBlock"
    | "plainWithdrawalExecutor"
    | "stablecoinWithdrawalExecutor"
    | "priorWithdrawalExecutors"
  >,
  multiStepExecutor?: string,
): DonationSource {
  // Without its first block a tally would read from genesis.
  if (!tuple.deployedAtBlock) throw new Error("the deployment names no first block")
  const payers = [
    tuple.plainWithdrawalExecutor,
    tuple.stablecoinWithdrawalExecutor,
    multiStepExecutor,
    ...(tuple.priorWithdrawalExecutors ?? []),
  ].filter((payer): payer is Address => payer !== undefined && isAddress(payer))
  return {
    token: getAddress(tuple.token),
    payers,
    portal: getAddress(tuple.portal),
    fromBlock: BigInt(tuple.deployedAtBlock),
  }
}

export interface DonationTally {
  /** The total so far, after adding the blocks settled since the last read. */
  read(): Promise<DonationTotal>
}

/**
 * A recipient's running {@link donationTotal}: each read covers only the blocks settled since the
 * last, up to the head less {@link SETTLED_BLOCKS}. A failed read keeps its place, and a read that
 * another overtook adds nothing.
 */
export function donationTally(
  client: Pick<PublicClient, "getLogs" | "getBlockNumber">,
  source: DonationSource,
  recipient: Address,
  { window }: { window?: bigint } = {},
): DonationTally {
  let held = { from: source.fromBlock, total: 0n, count: 0 }
  return {
    async read() {
      const start = held
      const settled = (await client.getBlockNumber({ cacheTime: 0 })) - SETTLED_BLOCKS
      if (settled >= start.from) {
        const added = await donationTotal(client, {
          ...source,
          recipient,
          fromBlock: start.from,
          toBlock: settled,
          window,
        })
        if (held === start) {
          held = {
            from: settled + 1n,
            total: start.total + added.total,
            count: start.count + added.count,
          }
        }
      }
      return { total: held.total, count: held.count }
    },
  }
}
