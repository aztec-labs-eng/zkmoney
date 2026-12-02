/** The split form's screen flow: from the bill to the split it creates and the page it opens. */
import { expect, it } from "vitest"
import { WalletError } from "@obsidion/front-core/headless"
import type { CreatedSplit, NewSplit } from "../../../src/flows/splits/splits"
import { openSplitFlow, type SplitInputs } from "../../../src/flows/splits/splitFlow"

const USD = 10n ** 6n

function flowWith(create: (split: NewSplit) => Promise<CreatedSplit>, saved = [1, 2]) {
  const opened: CreatedSplit[] = []
  const inputs: SplitInputs = { ownTag: "joe", saved, opened: (c) => opened.push(c) }
  const flow = openSplitFlow(
    { create, decimals: async () => 6, from: { total: "186", note: "Dinner" } },
    () => inputs,
  )
  flow.start(new AbortController().signal)
  return { flow, opened }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

it("creates the split in base units with the ways left on, then opens it", async () => {
  const asked: NewSplit[] = []
  const created = { index: 3, url: "https://zk.money/s#x", unsent: [] }
  const { flow, opened } = flowWith(async (split) => {
    asked.push(split)
    return created
  })
  await settled()
  for (let i = 0; i < 4; i++) flow.more()
  expect(flow.add("@ada")).toBe(true)
  expect(flow.add("Sam")).toBe(true)
  flow.next()
  expect(flow.state.get().step).toBe("ways")
  flow.setWay(2, false)
  await flow.create()
  expect(asked).toEqual([
    {
      note: "Dinner",
      mineAtomic: 31n * USD,
      shares: [
        { payer: { tag: "ada" }, amountAtomic: 31n * USD },
        { payer: { name: "Sam" }, amountAtomic: 31n * USD },
        ...Array(3).fill({ payer: { open: true }, amountAtomic: 31n * USD }),
      ],
      ways: [1],
    },
  ])
  expect(opened).toEqual([created])
})

it("stays on the form until the amounts add up", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  flow.custom()
  flow.setAmount(0, "100")
  flow.next()
  expect(flow.state.get().step).toBe("form")
  flow.fill(0)
  expect(flow.state.get().places[0]!.amount).toBe("100")
  flow.setMine("")
  flow.setAmount(0, "")
  flow.fill(0)
  expect(flow.state.get().places[0]!.amount).toBe("186.00")
  flow.next()
  expect(flow.state.get().step).toBe("ways")
})

it("starts custom amounts at each one's even share", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  flow.more()
  flow.custom()
  const s = flow.state.get()
  expect([s.mine, ...s.places.map((p) => p.amount)]).toEqual(["62.00", "62.00", "62.00"])
})

it("keeps a refused entry off the list with the reason", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  expect(flow.add("@joe")).toBe(false)
  expect(flow.state.get()).toMatchObject({ refusal: "self", places: [{ payer: { open: true } }] })
})

it("holds the failure's code when the split isn't created, and opens nothing", async () => {
  const { flow, opened } = flowWith(async () => {
    throw new WalletError("contact.unregistered", "noor", { data: { tag: "noor" } })
  })
  await settled()
  flow.next()
  await flow.create()
  expect(flow.state.get()).toMatchObject({
    creating: false,
    failure: { code: "contact.unregistered", data: { tag: "noor" } },
  })
  expect(opened).toEqual([])
})
