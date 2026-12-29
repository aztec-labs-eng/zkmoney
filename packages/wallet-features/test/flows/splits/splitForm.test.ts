/** The split form: places, even and custom amounts in base units, and who a typed entry adds. */
import { expect, it } from "vitest"
import { MAX_SPLIT_SHARES } from "@obsidion/front-core/headless"
import {
  amountOf,
  atLimit,
  listFull,
  payerOf,
  shownWays,
  splitFormView,
  splitScreenStart,
  splitScreenTransition,
  type SplitScreenEvent,
  type SplitScreenState,
} from "../../../src/flows/splits/splitForm"

const USD = 10n ** 18n
const cents = (n: bigint) => n * 10n ** 16n

const run = (s: SplitScreenState, ...events: SplitScreenEvent[]) =>
  events.reduce(splitScreenTransition, s)

const base = run(splitScreenStart("186.00", "Dinner"), { type: "token", decimals: 18 })

it("counts the requester and the open places, and drops only an open place", () => {
  const six = run(base, ...Array<SplitScreenEvent>(4).fill({ type: "more" }))
  expect(six.places).toHaveLength(5)
  const named = run(six, { type: "add", payer: { tag: "ada" } })
  expect(named.places).toHaveLength(5)
  expect(named.places[0]!.payer).toEqual({ tag: "ada" })
  const fewer = run(named, ...Array<SplitScreenEvent>(9).fill({ type: "fewer" }))
  expect(fewer.places.map((p) => p.payer)).toEqual([{ tag: "ada" }])
})

it("adds a payer past the open places, up to what a split holds", () => {
  let s = base
  for (let i = 0; i < MAX_SPLIT_SHARES + 2; i++)
    s = run(s, { type: "add", payer: { name: "p" + i } })
  expect(s.places).toHaveLength(MAX_SPLIT_SHARES)
  expect(run(s, { type: "more" })).toBe(s)
})

it("frees a removed payer's place when even, and drops it with custom amounts, the last one too", () => {
  const s = run(
    base,
    { type: "more" },
    { type: "add", payer: { tag: "ada" } },
    { type: "add", payer: { name: "Sam" } },
  )
  const even = run(s, { type: "remove", place: 0 })
  expect(even.places.map((p) => p.payer)).toEqual([{ name: "Sam" }, { open: true }])
  const custom = run(
    s,
    { type: "custom", each: "62.00", mine: "62.00" },
    { type: "remove", place: 0 },
  )
  expect(custom.places.map((p) => p.payer)).toEqual([{ name: "Sam" }])
  expect(run(custom, { type: "remove", place: 0 }).places).toEqual([])
})

it("gives everyone the same whole cents and the requester the rest", () => {
  const six = run(base, ...Array<SplitScreenEvent>(4).fill({ type: "more" }))
  expect(splitFormView(six)).toMatchObject({
    each: 31n * USD,
    mine: 31n * USD,
    back: 155n * USD,
    ready: true,
  })
  const three = run(splitScreenStart("100", ""), { type: "token", decimals: 6 }, { type: "more" })
  expect(splitFormView(three)).toMatchObject({ each: 33_330_000n, mine: 33_340_000n })
})

it("reads nothing until the token's decimals and a bill above zero are in", () => {
  expect(splitFormView(splitScreenStart("186")).ready).toBe(false)
  expect(splitFormView(run(splitScreenStart("0"), { type: "token", decimals: 18 })).total).toBe(
    undefined,
  )
})

it("tracks what is left to assign and which place can take it", () => {
  const s = run(
    base,
    { type: "more" },
    { type: "custom", each: "", mine: "" },
    { type: "mine", value: "36" },
    { type: "amount", place: 0, value: "100" },
  )
  expect(splitFormView(s)).toMatchObject({ left: cents(5000n), fill: 1, ready: false })
  const filled = run(s, { type: "amount", place: 1, value: "50.00" })
  expect(splitFormView(filled)).toMatchObject({ left: 0n, back: 150n * USD, ready: true })
  const over = run(filled, { type: "amount", place: 1, value: "60" })
  expect(splitFormView(over)).toMatchObject({ left: -10n * USD, ready: false })
})

it("offers what is left to no place while more than one is empty", () => {
  const s = run(
    base,
    { type: "more" },
    { type: "more" },
    { type: "custom", each: "", mine: "" },
    { type: "mine", value: "20" },
    { type: "amount", place: 0, value: "100" },
  )
  expect(splitFormView(s).fill).toBeUndefined()
  expect(splitFormView(run(s, { type: "amount", place: 1, value: "10" })).fill).toBe(2)
})

it("offers what is left to the requester's own part when it is the last empty field", () => {
  const s = run(
    base,
    { type: "more" },
    { type: "custom", each: "", mine: "" },
    { type: "amount", place: 0, value: "100" },
  )
  expect(splitFormView(s).fill).toBeUndefined()
  const last = run(s, { type: "amount", place: 1, value: "50" })
  expect(splitFormView(last)).toMatchObject({ left: cents(3600n), fill: "mine" })
})

it("refuses a custom split with a place at zero", () => {
  const s = run(
    base,
    { type: "more" },
    { type: "custom", each: "", mine: "" },
    { type: "mine", value: "186" },
    { type: "amount", place: 0, value: "0" },
    { type: "amount", place: 1, value: "0.00" },
  )
  expect(splitFormView(s)).toMatchObject({ left: 0n, ready: false })
})

it("reads dollars and cents, a decimal comma too, and nothing finer", () => {
  expect(amountOf("$1,5", 6)).toBe(1_500_000n)
  expect(amountOf("1.5", 6)).toBe(1_500_000n)
  expect(amountOf(".05", 2)).toBe(5n)
  expect(amountOf("1.005", 6)).toBe(undefined)
  expect(amountOf("abc", 6)).toBe(undefined)
})

it("adds a tag for @tag and a name otherwise, refusing the requester and anyone twice", () => {
  const s = run(
    base,
    { type: "add", payer: { tag: "ada" } },
    { type: "more" },
    { type: "add", payer: { name: "Sam" } },
  )
  expect(payerOf("@Noor.zk.money", s, "joe")).toEqual({ tag: "noor" })
  expect(payerOf("Kit", s, "joe")).toEqual({ name: "Kit" })
  expect(payerOf("@joe", s, "joe")).toBe("self")
  expect(payerOf("@ada", s, "joe")).toBe("already")
  expect(payerOf("sam", s, "joe")).toBe("already")
  expect(payerOf("x".repeat(33), s, "joe")).toBe("long")
  expect(payerOf("  ", s, "joe")).toBe("empty")
})

it("is full once every place a split holds is named, and adds no payer past it", () => {
  let s = run(base, ...Array<SplitScreenEvent>(MAX_SPLIT_SHARES).fill({ type: "more" }))
  expect(atLimit(s)).toBe(true)
  expect(listFull(s)).toBe(false)
  for (let i = 0; i < MAX_SPLIT_SHARES; i++) s = run(s, { type: "add", payer: { name: "p" + i } })
  expect(listFull(s)).toBe(true)
  expect(run(s, { type: "add", payer: { name: "Kit" } }).places).toBe(s.places)
})

it("shows every saved way until one is switched off, and only ways still saved", () => {
  const s = run(base, { type: "way", id: 2, on: false, saved: [1, 2, 3] })
  expect(shownWays(s, [1, 2, 3])).toEqual([1, 3])
  expect(shownWays(s, [3])).toEqual([3])
  expect(shownWays(base, [1, 2])).toEqual([1, 2])
  const back = run(s, { type: "way", id: 2, on: true, saved: [1, 2, 3] })
  expect(shownWays(back, [1, 2, 3])).toEqual([1, 2, 3])
})

it("renames a named or open place, keeps a typed @ as a name, and opens a place left empty", () => {
  const s = run(base, { type: "add", payer: { tag: "ada" } }, { type: "more" })
  const named = run(s, { type: "rename", place: 1, name: " @t " })
  expect(named.places[1]!.payer).toEqual({ name: "@t" })
  expect(run(named, { type: "rename", place: 1, name: "" }).places[1]!.payer).toEqual({
    open: true,
  })
  expect(run(s, { type: "rename", place: 0, name: "Ada" })).toBe(s)
})

it("drops the last refusal once the entry changes", () => {
  const refused = run(base, { type: "refused", refusal: "already" })
  expect(run(refused, { type: "typing" }).refusal).toBeUndefined()
})
