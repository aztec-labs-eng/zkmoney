import { parseAbiItem, type Address, type Hash, type PublicClient } from "viem"

const TRANSFER = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
)

const PORTAL_RELEASE = parseAbiItem(
  "event WithdrawalOrRefund(uint8 indexed flow, bytes32 indexed nullifier, address indexed executor, uint256 executionAmount)",
)

/** `IExecutor.Flow.Withdrawal`: a release a user's burn asked for, never a refund. */
const WITHDRAWAL_FLOW = 0

/** Public RPCs cap the blocks one `eth_getLogs` may span; 10,000 is the common cap. */
export const DONATION_LOG_WINDOW = 10_000n

/** Windows read at once. */
const PARALLEL_WINDOWS = 4

/**
 * What a donation link has raised: the sum and count of `token` transfers on Ethereum to `recipient`
 * from the withdrawal executors (`payers`) that the zk.money `portal` ran as a withdrawal. A
 * withdrawal's release is its executor's transfer inside the portal's release tx, so a transfer
 * counts only when that same tx carries the portal's withdrawal event: refunds, and anything the
 * executors pay outside a zk.money withdrawal, are left out. It names no sender.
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
): Promise<{ total: bigint; count: number }> {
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
        args: { flow: WITHDRAWAL_FLOW, executor: [...args.payers] },
        fromBlock: from,
        toBlock: to,
        strict: true,
      }),
    ])
    const released = new Set<Hash>(releases.map((log) => log.transactionHash))
    return transfers.filter((log) => released.has(log.transactionHash))
  }
  let total = 0n
  let count = 0
  for (let i = 0; i < windows.length; i += PARALLEL_WINDOWS) {
    for (const donations of await Promise.all(windows.slice(i, i + PARALLEL_WINDOWS).map(read))) {
      total += donations.reduce((sum, log) => sum + log.args.value, 0n)
      count += donations.length
    }
  }
  return { total, count }
}
