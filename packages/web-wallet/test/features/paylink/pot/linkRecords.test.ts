// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  forgetLink,
  hideLink,
  LINK_RECORDS_KEY,
  listLinkRecords,
  rememberLink,
  type DraftStorage,
} from "../../../../src/features/paylink/linkRecords"

function fakeStorage(): DraftStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

describe("linkRecords", () => {
  it("lists newest first and round-trips fields", () => {
    const s = fakeStorage()
    rememberLink(s, { fragment: "a", flavor: "direct", role: "created", detail: "$5" }, 1000)
    rememberLink(s, { fragment: "b", flavor: "split", role: "opened", detail: "3 members" }, 2000)
    const records = listLinkRecords(s)
    expect(records.map((r) => r.fragment)).toEqual(["b", "a"])
    expect(records[1]).toEqual({
      fragment: "a",
      flavor: "direct",
      role: "created",
      detail: "$5",
      createdAt: 1000,
    })
  })

  it("dedupes by fragment, keeping createdAt and never demoting created to opened", () => {
    const s = fakeStorage()
    rememberLink(s, { fragment: "a", flavor: "split", role: "created", detail: "3 members" }, 1000)
    rememberLink(s, { fragment: "a", flavor: "split", role: "opened", detail: "4 members" }, 2000)
    const records = listLinkRecords(s)
    expect(records).toHaveLength(1)
    expect(records[0]!.role).toBe("created")
    expect(records[0]!.createdAt).toBe(1000)
    expect(records[0]!.detail).toBe("4 members")
  })

  it("promotes opened to created when the creator revisits their own link", () => {
    const s = fakeStorage()
    rememberLink(s, { fragment: "a", flavor: "direct", role: "opened", detail: "$5" }, 1000)
    rememberLink(s, { fragment: "a", flavor: "direct", role: "created", detail: "$5" }, 2000)
    expect(listLinkRecords(s)[0]!.role).toBe("created")
  })

  it("forgets a record", () => {
    const s = fakeStorage()
    rememberLink(s, { fragment: "a", flavor: "email", role: "created", detail: "$9" }, 1000)
    forgetLink(s, "a")
    expect(listLinkRecords(s)).toEqual([])
  })

  it("keeps a hidden record hidden when the link is opened again", () => {
    const s = fakeStorage()
    rememberLink(s, { fragment: "a", flavor: "split", role: "opened", detail: "3 members" }, 1000)
    hideLink(s, "a")
    rememberLink(s, { fragment: "a", flavor: "split", role: "opened", detail: "3 members" }, 2000)
    expect(listLinkRecords(s)).toEqual([expect.objectContaining({ fragment: "a", hidden: true })])
  })

  it("fails closed on malformed storage", () => {
    const s = fakeStorage()
    s.setItem(LINK_RECORDS_KEY, "not json")
    expect(listLinkRecords(s)).toEqual([])
    s.setItem(LINK_RECORDS_KEY, JSON.stringify([{ fragment: "" }, 7, null]))
    expect(listLinkRecords(s)).toEqual([])
  })

  it("caps the list at 200 records, dropping the oldest", () => {
    const s = fakeStorage()
    for (let i = 0; i < 205; i++) {
      rememberLink(s, { fragment: `f${i}`, flavor: "direct", role: "opened", detail: "$1" }, i)
    }
    const records = listLinkRecords(s)
    expect(records).toHaveLength(200)
    expect(records[0]!.fragment).toBe("f204")
    expect(records.at(-1)!.fragment).toBe("f5")
  })
})
