import { describe, expect, it } from "vitest"
import { fmt } from "../../src/fmt"
import { requestMeta, requestersSummary } from "../../src/requests/nonContactView"
import copy from "../../src/requests/nonContactView.copy"

describe("requestersSummary", () => {
  const from = (...tags: string[]) => tags.map((contactTag) => ({ contactTag }))

  it("names one or two requesters, then counts the rest", () => {
    expect(requestersSummary(from("mina"))).toBe(
      fmt(copy.oneRequester, { first: "@mina.zk.money" }),
    )
    expect(requestersSummary(from("mina", "paul"))).toBe(
      fmt(copy.twoRequesters, { first: "@mina.zk.money", second: "@paul.zk.money" }),
    )
    expect(requestersSummary(from("mina", "paul", "jj", "kai"))).toBe(
      fmt(copy.moreRequesters, { first: "@mina.zk.money", second: "@paul.zk.money", more: 2 }),
    )
  })

  it("counts people, not requests", () => {
    expect(requestersSummary(from("mina", "mina", "paul"))).toBe(
      fmt(copy.twoRequesters, { first: "@mina.zk.money", second: "@paul.zk.money" }),
    )
  })
})

describe("requestMeta", () => {
  it("shows the note, or says there is none", () => {
    expect(requestMeta({ note: "Dinner split" }, "2h ago")).toBe(
      fmt(copy.meta, { note: "Dinner split", ago: "2h ago" }),
    )
    expect(requestMeta({ note: "  " }, "3d ago")).toBe(
      fmt(copy.meta, { note: copy.noNote, ago: "3d ago" }),
    )
  })
})
