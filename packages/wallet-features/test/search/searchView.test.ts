import { describe, expect, it } from "vitest"
import {
  enterTarget,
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

  it("lets Enter pay only the tag typed, never a look-alike", () => {
    const offers = [{ tag: "adam" }, { tag: "ada" }]
    expect(enterTarget(send("ada"), offers)).toEqual({ tag: "ada" })
    expect(enterTarget(send("ad"), offers)).toBeUndefined()
    expect(enterTarget(send(), offers)).toBeUndefined()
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
