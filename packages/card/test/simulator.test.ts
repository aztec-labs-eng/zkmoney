import { describe, expect, it } from "vitest"
import { SimulatorClient } from "../src/simulator"

describe("SimulatorClient", () => {
  it("posts each event to its simulator route and nothing else", async () => {
    const seen: { url: string; body: unknown }[] = []
    const fake = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init.body)) })
      return new Response("{}", { status: 200 })
    }) as unknown as typeof fetch
    const sim = new SimulatorClient({ baseUrl: "http://sim.test/", fetch: fake })
    await sim.authorize({ cardId: "c1", cents: 500 })
    await sim.settle({ txnId: "t1" })
    await sim.refund({ cardId: "c1", cents: 100 })
    await sim.reverse({ txnId: "t1" })
    await sim.attach({})
    expect(seen.map((s) => s.url)).toEqual([
      "http://sim.test/sim/authorize",
      "http://sim.test/sim/settle",
      "http://sim.test/sim/refund",
      "http://sim.test/sim/reverse",
      "http://sim.test/sim/attach",
    ])
    expect(seen[0]?.body).toEqual({ cardId: "c1", cents: 500 })
  })

  it("throws a coded error when the simulator refuses", async () => {
    const fake = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch
    await expect(new SimulatorClient({ fetch: fake }).settle({ txnId: "x" })).rejects.toMatchObject(
      {
        code: "card.refused",
      },
    )
  })
})
