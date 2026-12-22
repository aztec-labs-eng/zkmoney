import { createPublicClient, custom, numberToHex, type Address, type Hex } from "viem"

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

export function getLogs(logs: readonly HeldLog[], filter: LogFilter) {
  const from = BigInt(filter.fromBlock)
  const to = BigInt(filter.toBlock)
  const placed = logs.map((log, i) => ({
    log,
    logIndex: logs.slice(0, i).filter((held) => held.blockNumber === log.blockNumber).length,
  }))
  return placed
    .filter(
      ({ log }) =>
        log.address.toLowerCase() === filter.address.toLowerCase() &&
        log.blockNumber >= from &&
        log.blockNumber <= to &&
        (filter.topics ?? []).every((topic, i) => topicMatches(topic, log.topics[i])),
    )
    .map(({ log, logIndex }) => ({
      ...log,
      blockNumber: numberToHex(log.blockNumber),
      logIndex: numberToHex(logIndex),
      blockHash: `0x${"bb".repeat(32)}` as Hex,
      transactionIndex: "0x0",
      removed: false,
    }))
}

export function memoryLogsClient(
  logs: readonly HeldLog[],
  other: (method: string, params: unknown) => unknown = (method) => {
    throw new Error(`unexpected ${method}`)
  },
) {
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
