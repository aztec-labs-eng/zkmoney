import { describe, expect, it } from "vitest"
import { classifyLink } from "../src/app/links"

describe("classifyLink", () => {
  it.each([
    ["https://wallet.zk.money/link#AAAA", "paylink"],
    ["https://wallet.zk.money/p#AAAA", "paylink"],
    ["https://zk.money/p#AAAA", "paylink"],
    ["https://wallet.staging.zk.money/link#AAAA", "paylink"],
    ["https://wallet.zk.money/request#AAAA", "request"],
    ["https://wallet.zk.money/r#AAAA", "request"],
    ["https://staging.zk.money/r#AAAA", "request"],
    ["https://zk.money/pay/ada", "request"],
    ["https://wallet.zk.money/pay/Ada#AAAA", "request"],
    ["https://wallet.zk.money/connect#AAAA", "connect"],
    ["https://zk.money/connect#AAAA", "connect"],
    ["https://zk.money/p?utm_source=messages#AAAA", "paylink"],
  ])("reads %s as a %s link", (url, kind) => {
    expect(classifyLink(url)).toEqual({ kind })
  })

  it.each([
    ["a custom scheme", "zkmoney://p#AAAA"],
    ["plain http", "http://zk.money/p#AAAA"],
    ["another domain", "https://zk.money.example.com/p#AAAA"],
    ["a lookalike domain", "https://notzk.money/p#AAAA"],
    ["a page with no code", "https://zk.money/p"],
    ["a page the wallet does not link to", "https://zk.money/claim#AAAA"],
    ["text that is not a URL", "zk.money/p#AAAA"],
  ])("refuses %s", (_, url) => {
    expect(classifyLink(url)).toEqual({ kind: "unknown" })
  })
})
