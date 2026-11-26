import { describe, expect, it } from "vitest"
import { linkLike, searchResults } from "../../src/search/search"

// Thursday 26 November 2026, noon, in the device's time zone. The week starts on Monday the 23rd.
const NOW = new Date(2026, 10, 26, 12).getTime()
const at = (month: number, day: number) => new Date(2026, month, day, 10).getTime()

const people = [
  { tag: "ada", name: "Ada Lovelace" },
  { tag: "bob", name: "bob" },
]
const activity = [
  { id: "a", ts: at(10, 26), title: "@ada", amount: "+$20.00", note: "pizza" },
  { id: "b", ts: at(10, 25), title: "@bob", amount: "-$1,250.50", label: "Pending" },
  { id: "c", ts: at(10, 17), title: "Deposit", amount: "+$5" },
  { id: "d", ts: at(2, 12), title: "@carol", amount: "-$20.75", status: "Sent" },
]
const find = (query: string) => searchResults(query, { people, activity }, NOW)
const rows = (query: string) => find(query).activity.map(({ id }) => id)

describe("searchResults", () => {
  it("offers every page and nothing else for an empty query", () => {
    expect(find("  ")).toEqual({
      people: [],
      activity: [],
      actions: ["send", "receive", "scan", "contacts", "activity", "settings"],
    })
  })

  it("leaves links and addresses to the scan reader", () => {
    for (const text of ["https://x.test/pay/ada", "ada.zk.money", `0x${"ab".repeat(20)}`]) {
      expect(linkLike(text)).toBe(true)
      expect(find(text)).toEqual({ people: [], activity: [], actions: [] })
    }
    expect(linkLike("ada")).toBe(false)
    // A tag may start with 0x.
    expect(linkLike("0xbob")).toBe(false)
    // A typed send may name a tag by its zk.money name.
    expect(linkLike("send 10 to ada.zk.money")).toBe(false)
  })

  it("finds people by name or tag, with or without the @", () => {
    expect(find("love").people.map(({ tag }) => tag)).toEqual(["ada"])
    expect(find("@bo").people.map(({ tag }) => tag)).toEqual(["bob"])
  })

  it("finds activity by its words: title, note and badge", () => {
    expect(rows("pizza")).toEqual(["a"])
    expect(rows("sent")).toEqual(["d"])
    expect(rows("@bob")).toEqual(["b"])
    expect(rows("pending")).toEqual(["b"])
  })

  it("finds activity by the figure it shows", () => {
    expect(rows("20")).toEqual(["a", "d"])
    expect(rows("$20")).toEqual(["a", "d"])
    expect(rows("20.75")).toEqual(["d"])
    expect(rows("20.7")).toEqual([])
    expect(rows("1250")).toEqual(["b"])
    expect(rows("1,250.5")).toEqual(["b"])
  })

  it("finds activity by its date", () => {
    expect(rows("today")).toEqual(["a"])
    expect(rows("yesterday")).toEqual(["b"])
    expect(rows("this week")).toEqual(["a", "b"])
    expect(rows("last week")).toEqual(["c"])
    expect(rows("mar")).toEqual(["d"])
    expect(rows("12 march")).toEqual(["d"])
    // A bare day number is a figure, not a date.
    expect(rows("12")).toEqual([])
  })

  it("needs every word to match", () => {
    expect(rows("ada today")).toEqual(["a"])
    expect(rows("ada yesterday")).toEqual([])
  })

  it("finds pages by their title or a keyword", () => {
    expect(find("set").actions).toEqual(["settings"])
    expect(find("dark").actions).toEqual(["settings"])
    expect(find("top").actions).toEqual(["receive"])
    expect(find("qr").actions).toEqual(["scan"])
  })

  it("reads a typed send, in either order, and the people its tag matches", () => {
    expect(find("Send 10 to @Ada")).toEqual({
      intent: { kind: "send", tag: "ada", amount: "10" },
      people: [people[0]],
      activity: [],
      actions: [],
    })
    expect(find("pay @bob $5.50").intent).toEqual({ kind: "send", tag: "bob", amount: "5.50" })
    // Grouping commas go; the pay sheet reads a comma as the decimal point.
    expect(find("send 1,250.50 to @ada").intent).toEqual({
      kind: "send",
      tag: "ada",
      amount: "1250.50",
    })
    for (const query of ["send 0 to @ada", "send 10.555 to @ada", "send 1,25 to @ada"])
      expect(find(query).intent).toBeUndefined()
    expect(find("send ada bob").intent).toBeUndefined()
  })

  it("suggests the first people given for a send that names nobody yet", () => {
    const many = ["ada", "bob", "cleo", "dan"].map((tag) => ({ tag, name: tag }))
    for (const query of ["send 10", "send 10 to", "send 10 to @"]) {
      const found = searchResults(query, { people: many, activity }, NOW)
      expect(found.intent).toEqual({ kind: "send", amount: "10" })
      expect(found.people.map(({ tag }) => tag)).toEqual(["ada", "bob", "cleo"])
    }
  })

  it("reads a typed request, with or without a tag", () => {
    expect(find("request 10")).toEqual({
      intent: { kind: "request", amount: "10" },
      people: [],
      activity: [],
      actions: [],
    })
    expect(find("request 10 from ada").intent).toEqual({
      kind: "request",
      tag: "ada",
      amount: "10",
    })
    expect(find("ask @bob for $5").intent).toEqual({ kind: "request", tag: "bob", amount: "5" })
    expect(find("request 10 20").intent).toBeUndefined()
  })
})
