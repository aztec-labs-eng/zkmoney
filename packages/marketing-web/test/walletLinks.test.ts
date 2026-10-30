import { describe, expect, it } from "vitest"
import { walletHref } from "../src/walletLinks"

const WALLET = "https://wallet.zk.money/"

describe("walletHref", () => {
  it("carries the page's utm tags and no ref", () => {
    expect(walletHref(WALLET, "?utm_source=x-post&utm_campaign=launch&other=1", "https://t.co/")).toBe(
      `${WALLET}?utm_source=x-post&utm_campaign=launch`,
    )
  })

  it("carries the referrer's host as ref without a utm_source", () => {
    expect(walletHref(WALLET, "", "https://t.co/abc")).toBe(`${WALLET}?ref=t.co`)
    expect(walletHref(WALLET, "?utm_medium=post", "https://www.reddit.com/r/x")).toBe(
      `${WALLET}?utm_medium=post&ref=www.reddit.com`,
    )
  })

  it("leaves a direct visit's link bare", () => {
    expect(walletHref("https://wallet.zk.money", "", "")).toBe(WALLET)
  })

  it("leaves other hosts alone", () => {
    const docs = "https://docs.zk.money/docs"
    expect(walletHref(docs, "?utm_source=x-post", "https://t.co/")).toBe(docs)
  })
})
