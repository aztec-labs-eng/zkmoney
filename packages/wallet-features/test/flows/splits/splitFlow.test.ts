/** The split form's screen flow: from the bill to the split it creates and the page it opens. */
import { expect, it } from "vitest"
import { WalletError } from "@obsidion/front-core/headless"
import type { CreatedSplit, NewSplit } from "../../../src/flows/splits/splits"
import { openSplitFlow, type SplitInputs } from "../../../src/flows/splits/splitFlow"

const USD = 10n ** 6n

function flowWith(
  create: (split: NewSplit) => Promise<CreatedSplit>,
  saved = [1, 2],
  registered: (tag: string) => Promise<boolean> = async (tag) => tag !== "noor",
) {
  const opened: CreatedSplit[] = []
  const inputs: SplitInputs = { ownTag: "joe", saved, opened: (c) => opened.push(c) }
  const flow = openSplitFlow(
    {
      create,
      decimals: async () => 6,
      registered,
      typeAhead: registered,
      from: { total: "186", note: "Dinner" },
    },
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

it("refuses a typed tag the registry doesn't hold before Add, by the latest entry's answer", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  flow.typing("@noor")
  flow.typing("@noo")
  await settled()
  expect(flow.state.get().refusal).toBeUndefined()
  flow.typing("@noor")
  await settled()
  expect(flow.state.get()).toMatchObject({ refusal: "unregistered", refusedTag: "noor" })
})

it("refuses a tag the registry doesn't hold at Add, before the next page", async () => {
  const { flow } = flowWith(async () => ({ index: 0, url: "", unsent: [] }))
  await settled()
  expect(await flow.add("@noor")).toBe(false)
  expect(flow.state.get()).toMatchObject({
    step: "form",
    refusal: "unregistered",
    refusedTag: "noor",
    places: [{ payer: { open: true } }],
  })
  expect(flow.state.get().checking).toBeUndefined()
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
