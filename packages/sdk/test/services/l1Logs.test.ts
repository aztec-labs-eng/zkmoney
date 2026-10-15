import { describe, expect, it } from "vitest"
import type { PublicClient } from "viem"
import {
  chunkedContractEvents,
  L1_LOG_CHUNK_CONCURRENCY,
  L1_LOG_RANGE_BLOCKS,
} from "../../src/services/l1Logs"

const REQUEST = { address: `0x${"11".repeat(20)}` as const, abi: [], eventName: "Ping" }

/** A client whose chunks answer in reverse order of asking, recording each window and the peak in flight. */
function slowClient() {
  const windows: [bigint, bigint][] = []
  let inFlight = 0
  let peak = 0
  const client = {
    getContractEvents: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      windows.push([fromBlock, toBlock])
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) =>
        setTimeout(resolve, 30 - Number(fromBlock / L1_LOG_RANGE_BLOCKS)),
      )
      inFlight--
      return [{ fromBlock }]
    },
  }
  return { client: client as unknown as PublicClient, windows, peak: () => peak }
}

describe("chunkedContractEvents", () => {
  it("covers the window in range-sized chunks, at most the bounded number at once, in block order", async () => {
    const { client, windows, peak } = slowClient()
    const to = 20n * L1_LOG_RANGE_BLOCKS + 5n
    const logs = (await chunkedContractEvents(client, REQUEST, 0n, to)) as { fromBlock: bigint }[]
    expect(windows).toHaveLength(21)
    expect([...windows].sort((a, b) => Number(a[0] - b[0])).at(-1)).toEqual([
      20n * L1_LOG_RANGE_BLOCKS,
      to,
    ])
    expect(peak()).toBe(L1_LOG_CHUNK_CONCURRENCY)
    expect(logs.map((l) => l.fromBlock)).toEqual(
      Array.from({ length: 21 }, (_, i) => BigInt(i) * L1_LOG_RANGE_BLOCKS),
    )
  })

  it("reads a window inside one chunk once", async () => {
    const { client, windows } = slowClient()
    await chunkedContractEvents(client, REQUEST, 7n, 9n)
    expect(windows).toEqual([[7n, 9n]])
  })

  it("fails the scan on a failed chunk and takes no further chunks", async () => {
    let calls = 0
    const client = {
      getContractEvents: async () => {
        calls++
        if (calls === 2) throw new Error("rpc down")
        await new Promise((resolve) => setTimeout(resolve, 5))
        return []
      },
    } as unknown as PublicClient
    await expect(
      chunkedContractEvents(client, REQUEST, 0n, 100n * L1_LOG_RANGE_BLOCKS),
    ).rejects.toThrow("rpc down")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toBe(L1_LOG_CHUNK_CONCURRENCY)
  })
})
