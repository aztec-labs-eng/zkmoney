import { describe, expect, it } from "vitest"
import { fmt } from "../../src/fmt"
import copy from "../../src/search/search.copy"
import {
  enterTarget,
  offersOf,
  payeesOf,
  recentFirst,
  registryQuery,
  registryRow,
} from "../../src/search/searchView"

const ada = { tag: "ada", name: "Ada" }
const adam = { tag: "adam", name: "Adam" }
const bob = { tag: "bob", name: "bob" }
const send = (tag?: string) => ({ kind: "send" as const, amount: "10", ...(tag && { tag }) })

describe("searchView", () => {
  it("puts recent people first, newest first, once they are read", () => {
    expect(recentFirst([ada, adam, bob], ["bob", "adam"])).toEqual([bob, adam, ada])
    expect(recentFirst([ada, bob], undefined)).toEqual([ada, bob])
  })

  it("asks the registry for a typed tag or one word, never a sentence or a link", () => {
    expect(registryQuery("send 10 to ada", send("ada"))).toBe("ada")
    expect(registryQuery("ada", undefined)).toBe("ada")
    expect(registryQuery("send to ada", { kind: "send", tag: "ada" })).toBe("ada")
    expect(registryQuery("send 10", send())).toBe("")
    expect(registryQuery("https://zk.money/pay/ada", undefined)).toBe("")
  })

  it("names the exact contact, else the matches and then the registry's tag", () => {
    const named = (intent: ReturnType<typeof send>, registered?: string) =>
      payeesOf(intent, { people: [ada, adam], matches: [adam], recent: [], registered })
    expect(named(send("ada"))).toEqual([ada])
    expect(named(send("ad"), "ad")).toEqual([adam, { tag: "ad" }])
    // No tag yet: suggestions wait until recent people are read.
    expect(
      payeesOf(send(), { people: [ada], matches: [ada], recent: undefined, registered: undefined }),
    ).toEqual([])
  })

  it("titles a send by its amount, or by its payee alone when it has none", () => {
    const shown = (amount: string) => `$${amount}.00`
    expect(offersOf(send("ada"), [ada], shown)).toEqual([
      { ...ada, kind: "send", title: fmt(copy.send, { amount: "$10.00", tag: "ada" }) },
    ])
    expect(offersOf({ kind: "send", tag: "ad" }, [adam, { tag: "ad" }], shown)).toEqual([
      { ...adam, kind: "send", title: fmt(copy.sendTo, { tag: "adam" }) },
      { tag: "ad", kind: "send", title: fmt(copy.sendTo, { tag: "ad" }) },
    ])
    expect(offersOf({ kind: "request", amount: "10" }, [], shown)).toEqual([
      { tag: "", kind: "request", title: fmt(copy.request, { amount: "$10.00" }) },
    ])
  })

  it("offers a request from each person a send names, once the account has a tag", () => {
    const shown = (amount: string) => `$${amount}.00`
    expect(offersOf(send("ad"), [ada, adam], shown, true)).toEqual([
      { ...ada, kind: "send", title: fmt(copy.send, { amount: "$10.00", tag: "ada" }) },
      { ...ada, kind: "request", title: fmt(copy.requestFrom, { amount: "$10.00", tag: "ada" }) },
      { ...adam, kind: "send", title: fmt(copy.send, { amount: "$10.00", tag: "adam" }) },
      { ...adam, kind: "request", title: fmt(copy.requestFrom, { amount: "$10.00", tag: "adam" }) },
    ])
    expect(offersOf({ kind: "send", tag: "ada" }, [ada], shown, true)[1]).toEqual({
      ...ada,
      kind: "request",
      title: fmt(copy.requestFromAny, { tag: "ada" }),
    })
    // The people a send suggests before a tag is typed, and an account without a tag, only send.
    expect(offersOf(send(), [ada], shown, true).map(({ kind }) => kind)).toEqual(["send"])
    expect(offersOf(send("ada"), [ada], shown, false).map(({ kind }) => kind)).toEqual(["send"])
    // Enter still takes the send to the tag typed.
    expect(enterTarget(send("ada"), offersOf(send("ada"), [ada], shown, true))?.kind).toBe("send")
  })

  it("sends a request to the people it names, else makes a link with its amount", () => {
    const shown = (amount: string) => `$${amount}.00`
    const request = { kind: "request" as const, amount: "10", tag: "ada" }
    expect(offersOf(request, [ada], shown, true)).toEqual([
      { ...ada, kind: "request", title: fmt(copy.requestFrom, { amount: "$10.00", tag: "ada" }) },
    ])
    expect(offersOf(request, [ada], shown, false)).toEqual([
      { tag: "", kind: "request", title: fmt(copy.request, { amount: "$10.00" }) },
    ])
    expect(offersOf({ kind: "request" }, [], shown, true)).toEqual([])
  })

  it("lets Enter pay only the tag typed, never a look-alike", () => {
    const offers = [{ tag: "adam" }, { tag: "ada" }]
    expect(enterTarget(send("ada"), offers)).toEqual({ tag: "ada" })
    expect(enterTarget(send("ad"), offers)).toBeUndefined()
    expect(enterTarget(send(), offers)).toBeUndefined()
  })

  it("lets Enter ask only the tag typed, or take a request link", () => {
    const ask = { kind: "request" as const, amount: "10", tag: "ada" }
    expect(enterTarget(ask, [{ tag: "adam" }, { tag: "ada" }])).toEqual({ tag: "ada" })
    expect(enterTarget({ ...ask, tag: "ad" }, [{ tag: "adam" }])).toBeUndefined()
    // A request link names nobody, so it stands whatever tag was typed.
    expect(enterTarget(ask, [{ tag: "" }])).toEqual({ tag: "" })
    expect(enterTarget({ kind: "request", amount: "10" }, [{ tag: "" }])).toEqual({ tag: "" })
  })

  it("shows the registry's row for a found tag, and no result for a word it lacks", () => {
    const row = (query: string, matched: boolean, kind: "add-offer" | "not-found" | "none") =>
      registryRow({ query, intent: undefined, offered: false, matched, lookup: { kind } })
    expect(row("alice", true, "add-offer")).toBe("lookup")
    expect(row("alice", true, "not-found")).toBeUndefined()
    expect(row("zzz", false, "not-found")).toBe("noResults")
    expect(row("@zzz", false, "not-found")).toBe("lookup")
    expect(row("https://zk.money/pay/ada", false, "none")).toBeUndefined()
  })
})
