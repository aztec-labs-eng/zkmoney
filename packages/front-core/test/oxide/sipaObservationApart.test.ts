import { describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"

const sdk = vi.hoisted(() => ({
  readPortalDeposits: vi.fn(async () => []),
  readTokenTransfers: vi.fn(async () => []),
  readSipaHoldingsAtHead: vi.fn(async (_client: unknown, reads: { sipa: string }[]) => ({
    timestamp: 7n,
    balances: new Map(reads.map(({ sipa }) => [sipa.toLowerCase(), new Map()])),
  })),
  readSweepEmitters: vi.fn(),
}))
vi.mock("@obsidion/sdk", () => sdk)

import { observeSipasApart } from "../../src/oxide/sipaObservation"
import type { Spread } from "../../src/engine/spread"

const addr = (n: string) => `0x${n.repeat(40)}` as Address
const [A, B, C, H] = [addr("a"), addr("b"), addr("c"), addr("d")]
const subject = (address: Address, commitment: string) => ({
  address,
  commitment: `0x${commitment.repeat(64)}` as Hex,
  fromBlock: 1n,
  inflows: true,
})

describe("observeSipasApart", () => {
  it("reads each commitment's SIPAs and each holding in its own client, through the spread", async () => {
    const started: unknown[][] = []
    const spread: Spread = async (items, run) => {
      started.push([...items])
      for (const item of items) await run(item)
    }
    const out = await observeSipasApart((address) => ({ address } as never), spread, {
      portals: [addr("e")],
      tokens: [addr("f")],
      head: 9n,
      subjects: [subject(A, "1"), subject(B, "1"), subject(C, "2")],
      holdings: [H],
    })

    expect(started[0]).toHaveLength(3)
    const named = (mock: { mock: { calls: unknown[][] } }, pick: (call: unknown[]) => unknown) =>
      mock.mock.calls.map((call) => [(call[0] as { address: Address }).address, pick(call)])
    expect(named(sdk.readTokenTransfers, (call) => call[3])).toEqual([
      [A, [A, B]],
      [A, [A, B]],
      [C, [C]],
      [C, [C]],
    ])
    expect(
      named(sdk.readSipaHoldingsAtHead, (call) =>
        (call[1] as { sipa: Address }[]).map((r) => r.sipa),
      ),
    ).toEqual([
      [A, [A, B]],
      [C, [C]],
      [H, [H]],
    ])
    expect([...out.observed.keys()]).toEqual([A, B, C])
    expect([...out.held.keys()]).toEqual([H])
    expect(out.chainTime).toBe(7n)
  })
})
