/**
 * An in-memory `eth_getLogs`: what a node answers for a filter over the logs it holds, so a test
 * runs a real viem client and its filters are encoded and decoded as on L1.
 * `memoryLogs.sandbox.test.ts` runs the cases in `memoryLogsCases.ts` against it and a real node.
 */
import {
  createPublicClient,
  custom,
  numberToHex,
  type Address,
  type CustomTransport,
  type Hex,
  type PublicClient,
} from "viem"

export interface HeldLog {
  address: Address
  topics: Hex[]
  data: Hex
  blockNumber: bigint
  transactionHash: Hex
}

export type TopicFilter = Hex | Hex[] | null

export interface LogFilter {
  address: Hex
  topics?: TopicFilter[]
  fromBlock: Hex
  toBlock: Hex
}

const topicMatches = (filter: TopicFilter, topic: Hex | undefined) =>
  filter === null ||
  (topic !== undefined && [filter].flat().some((t) => t.toLowerCase() === topic.toLowerCase()))

/** `logs`, which are in chain order, as a node gives them: a log's index is its place in its block. */
const placed = (logs: readonly HeldLog[]) =>
  logs.map((log, i) => ({
    ...log,
    blockNumber: numberToHex(log.blockNumber),
    logIndex: numberToHex(
      logs.slice(0, i).filter((held) => held.blockNumber === log.blockNumber).length,
    ),
    blockHash: `0x${"bb".repeat(32)}` as Hex,
    transactionIndex: "0x0",
    removed: false,
  }))

/** The RPC answer to `eth_getLogs(filter)` over `logs`, which are in chain order. */
export function getLogs(logs: readonly HeldLog[], filter: LogFilter) {
  const from = BigInt(filter.fromBlock)
  const to = BigInt(filter.toBlock)
  return placed(logs).filter(
    (_, i) =>
      logs[i]!.address.toLowerCase() === filter.address.toLowerCase() &&
      logs[i]!.blockNumber >= from &&
      logs[i]!.blockNumber <= to &&
      (filter.topics ?? []).every((topic, at) => topicMatches(topic, logs[i]!.topics[at])),
  )
}

/** The RPC answer to `eth_getTransactionReceipt(hash)`, for a tx that logged anything. */
export function getReceipt(logs: readonly HeldLog[], hash: Hex) {
  const own = placed(logs).filter((log) => log.transactionHash === hash)
  return own.length ? { transactionHash: hash, blockNumber: own[0]!.blockNumber, logs: own } : null
}

/** A viem client whose node holds `logs`; `other` answers every other method. */
export function memoryLogsClient(
  logs: readonly HeldLog[],
  other: (method: string, params: unknown) => unknown = (method) => {
    throw new Error(`unexpected ${method}`)
  },
): PublicClient<CustomTransport> {
  return createPublicClient({
    transport: custom(
      {
        request: async ({ method, params }: { method: string; params?: unknown }) =>
          method === "eth_getLogs"
            ? getLogs(logs, (params as [LogFilter])[0])
            : other(method, params),
      },
      { retryCount: 0 },
    ),
  })
}
