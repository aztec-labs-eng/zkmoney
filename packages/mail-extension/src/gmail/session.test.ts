import { describe, expect, it } from "vitest"
import { accountIndex, inboxKeyFromGlobals, looksLikeRfc822, rawMessageUrl } from "./session"

const bytes = (text: string) => new TextEncoder().encode(text)

describe("which account a tab is showing", () => {
  it("reads the index out of the mailbox path", () => {
    expect(accountIndex("/mail/u/0/")).toBe(0)
    expect(accountIndex("/mail/u/3/")).toBe(3)
    expect(accountIndex("/mail/u/12")).toBe(12)
  })

  // Reported as a named failure rather than assumed to be account 0, which would read the wrong
  // mailbox on every machine with a second account signed in.
  it("refuses a path that is not a mailbox", () => {
    expect(accountIndex("/chat/u/0/")).toBeNull()
    expect(accountIndex("/mail/")).toBeNull()
    expect(accountIndex("/mail/u/x/")).toBeNull()
  })
})

describe("the raw message URL", () => {
  it("names the account, the session key and the message", () => {
    const url = new URL(
      rawMessageUrl({ accountIndex: 2, inboxKey: "abc123def", permMessageId: "msg-f:180" }),
    )
    expect(url.origin).toBe("https://mail.google.com")
    expect(url.pathname).toBe("/mail/u/2/")
    expect(url.searchParams.get("view")).toBe("om")
    expect(url.searchParams.get("ik")).toBe("abc123def")
    expect(url.searchParams.get("permmsgid")).toBe("msg-f:180")
  })
})

describe("the inbox key", () => {
  it("takes the position it has always sat in", () => {
    const globals = Array(20).fill(null)
    globals[9] = "0a1b2c3d4e"
    globals[14] = "deadbeef99"
    expect(inboxKeyFromGlobals(globals)).toBe("0a1b2c3d4e")
  })

  it("falls back to shape when something is inserted ahead of it", () => {
    const globals = Array(20).fill(null)
    globals[9] = { not: "a key" }
    globals[10] = "0a1b2c3d4e"
    expect(inboxKeyFromGlobals(globals)).toBe("0a1b2c3d4e")
  })

  it("reports nothing rather than guessing when the page state changed shape", () => {
    expect(inboxKeyFromGlobals(undefined)).toBeNull()
    expect(inboxKeyFromGlobals({ ik: "0a1b2c3d4e" })).toBeNull()
    expect(inboxKeyFromGlobals(["inbox", "0a1b"])).toBeNull()
  })
})

describe("what came back", () => {
  it("accepts a message that opens with a header field", () => {
    expect(looksLikeRfc822(bytes("From: a@b.test\r\nSubject: hi\r\n\r\nbody"))).toBe(true)
    expect(looksLikeRfc822(bytes("DKIM-Signature: v=1; a=rsa-sha256\r\n"))).toBe(true)
  })

  // A login page, a quota page and an error page all arrive with a 200. Hashing any of them would
  // produce a body hash mismatch reported as if the sender's mail had been tampered with.
  it("rejects anything else, including HTML wearing a 200", () => {
    expect(looksLikeRfc822(bytes("<!DOCTYPE html>\n<html>"))).toBe(false)
    expect(looksLikeRfc822(bytes(""))).toBe(false)
    expect(looksLikeRfc822(bytes("   From: a@b.test\r\n"))).toBe(false)
    expect(looksLikeRfc822(bytes("not a header at all\r\n"))).toBe(false)
  })
})
