import { describe, expect, it } from "vitest"
import { classifyLink, createLinkInbox } from "../src/app/links"

describe("classifyLink", () => {
  it.each([
    ["https://zk.money/link#abc", { kind: "paylink", fragment: "abc" }],
    ["https://wallet.zk.money/p/#abc", { kind: "paylink", fragment: "abc" }],
    ["https://zk.money/link", { kind: "paylink", fragment: "" }],
    ["https://zk.money/request#abc", { kind: "request" }],
    ["https://zk.money/r#abc", { kind: "request" }],
    ["https://zk.money/connect#abc", { kind: "connect" }],
    ["https://zk.money/pay/Ada", { kind: "pay", tag: "ada" }],
    ["https://zk.money/pay/ada#abc", { kind: "request" }],
    ["https://zk.money/pay/", { kind: "unknown" }],
    ["http://zk.money/link#abc", { kind: "unknown" }],
    ["https://zk.money:8443/link#abc", { kind: "unknown" }],
    ["https://evilzk.money/link#abc", { kind: "unknown" }],
    ["https://zk.money.example/link#abc", { kind: "unknown" }],
    ["https://zk.money/settings", { kind: "unknown" }],
    ["not a url", { kind: "unknown" }],
  ])("reads %s", (url, link) => {
    expect(classifyLink(url)).toEqual(link)
  })
})

describe("createLinkInbox", () => {
  it("keeps a paylink's fragment under one id, shows the last one opened, and drops it on close", () => {
    const inbox = createLinkInbox()
    const first = inbox.open("https://zk.money/link#one")
    const again = inbox.open("https://zk.money/link#one")
    expect(first).toEqual({ kind: "paylink", id: expect.any(String) })
    expect(again).toEqual(first)
    expect(JSON.stringify(first)).not.toContain("one")

    const scanned = inbox.hold("two")
    expect(inbox.shown.get()).toEqual({ id: scanned, fragment: "two" })

    inbox.close(scanned)
    expect(inbox.shown.get()).toBeUndefined()
    expect(inbox.hold("two")).not.toBe(scanned)
    expect(inbox.open("https://zk.money/pay/ada")).toEqual({ kind: "pay", tag: "ada" })
  })
})
