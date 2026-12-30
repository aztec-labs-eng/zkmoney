/** The split form's screen flow: from the bill to the split it creates and the page it opens. */
import { expect, it } from "vitest"
import { WalletError } from "@obsidion/front-core/headless"
import type { CreatedSplit, NewSplit } from "../../../src/flows/splits/splits"
import { splitFormView } from "../../../src/flows/splits/splitForm"
import { openSplitFlow, type SplitInputs } from "../../../src/flows/splits/splitFlow"

const USD = 10n ** 6n

function flowWith(
  create: (split: NewSplit) => Promise<CreatedSplit>,
  saved = [1, 2],
  registered: (tag: string) => Promise<boolean> = async (tag) => tag !== "noor",
) {
  const opened: CreatedSplit[] = []
  const events: [string, Record<string, unknown>?][] = []
  const inputs: SplitInputs = { ownTag: "joe", saved, opened: (c) => opened.push(c) }
  const flow = openSplitFlow(
    {
      create,
      decimals: async () => 6,
      registered,
      from: { total: "186", note: "Dinner" },
      telemetry: { event: (name, props) => void events.push([name, props]) },
    },
    () => inputs,
  )
  flow.start(new AbortController().signal)
  return { flow, opened, events }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

it("creates the split in base units with the ways left on, reports it, then opens it", async () => {
  const asked: NewSplit[] = []
  const created = { index: 3, url: "https://zk.money/s#x", unsent: [] }
  const { flow, opened, events } = flowWith(async (split) => {
    asked.push(split)
    return created
  })
  await settled()
  for (let i = 0; i < 4; i++) flow.more()
  expect(await flow.add("@ada")).toBe(true)
  expect(await flow.add("Sam")).toBe(true)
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
  expect(events).toEqual([["split_created", { shares: "5+", amount_bucket: "<500" }]])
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

it("fills the requester's own part with what is left", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  flow.custom()
  flow.setMine("")
  flow.setAmount(0, "150")
  flow.fill("mine")
  expect(flow.state.get().mine).toBe("36.00")
})

it("starts custom amounts at each one's even share", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  flow.more()
  flow.custom()
  const s = flow.state.get()
  expect([s.mine, ...s.places.map((p) => p.amount)]).toEqual(["62.00", "62.00", "62.00"])
})

it("leaves custom amounts for the even split, with a place to pay even when all were removed", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  flow.custom()
  flow.setAmount(0, "100")
  flow.remove(0)
  flow.leaveCustom()
  const s = flow.state.get()
  expect(s).toMatchObject({ custom: false, places: [{ payer: { open: true } }] })
  expect(splitFormView(s)).toMatchObject({ ready: true, each: 93n * USD })
})

it("lists open places last once it leaves custom amounts, so Fewer takes them away", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  flow.more()
  flow.custom()
  flow.rename(0, "Ada")
  flow.rename(1, "Ben")
  flow.rename(0, "")
  flow.setMyName("Al")
  flow.leaveCustom()
  expect(flow.state.get()).toMatchObject({
    myName: "",
    places: [{ payer: { name: "Ben" } }, { payer: { open: true } }],
  })
  flow.fewer()
  expect(flow.state.get().places).toMatchObject([{ payer: { name: "Ben" } }])
})

it("splits custom amounts evenly again and keeps them custom", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  flow.more()
  flow.custom()
  flow.setAmount(0, "100")
  flow.even()
  const s = flow.state.get()
  expect(s.custom).toBe(true)
  expect([s.mine, ...s.places.map((p) => p.amount)]).toEqual(["62.00", "62.00", "62.00"])
})

it("keeps a refused entry off the list with the reason", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  expect(await flow.add("@joe")).toBe(false)
  expect(flow.state.get()).toMatchObject({ refusal: "self", places: [{ payer: { open: true } }] })
})

it("adds a tag the registry doesn't hold as a name without its @", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  expect(await flow.add("@noor")).toBe(true)
  expect(flow.state.get().places[0]!.payer).toEqual({ name: "noor" })
  expect(flow.state.get().checking).toBeUndefined()
  expect(await flow.add("@noor")).toBe(false)
  expect(flow.state.get().refusal).toBe("already")
})

it("adds nothing else while a tag is checked", async () => {
  let answer: (registered: boolean) => void = () => undefined
  const { flow } = flowWith(
    async () => ({ index: 0, url: "", unsent: [] }),
    [1, 2],
    () => new Promise((resolve) => (answer = resolve)),
  )
  await settled()
  flow.more()
  const first = flow.add("@ada")
  expect(flow.state.get().checking).toBe("ada")
  expect(await flow.add("Sam")).toBe(false)
  answer(true)
  expect(await first).toBe(true)
  expect(flow.state.get().places.map((p) => p.payer)).toEqual([{ tag: "ada" }, { open: true }])
})

it("adds a tag when the registry can't be read, for creating the split to check", async () => {
  const { flow } = flowWith(
    async () => ({ index: 0, url: "", unsent: [] }),
    [1, 2],
    async () => {
      throw new WalletError("unknown", "registry down")
    },
  )
  await settled()
  expect(await flow.add("@ada")).toBe(true)
  expect(flow.state.get().places[0]!.payer).toEqual({ tag: "ada" })
})

it("holds the failure's code when the split isn't created, and opens and reports nothing", async () => {
  const { flow, opened, events } = flowWith(async () => {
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
  expect(events).toEqual([])
})
