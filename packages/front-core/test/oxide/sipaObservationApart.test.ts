import { describe, expect, it } from "vitest"
import { createPublicClient, custom } from "viem"
import type { Address, Hex, PublicClient } from "viem"

import { observeSipasApart } from "../../src/oxide/sipaObservation"
import type { Spread } from "../../src/engine/spread"
import { FakeL1 } from "./pipeline/fakeL1"

const addr = (n: string) => `0x${n.repeat(40)}` as Address
const [A, B, C, H, PORTAL, TOKEN] = ["a", "b", "c", "d", "e", "f"].map(addr) as Address[]
const subject = (address: Address, commitment: string) => ({
  address,
  commitment: `0x${commitment.repeat(64)}` as Hex,
  fromBlock: 1n,
  inflows: true,
})

describe("observeSipasApart", () => {
  it("reads each commitment's SIPAs and each holding in its own client, through the spread", async () => {
    const l1 = new FakeL1({ factory: addr("1"), table: addr("2"), portals: [PORTAL] })
    l1.token(TOKEN, "T", 18)
    l1.head = 9n
    // The addresses each client's requests name.
    const named = new Map<Address, Set<Address>>()
    const clientFor = (anchor: Address) =>
      createPublicClient({
        transport: custom({
          request: (r) => {
            const sent = JSON.stringify(r.params).toLowerCase()
            const seen = named.get(anchor) ?? new Set()
            for (const a of [A, B, C, H]) if (sent.includes(a.slice(2))) seen.add(a)
            named.set(anchor, seen)
            return l1.client.request(r as never)
          },
        }),
      }) as PublicClient
    const started: unknown[][] = []
    const signal = new AbortController().signal
    let spreadSignal: AbortSignal | undefined
    const spread: Spread = async (items, run, s) => {
      started.push([...items])
      spreadSignal = s
      for (const item of items) await run(item)
    }

    const out = await observeSipasApart(
      clientFor,
      spread,
      {
        portals: [PORTAL],
        tokens: [TOKEN],
        head: 9n,
        subjects: [subject(A, "1"), subject(B, "1"), subject(C, "2")],
        holdings: [H],
      },
      signal,
    )

    expect(spreadSignal).toBe(signal)
    expect(started).toEqual([[expect.anything(), expect.anything(), expect.anything()]])
    expect(named).toEqual(
      new Map([
        [A, new Set([A, B])],
        [C, new Set([C])],
        [H, new Set([H])],
      ]),
    )
    expect([...out.observed.keys()]).toEqual([A, B, C])
    expect([...out.held.keys()]).toEqual([H])
    expect(out.chainTime).toBe(l1.timeOf(9n))
  })
})
