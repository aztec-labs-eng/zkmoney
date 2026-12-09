import { describe, expect, it } from "vitest"
import { createTracker, docOf, ingestUrl, searchWords, shownPercent } from "../src/metrics"

type Ping = [event: string, props: Record<string, string | boolean>]

function track(hasResults: (words: string) => Promise<boolean> = async () => true) {
  const sent: Ping[] = []
  const tracker = createTracker((event, props) => sent.push([event, props]), hasResults)
  /** Lets a search's lookup answer. */
  const lookedUp = () => new Promise((resolve) => setTimeout(resolve))
  return { sent, tracker, lookedUp }
}

describe("ingestUrl", () => {
  it("sends the production hosts to production and every other host to staging", () => {
    for (const host of ["docs.zk.money", "download.zk.money"]) {
      expect(ingestUrl(host)).toBe("https://wallet.zk.money/svc/usage/events")
    }
    for (const host of ["docs.staging.zk.money", "docs.zk.money.example.test", "localhost"]) {
      expect(ingestUrl(host)).toBe("https://wallet.staging.zk.money/svc/usage/events")
    }
  })
})

describe("docOf", () => {
  it.each([
    ["/docs", "index"],
    ["/docs/", "index"],
    ["/docs/trust", "trust"],
    ["/docs/faq", "faq"],
    ["/privacy-policy", "privacy-policy"],
    ["/search", "search"],
    ["/docs/no-such-page", "not_found"],
    ["/", null],
  ])("names the page at %s", (pathname, doc) => {
    expect(docOf(pathname)).toBe(doc)
  })
})

describe("shownPercent", () => {
  it.each([
    { top: 100, height: 1000, viewport: 600, percent: 50 },
    { top: -400, height: 1000, viewport: 600, percent: 100 },
    { top: -2000, height: 1000, viewport: 600, percent: 100 },
    { top: 700, height: 1000, viewport: 600, percent: 0 },
    { top: 0, height: 0, viewport: 600, percent: 0 },
  ])("is $percent with the article at $top", ({ top, height, viewport, percent }) => {
    expect(shownPercent(top, height, viewport)).toBe(percent)
  })
})

describe("searchWords", () => {
  it.each([
    ["  Pass   Keys ", "pass keys"],
    ["How do I withdraw?", "how do i withdraw"],
    ["self-custodial", "self-custodial"],
    ["erc20 on v5", "erc20 on v5"],
    ["a", null],
    ["", null],
    ["0x71C7656EC7ab88b098defB751B7401B5f6d8976F", null],
    ["71c7656ec7ab88b098de", null],
    ["alice@example.com", null],
    ["zk.money/pay/alice", null],
    ["https://x.co/alice", null],
    ["+420 777 123 456", null],
    ["my password is hunter2", null],
    ["one two three four five six seven", null],
    ["supercalifragilisticexpialidocious", null],
  ])("reads %j as %j", (raw, words) => {
    expect(searchWords(raw)).toBe(words)
  })
})

describe("page views", () => {
  it("reports each page with the page counted before it in the tab", () => {
    const { sent, tracker } = track()
    tracker.viewed("/docs", "")
    tracker.viewed("/docs/passkeys", "")
    tracker.viewed("/docs/no-such-page", "")
    expect(sent).toEqual([
      ["docs_page_viewed", { doc: "index" }],
      ["docs_page_viewed", { doc: "passkeys", from_doc: "index" }],
      ["docs_page_viewed", { doc: "not_found", from_doc: "passkeys" }],
    ])
  })

  it("counts the page the root redirects to as the first one", () => {
    const { sent, tracker } = track()
    tracker.viewed("/", "")
    tracker.viewed("/docs/download", "")
    expect(sent).toEqual([["docs_page_viewed", { doc: "download" }]])
  })

  it("reports no view for a move within one page", () => {
    const { sent, tracker } = track()
    tracker.viewed("/docs/limits", "")
    tracker.viewed("/docs/limits", "?_highlight=fee")
    expect(sent).toEqual([["docs_page_viewed", { doc: "limits" }]])
  })

  it("marks a page opened from a search result", () => {
    const { sent, tracker } = track()
    tracker.viewed("/search", "?q=fee")
    tracker.viewed("/docs/limits", "?_highlight=fee")
    expect(sent[1]).toEqual([
      "docs_page_viewed",
      { doc: "limits", from_doc: "search", from_search: true },
    ])
  })

  it("does not mark a result link that was reloaded or shared", () => {
    const { sent, tracker } = track()
    tracker.viewed("/docs/limits", "?_highlight=fee")
    expect(sent).toEqual([["docs_page_viewed", { doc: "limits" }]])
  })
})

describe("depth", () => {
  it("reports each depth a page view reaches once, and starts over on the next page", () => {
    const { sent, tracker } = track()
    tracker.viewed("/docs/trust", "")
    tracker.shown("/docs/trust", 30)
    tracker.shown("/docs/trust", 80)
    tracker.shown("/docs/trust", 40)
    tracker.viewed("/docs/exit", "")
    tracker.shown("/docs/exit", 100)
    expect(sent.filter(([event]) => event === "docs_page_depth")).toEqual([
      ["docs_page_depth", { doc: "trust", depth: "25" }],
      ["docs_page_depth", { doc: "trust", depth: "50" }],
      ["docs_page_depth", { doc: "trust", depth: "75" }],
      ["docs_page_depth", { doc: "exit", depth: "25" }],
      ["docs_page_depth", { doc: "exit", depth: "50" }],
      ["docs_page_depth", { doc: "exit", depth: "75" }],
      ["docs_page_depth", { doc: "exit", depth: "100" }],
    ])
  })

  it.each([
    ["the search page", "/search", "/search"],
    ["a path the site does not serve", "/docs/no-such-page", "/docs/no-such-page"],
    ["a page the router has not shown yet", "/docs/trust", "/docs/exit"],
  ])("reports none for %s", (_name, viewed, measured) => {
    const { sent, tracker } = track()
    tracker.viewed(viewed, "")
    tracker.shown(measured, 100)
    expect(sent.filter(([event]) => event === "docs_page_depth")).toEqual([])
  })
})

describe("searches", () => {
  it("reports a settled search once, with its page and whether it found anything", async () => {
    const { sent, tracker, lookedUp } = track(async (words) => words === "passkeys")
    tracker.viewed("/docs/trust", "")
    tracker.typed("pass")
    tracker.typed("Passkeys ")
    tracker.settleSearch()
    tracker.typed("passkeys")
    tracker.settleSearch()
    tracker.typed("seed phrase")
    tracker.settleSearch()
    await lookedUp()
    expect(sent.slice(1)).toEqual([
      ["docs_searched", { doc: "trust", found: true, query: "passkeys" }],
      ["docs_searched", { doc: "trust", found: false, query: "seed phrase" }],
    ])
  })

  it("counts a search the reader left by opening a page", async () => {
    const { sent, tracker, lookedUp } = track()
    tracker.viewed("/docs", "")
    tracker.typed("limits")
    tracker.viewed("/docs/limits", "?_highlight=limit")
    await lookedUp()
    expect(sent).toContainEqual(["docs_searched", { doc: "index", found: true, query: "limits" }])
  })

  it("reports no text that is not words", async () => {
    const { sent, tracker, lookedUp } = track()
    tracker.typed("0x71C7656EC7ab88b098defB751B7401B5f6d8976F")
    tracker.settleSearch()
    await lookedUp()
    expect(sent).toEqual([])
  })

  it("reports a search whose lookup failed, without a result", async () => {
    const { sent, tracker, lookedUp } = track(async () => {
      throw new Error("no index")
    })
    tracker.typed("fees")
    tracker.settleSearch()
    await lookedUp()
    expect(sent).toEqual([["docs_searched", { query: "fees" }]])
  })
})
