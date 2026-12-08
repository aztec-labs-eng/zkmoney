import { afterEach, describe, expect, it, vi } from "vitest"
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
  { id: "e", ts: at(9, 12), title: "@dan", amount: "+$3" },
]
const find = (query: string) => searchResults(query, { people, activity }, NOW)
const rows = (query: string) => find(query).activity.map(({ id }) => id)

describe("searchResults", () => {
  it("offers every page and nothing else for an empty query", () => {
    expect(find("  ")).toEqual({
      people: [],
      activity: [],
      actions: ["send", "receive", "scan", "contacts", "activity", "settings"],
      settings: [],
    })
  })

  it("leaves links and addresses to the scan reader", () => {
    for (const text of ["https://x.test/pay/ada", "ada.zk.money", `0x${"ab".repeat(20)}`]) {
      expect(linkLike(text)).toBe(true)
      expect(find(text)).toEqual({ people: [], activity: [], actions: [], settings: [] })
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
    expect(rows("12th mar")).toEqual(["d"])
    expect(rows("25th")).toEqual(["b"])
    expect(rows("25t")).toEqual(["b"])
    // A bare number is a day of the month as well as a figure.
    expect(rows("12")).toEqual(["d", "e"])
  })

  it("needs every word to match", () => {
    expect(rows("ada today")).toEqual(["a"])
    expect(rows("ada yesterday")).toEqual([])
  })

  it("finds pages by their title or a keyword", () => {
    expect(find("set").actions).toEqual(["settings"])
    expect(find("dark").actions).toEqual(["settings"])
    expect(find("top").actions).toEqual(["addMoney"])
    expect(find("qr").actions).toEqual(["scan", "yourCode"])
  })

  it("finds Add money, Paylinks and the account's own details once typed", () => {
    expect(find("add money").actions).toEqual(["addMoney"])
    expect(find("deposit").actions).toEqual(["addMoney"])
    expect(find("my address").actions).toEqual(["addMoney"])
    expect(find("paylinks").actions).toEqual(["paylinks"])
    expect(find("take back").actions).toEqual(["paylinks"])
    expect(find("my tag")).toEqual({
      people: [],
      activity: [],
      actions: ["yourCode"],
      settings: [],
      copyTag: true,
    })
    expect(find("my")).toMatchObject({ actions: ["addMoney", "yourCode"], copyTag: true })
    // Receive keeps its own word, and the deposit words moved to Add money.
    expect(find("request").actions).toEqual(["receive"])
    expect(find("receive").copyTag).toBeUndefined()
  })

  it("reads a token after deposit, less any figure, and keeps Add money offered", () => {
    expect(find("Deposit USDC")).toEqual({
      intent: { kind: "deposit", token: "usdc" },
      people: [],
      activity: [],
      actions: ["addMoney"],
      settings: [],
    })
    expect(find("deposit 20 usdt").intent).toEqual({ kind: "deposit", token: "usdt" })
    expect(find("deposit 20").intent).toBeUndefined()
    expect(find("deposits").intent).toBeUndefined()
  })

  it("keeps the activity a typed deposit or paylink also matches", () => {
    expect(rows("deposit 5")).toEqual(["c"])
    const link = { id: "f", ts: at(10, 24), title: "Rent", note: "paylink", amount: "-$20.00" }
    const found = searchResults("paylink 20", { people, activity: [...activity, link] }, NOW)
    expect(found.intent).toEqual({ kind: "paylink", amount: "20" })
    expect(found.activity.map(({ id }) => id)).toEqual(["f"])
  })

  it("reads a typed paylink by its amount alone", () => {
    expect(find("paylink $20")).toEqual({
      intent: { kind: "paylink", amount: "20" },
      people: [],
      activity: [],
      actions: [],
      settings: [],
    })
    expect(find("paylink for 1,250.5").intent).toEqual({ kind: "paylink", amount: "1250.5" })
    // A paylink goes to whoever holds it, so a tag, a zero or no amount reads as a search.
    expect(find("paylink 20 to ada").intent).toBeUndefined()
    expect(find("paylink 0").intent).toBeUndefined()
    expect(find("paylink")).toEqual({
      people: [],
      activity: [],
      actions: ["paylinks"],
      settings: [],
    })
  })

  it("finds settings by their title or the words people type for them", () => {
    for (const [query, setting] of [
      ["hide", "hideBalance"],
      ["privacy", "hideBalance"],
      ["Dark mode", "darkMode"],
      ["night", "darkMode"],
      ["notif", "notifications"],
      ["log out", "logOut"],
      ["logout", "logOut"],
      ["sign out", "logOut"],
    ])
      expect(find(query).settings, query).toEqual([setting])
    // A setting's words still find the Settings page, which offers System as well as each switch.
    expect(find("theme")).toMatchObject({ actions: ["settings"], settings: ["darkMode"] })
    expect(find("hide balance")).toMatchObject({ actions: ["settings"], settings: ["hideBalance"] })
  })

  it("offers no settings for an empty query, a link or a typed send or request", () => {
    for (const query of ["", "https://x.test/logout", "send 10 to @ada", "request 10"])
      expect(find(query).settings).toEqual([])
  })

  it("reads a typed send, in either order, and the people its tag matches", () => {
    expect(find("Send 10 to @Ada")).toEqual({
      intent: { kind: "send", tag: "ada", amount: "10" },
      people: [people[0]],
      activity: [],
      actions: [],
      settings: [],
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
    const many = ["ada", "bob", "cleo", "dan", "eve", "fay"].map((tag) => ({ tag, name: tag }))
    for (const query of ["send 10", "send 10 to", "send 10 to @"]) {
      const found = searchResults(query, { people: many, activity }, NOW)
      expect(found.intent).toEqual({ kind: "send", amount: "10" })
      expect(found.people.map(({ tag }) => tag)).toEqual(["ada", "bob", "cleo", "dan", "eve"])
    }
  })

  it("reads a send without an amount once it names someone or asks for a tag", () => {
    expect(find("send to @Ada")).toEqual({
      intent: { kind: "send", tag: "ada" },
      people: [people[0]],
      activity: [],
      actions: [],
      settings: [],
    })
    expect(find("send ada").intent).toEqual({ kind: "send", tag: "ada" })
    expect(find("pay @bob.zk.money").intent).toEqual({ kind: "send", tag: "bob" })
    for (const query of ["send to", "send @", "pay to @"]) {
      const found = find(query)
      expect(found.intent).toEqual({ kind: "send" })
      expect(found.people).toEqual(people)
    }
    // A lone verb still finds its page, and a request that names someone leaves its amount too.
    expect(find("send")).toEqual({ people: [], activity: [], actions: ["send"], settings: [] })
    expect(find("request from ada")).toEqual({
      intent: { kind: "request", tag: "ada" },
      people: [people[0]],
      activity: [],
      actions: [],
      settings: [],
    })
    // A request that names nobody suggests nobody: without a tag, it makes a link.
    expect(find("request from").intent).toEqual({ kind: "request" })
    expect(find("request from").people).toEqual([])
    expect(find("send 0 to ada").intent).toBeUndefined()
  })

  it("reads the word after a join as its slot, and a tag by its full name", () => {
    expect(find("send 10 to 123").intent).toEqual({ kind: "send", tag: "123", amount: "10" })
    expect(find("send 10 to to").intent).toEqual({ kind: "send", tag: "to", amount: "10" })
    expect(find("request 10 from for").intent).toEqual({
      kind: "request",
      tag: "for",
      amount: "10",
    })
    expect(find("send 10 to @Ada.zk.money").intent).toEqual({
      kind: "send",
      tag: "ada",
      amount: "10",
    })
    expect(find("send 10 20").intent).toBeUndefined()
  })

  it("keeps a send while its amount is still being typed", () => {
    expect(find("send 10. to ada").intent).toEqual({ kind: "send", tag: "ada", amount: "10" })
    expect(rows("20.")).toEqual(["a", "d"])
  })

  it("matches the curly quotes an iOS keyboard types", () => {
    const notes = [{ id: "q", ts: NOW, title: "@ada", amount: "$1", note: "Coffee's on me" }]
    const found = searchResults("coffee’s", { people, activity: notes }, NOW)
    expect(found.activity.map(({ id }) => id)).toEqual(["q"])
  })

  describe("across a clock change", () => {
    afterEach(() => vi.unstubAllEnvs())
    const row = (id: string, ts: Date) => ({ id, ts: ts.getTime(), title: "x", amount: "$1" })
    const ids = (query: string, now: Date, rows: ReturnType<typeof row>[]) =>
      searchResults(query, { people, activity: rows }, now.getTime()).activity.map(({ id }) => id)

    it("reads yesterday by the calendar", () => {
      vi.stubEnv("TZ", "America/New_York")
      // Clocks went forward at 2:00 on Sunday 8 March 2026.
      const rows = [
        row("sunday", new Date(2026, 2, 8, 12)),
        row("saturday", new Date(2026, 2, 7, 12)),
      ]
      expect(ids("yesterday", new Date(2026, 2, 9, 0, 30), rows)).toEqual(["sunday"])
    })

    it("starts last week on its Monday", () => {
      vi.stubEnv("TZ", "America/New_York")
      // Clocks went back at 2:00 on Sunday 1 November 2026.
      const rows = [
        row("monday", new Date(2026, 9, 26, 0, 30)),
        row("sunday before", new Date(2026, 9, 25, 23, 30)),
      ]
      expect(ids("last week", new Date(2026, 10, 4, 12), rows)).toEqual(["monday"])
    })
  })

  it("reads a typed request, with or without a tag", () => {
    expect(find("request 10")).toEqual({
      intent: { kind: "request", amount: "10" },
      people: [],
      activity: [],
      actions: [],
      settings: [],
    })
    expect(find("request 10 from ada").intent).toEqual({
      kind: "request",
      tag: "ada",
      amount: "10",
    })
    expect(find("ask @bob for $5").intent).toEqual({ kind: "request", tag: "bob", amount: "5" })
    expect(find("request 10 for ada").intent).toEqual({ kind: "request", tag: "ada", amount: "10" })
    expect(find("request 10 20").intent).toBeUndefined()
  })
})
