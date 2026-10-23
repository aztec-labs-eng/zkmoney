import { describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/sdk", () => ({ FrozenMetadataMigrationSource: class {} }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "symbol" ? "DAI" : 18,
  }),
}))

const { FrozenMetadataMigrationSource } = await import("@obsidion/sdk")
const { openOldVersionWithdrawals } = await import("../src/features/migration/oldVersionWithdraw")

const PORTAL = "0x00000000000000000000000000000000000000f0" as const
const OWNER = "0x00000000000000000000000000000000000000aa" as const

function source(reverted = false) {
  const events: string[] = []
  const refunds = Object.assign(Object.create(FrozenMetadataMigrationSource.prototype), {
    withdrawalQuote: async () => ({ amount: 5n, transactions: 2, approvals: 1 }),
    withdraw: async (
      recipient: string,
      send: (operation: { target: string; calldata: Buffer }) => Promise<void>,
    ) => {
      events.push(`withdraw to ${recipient}`)
      for (const calldata of ["aa", "bb"])
        await send({ target: PORTAL, calldata: Buffer.from(calldata, "hex") })
    },
  })
  const channel = {
    target: OWNER,
    sendTransaction: vi.fn(async (to: string, data: string) => {
      events.push(`send ${to} ${data}`)
      return `0x${data.slice(2)}` as `0x${string}`
    }),
    waitForReceipt: vi.fn(async () => !reverted),
  }
  const session = {
    source: refunds,
    lock: async <T>(fn: () => Promise<T>) => {
      events.push("lock")
      return fn()
    },
  }
  const sources = [{ source: { portal: PORTAL, token: OWNER }, open: async () => session }]
  return { events, channel, sources: sources as never }
}

describe("withdrawing an old version to L1", () => {
  it("sends each refund to the source portal from the connected wallet, under the run lock", async () => {
    const s = source()
    const [withdrawal] = await openOldVersionWithdrawals(s.sources)
    expect(withdrawal).toMatchObject({ amount: 5n, transactions: 2, symbol: "DAI", decimals: 18 })
    await withdrawal!.withdraw(s.channel, {})
    expect(s.events).toEqual([
      "lock",
      `withdraw to ${OWNER}`,
      `send ${PORTAL} 0xaa`,
      `send ${PORTAL} 0xbb`,
    ])
  })

  it("stops at a reverted refund", async () => {
    const s = source(true)
    const [withdrawal] = await openOldVersionWithdrawals(s.sources)
    await expect(withdrawal!.withdraw(s.channel, {})).rejects.toThrow("reverted")
    expect(s.channel.sendTransaction).toHaveBeenCalledTimes(1)
  })
})
