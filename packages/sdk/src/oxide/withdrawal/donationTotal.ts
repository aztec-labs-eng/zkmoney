import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress, isAddress, parseAbiItem, type Address, type PublicClient } from "viem"

const TRANSFER = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
)

const PORTAL_RELEASE = parseAbiItem(
  "event WithdrawalOrRefund(uint8 indexed flow, bytes32 indexed nullifier, address indexed executor, uint256 executionAmount)",
)

const WITHDRAWAL_FLOW = 0

const DONATION_LOG_WINDOW = 10_000n

export interface DonationTotal {
  total: bigint
  count: number
}

const PARALLEL_WINDOWS = 4

export async function donationTotal(
  client: Pick<PublicClient, "getLogs" | "getBlockNumber">,
  args: {
    token: Address
    recipient: Address
    payers: readonly Address[]
    portal: Address
    fromBlock?: bigint
    toBlock?: bigint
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

export const SETTLED_BLOCKS = 12n

export interface DonationSource {
  token: Address
  payers: readonly Address[]
  portal: Address
  fromBlock: bigint
}

export function donationSource(
  tuple: Pick<
    OxideEnvTuple,
    | "token"
    | "portal"
    | "deployedAtBlock"
    | "plainWithdrawalExecutor"
    | "stablecoinWithdrawalExecutor"
  >,
): DonationSource {
  if (!tuple.deployedAtBlock) throw new Error("the deployment names no first block")
  const payers = [tuple.plainWithdrawalExecutor, tuple.stablecoinWithdrawalExecutor].filter(
    (payer): payer is Address => payer !== undefined && isAddress(payer),
  )
  return {
    token: getAddress(tuple.token),
    payers,
    portal: getAddress(tuple.portal),
    fromBlock: BigInt(tuple.deployedAtBlock),
  }
}

export interface DonationTally {
  read(): Promise<DonationTotal>
}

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
