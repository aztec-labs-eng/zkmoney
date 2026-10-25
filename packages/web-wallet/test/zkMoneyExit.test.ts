import { beforeEach, describe, expect, it, vi } from "vitest"
import { WITHDRAW_RELAYER_TIP as TIP } from "@obsidion/core/constants"

const m = vi.hoisted(() => ({
  order: [] as string[],
  register: vi.fn(),
  logs: vi.fn(),
}))
vi.mock("@oxide/l1-contracts", () => ({ OxidePortalAbi: [] }))
vi.mock("@obsidion/front-core", () => ({ runMetadataMigration: m.register }))
vi.mock("@obsidion/sdk", () => ({
  FrozenMetadataMigrationSource: class {},
  // One batch per candidate that moves at least the minimum.
  planFrozenSelfRefunds: (o: { candidates: { amount: string }[]; minimumAmount: bigint }) =>
    o.candidates.filter((c) => BigInt(c.amount) >= o.minimumAmount),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({ getBlockNumber: async () => 20_000n, getContractEvents: m.logs }),
}))
vi.mock("../src/features/migration/freezeWatch", () => ({ pause: async () => {} }))

const { FrozenMetadataMigrationSource } = await import("@obsidion/sdk")
const { zkMoneyExit } = await import("../src/features/withdraw/zkMoneyExit")

const TO = `0x${"12".repeat(20)}` as const

function source(name: string, savings: boolean, amounts: bigint[]) {
  const candidates = amounts.map((amount, i) => ({ id: `${name}${i}`, amount: String(amount) }))
  const refunded = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  const frozen = Object.assign(Object.create(FrozenMetadataMigrationSource.prototype), {
    runtime: { candidates: async () => ({ candidates }), refunded },
    refundTo: vi.fn(async (_to, _tip, opts: { onSent(refund: { ids: string[] }): void }) => {
      m.order.push(`refund ${name}`)
      const refund = { ids: [`${name}0`], amount: amounts[0]!, txHash: "0xl2" }
      opts.onSent(refund)
      return { sent: [refund], stranded: 1n, waiting: 2n }
    }),
  })
  return {
    ws: {
      source: { portal: `0x${name}` },
      savings,
      open: async () => ({ source: frozen }),
      registration: async () => ({ controller: { load: async () => {} } }),
    } as never,
    frozen,
    refunded,
  }
}

// Savings shares are worth twice their units here.
const usd = (ws: { savings: boolean }, amount: bigint) => (ws.savings ? 2n * amount : amount)

beforeEach(() => {
  m.order = []
  m.register.mockReset().mockImplementation(async () => {
    m.order.push("register")
    return { phase: "done" }
  })
  m.logs.mockReset().mockResolvedValue([{ transactionHash: "0xl1" }])
})

describe("withdrawing old versions' funds to Ethereum from zk.money", () => {
  it("claims the name, then refunds Main before Savings and waits for Ethereum", async () => {
    const savings = source("s", true, [5n * TIP])
    const main = source("m", false, [3n * TIP])
    const stages: string[] = []

    const result = await zkMoneyExit().run(
      [savings.ws, main.ws],
      TO,
      (stage) => stages.push(stage),
      usd,
    )

    expect(m.order).toEqual(["register", "refund m", "refund s"])
    expect(main.frozen.refundTo).toHaveBeenCalledWith(TO, TIP, expect.anything())
    expect(stages).toEqual(["preparing", "sending", "sending"])
    expect(main.refunded).toHaveBeenCalledTimes(2)
    expect(savings.refunded).toHaveBeenCalledTimes(2)
    expect(result).toEqual({
      sent: 2n * TIP + 2n * (4n * TIP),
      left: 3n + 2n * 3n,
      hash: "0xl1",
    })
    expect(m.logs).toHaveBeenCalledWith(
      expect.objectContaining({ address: "0xs", args: { nullifier: ["s0"] } }),
    )
  })

  it("sends nothing when the name claim stops", async () => {
    m.register.mockResolvedValue({ phase: "needsAttention", error: "The record update failed" })
    const main = source("m", false, [3n * TIP])

    await expect(zkMoneyExit().run([main.ws], TO, () => {}, usd)).rejects.toThrow(
      "The record update failed",
    )
    expect(main.frozen.refundTo).not.toHaveBeenCalled()
  })

  it("quotes one tip for each refund that covers it, per account", async () => {
    const main = source("m", false, [3n * TIP, TIP, 2n * TIP])
    const savings = source("s", true, [5n * TIP])

    expect(await zkMoneyExit().fee([main.ws, savings.ws])).toEqual({
      main: 2n * TIP,
      savings: TIP,
    })
  })
})
