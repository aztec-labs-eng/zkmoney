import { describe, expect, it } from "vitest"
import { classifyLink, createLinkInbox } from "../src/app/links"

describe("classifyLink", () => {
  it.each([
    ["https://zk.money/link#abc", { kind: "paylink", fragment: "abc" }],
    ["https://wallet.zk.money/p/#abc", { kind: "paylink", fragment: "abc" }],
    ["https://zk.money/link", { kind: "paylink", fragment: "" }],
    ["https://zk.money/request#abc", { kind: "request", fragment: "abc" }],
    ["https://zk.money/r#abc", { kind: "request", fragment: "abc" }],
    ["https://wallet.zk.money/split#abc", { kind: "split", fragment: "abc" }],
    ["https://zk.money/s#abc", { kind: "split", fragment: "abc" }],
    ["https://zk.money/connect#abc", { kind: "connect" }],
    ["https://zk.money/pay/Ada", { kind: "pay", tag: "ada" }],
    ["https://zk.money/pay/Ada#abc", { kind: "request", fragment: "abc", tag: "ada" }],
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

    const scanned = inbox.hold({ kind: "paylink", fragment: "two" })
    expect(inbox.shown.get()?.id).toBe((first as { id: string }).id)
    inbox.show(scanned)
    expect(inbox.shown.get()).toEqual({ kind: "paylink", id: scanned, fragment: "two" })

    inbox.close(scanned)
    expect(inbox.shown.get()).toBeUndefined()
    expect(inbox.hold({ kind: "paylink", fragment: "two" })).not.toBe(scanned)
    expect(inbox.open("https://zk.money/pay/ada")).toEqual({ kind: "pay", tag: "ada" })
  })

  it("keeps a split link under one id, apart from a request link with the same fragment", () => {
    const inbox = createLinkInbox()
    const split = inbox.open("https://zk.money/s#same")
    expect(split).toEqual({ kind: "split", id: expect.any(String) })
    expect(inbox.open("https://wallet.zk.money/split#same")).toEqual(split)
    expect(inbox.shown.get()).toMatchObject({ kind: "split", fragment: "same" })
    expect(inbox.open("https://zk.money/r#same")).not.toEqual(split)
  })

  it("keeps a request link under its own id, apart from a paylink or another payee's with the same fragment", () => {
    const inbox = createLinkInbox()
    const request = inbox.open("https://zk.money/pay/ada#same")
    expect(request).toEqual({ kind: "request", id: expect.any(String) })
    expect(inbox.shown.get()).toMatchObject({ kind: "request", fragment: "same", tag: "ada" })
    expect(inbox.open("https://wallet.zk.money/pay/ada#same")).toEqual(request)

    const ids = new Set([
      (request as { id: string }).id,
      inbox.hold({ kind: "request", fragment: "same" }),
      inbox.hold({ kind: "request", fragment: "same", tag: "bob" }),
      inbox.hold({ kind: "paylink", fragment: "same" }),
    ])
    expect(ids.size).toBe(4)
    expect(inbox.shown.get()).toMatchObject({ kind: "request", fragment: "same", tag: "ada" })
  })
})
