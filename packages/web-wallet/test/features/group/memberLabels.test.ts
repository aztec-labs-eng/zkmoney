import { describe, expect, it } from "vitest"
import { resolveMemberLabels } from "../../../src/features/paylink/memberLabels"

const A = "0x" + "aa".repeat(32)
const B = "0x" + "bb".repeat(32)
const C = "0x" + "cc".repeat(32)
const addr = (s: string) => ({ toString: () => s } as never)

describe("resolveMemberLabels", () => {
  const params = { members: [addr(A), addr(B), addr(C)], memberTags: ["alice", "bob", "carol"] }

  it("prefers the contact book, then the fragment tag, then a short address; own slot is You", () => {
    const labels = resolveMemberLabels(
      { members: [addr(A), addr(B), addr(C)], memberTags: undefined },
      [{ tag: "bobby", name: "Bob Smith", address: B.toUpperCase(), addressKind: "aztec-l2" }],
      A,
    )
    expect(labels.map((l) => l.label)).toEqual(["You", "Bob Smith @bobby", "0xcccc…cccc"])
    expect(labels.map((l) => l.tag)).toEqual([null, "bobby", null])
    expect(labels[0]!.isYou).toBe(true)
  })

  it("falls back to fragment tags when a member is not a contact", () => {
    const labels = resolveMemberLabels(params, [], C)
    expect(labels.map((l) => l.label)).toEqual(["@alice", "@bob", "You"])
  })

  it("collapses a contact whose name is just the tag, and ignores L1 or untagged contacts", () => {
    const labels = resolveMemberLabels(
      params,
      [
        { tag: "alice", name: "alice", address: A, addressKind: "aztec-l2" },
        { tag: "notbob", name: "L1 Bob", address: B, addressKind: "ethereum-l1" },
        { name: "No tag", address: C },
      ],
      "0x" + "99".repeat(32),
    )
    expect(labels.map((l) => l.label)).toEqual(["@alice", "@bob", "@carol"])
  })

  it("ignores fragment tags that do not line up with the roster", () => {
    const labels = resolveMemberLabels({ members: [addr(A), addr(B)], memberTags: ["x"] }, [], "")
    expect(labels.map((l) => l.label)).toEqual(["0xaaaa…aaaa", "0xbbbb…bbbb"])
  })
})
