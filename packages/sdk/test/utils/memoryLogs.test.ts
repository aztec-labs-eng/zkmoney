import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { memoryLogsClient, type HeldLog, type LogFilter } from "./memoryLogs.js"
import { logCases } from "./memoryLogsCases.js"

const { logs, txs, cases } = logCases(
  "0x00000000000000000000000000000000000000a1",
  "0x00000000000000000000000000000000000000b2",
)
const txBlocks = [10n, 11n, 13n, 14n]
const held: HeldLog[] = txs.flatMap((tx, t) =>
  tx.map((i) => ({
    ...logs[i]!,
    blockNumber: txBlocks[t]!,
    transactionHash: `0x${String(t).padStart(64, "0")}` as Hex,
  })),
)
const blocks = held.map((log) => log.blockNumber)

describe("memoryLogs", () => {
  const client = memoryLogsClient(held)
  it.each(cases)("answers $name as a node does", async ({ filter, expected, logIndex }) => {
    const found = (await client.request({
      method: "eth_getLogs",
      params: [filter(blocks) as LogFilter & { address: Address }],
    })) as { data: Hex; logIndex: Hex }[]
    expect(found.map((log) => held.findIndex((h) => h.data === log.data))).toEqual(expected)
    if (logIndex) expect(found.map((log) => Number(log.logIndex))).toEqual(logIndex)
  })
})
