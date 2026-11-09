import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { memoryLogsClient, type HeldLog, type LogFilter } from "./memoryLogs.js"
import { logCases } from "./memoryLogsCases.js"

const { logs, cases } = logCases(
  "0x00000000000000000000000000000000000000a1",
  "0x00000000000000000000000000000000000000b2",
)
const blocks = [10n, 11n, 13n, 14n]
const held: HeldLog[] = logs.map((log, i) => ({
  ...log,
  blockNumber: blocks[i]!,
  transactionHash: `0x${String(i).padStart(64, "0")}`,
}))

describe("memoryLogs", () => {
  const client = memoryLogsClient(held)
  it.each(cases)("answers $name as a node does", async ({ filter, expected }) => {
    const found = (await client.request({
      method: "eth_getLogs",
      params: [filter(blocks) as LogFilter & { address: Address }],
    })) as { blockNumber: Hex }[]
    expect(found.map((log) => blocks.indexOf(BigInt(log.blockNumber)))).toEqual(expected)
  })
})
