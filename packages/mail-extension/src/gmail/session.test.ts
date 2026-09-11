import { describe, expect, it } from "vitest"
import {
  downloadLinks,
  accountIndex,
  inboxKeyFromGlobals,
  looksLikeRfc822,
  rawMessageUrl,
  unwrapShowOriginal,
} from "./session"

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

describe("unwrapping Gmail's Show Original page", () => {
  const MESSAGE = [
    "DKIM-Signature: v=1; a=rsa-sha256; d=harbourfreight.example; s=s1; b=abc",
    "From: billing@harbourfreight.example",
    "Subject: Your invoice is ready",
    "",
    "Total due: £744.00 <not a tag> & an ampersand",
    "",
  ].join("\r\n")

  const page = (inner: string) =>
    bytesOf(`<!doctype html><html><body><pre id="raw_message_text">${inner}</pre></body></html>`)

  const bytesOf = (text: string) => {
    const out = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
    return out
  }
  const textOf = (bytes: Uint8Array) => String.fromCharCode(...bytes)

  // The escaping is Gmail's; the un-escaping must be the browser's, or every Received header breaks.
  it("recovers the message byte for byte, entities included", () => {
    const escaped = MESSAGE.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    const out = unwrapShowOriginal(page(escaped))

    expect(out).not.toBeNull()
    expect(textOf(out!)).toBe(MESSAGE)
  })

  it("takes the largest pre when the id has moved", () => {
    const escaped = MESSAGE.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    const html = `<!doctype html><html><body><pre>short</pre><pre>${escaped}</pre></body></html>`
    expect(textOf(unwrapShowOriginal(bytesOf(html))!)).toBe(MESSAGE)
  })

  // A page that is not a message must fail closed rather than hand back rendered content.
  it("returns null for a page carrying no message", () => {
    expect(unwrapShowOriginal(page("just some words"))).toBeNull()
    expect(
      unwrapShowOriginal(bytesOf("<!doctype html><html><body>signed out</body></html>")),
    ).toBeNull()
  })

  it("returns null for anything that is not html", () => {
    expect(unwrapShowOriginal(bytesOf(MESSAGE))).toBeNull()
  })
})

describe("finding the message file the Show Original page links to", () => {
  const page = (...hrefs: string[]) =>
    `<html><body>${hrefs.map((h) => `<a href="${h}">Download</a>`).join("")}</body></html>`

  const CURRENT = "https://mail.google.com/mail/u/0?ik=abc&view=om&permmsgid=msg-f:1"

  it("offers links that could serve the file, and not the page itself", () => {
    const links = downloadLinks(
      page(CURRENT, "?ik=abc&view=att&th=1&disp=comp", "https://support.google.com/mail?view=x"),
      CURRENT,
    )
    expect(links).toEqual(["?ik=abc&view=att&th=1&disp=comp"])
  })

  // Gmail writes hrefs HTML-escaped; a link fetched with a literal &amp; is a 404.
  it("unescapes the href", () => {
    expect(downloadLinks(page("?ik=abc&amp;view=att&amp;th=1"), CURRENT)).toEqual([
      "?ik=abc&view=att&th=1",
    ])
  })

  it("offers nothing when the page links nowhere useful", () => {
    expect(downloadLinks(page("/mail/u/0/#inbox", "https://google.com"), CURRENT)).toEqual([])
  })
})
