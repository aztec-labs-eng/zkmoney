import { describe, expect, it, vi } from "vitest"
import { notUpgradedTags } from "../../../src/engine/contacts/notUpgradedTags"

/** A session whose Registry answers each tag with `answers[tag]`, rejecting on an Error. */
function session(answers: Record<string, unknown>, updateL2Address = vi.fn(async () => {})) {
  const tagResolution = (tag: string) => ({
    read: async () => {
      const answer = answers[tag]
      if (answer instanceof Error) throw answer
      return answer
    },
  })
  return {
    session: { page: { chain: { tagResolution } }, contacts: { updateL2Address } } as never,
    updateL2Address,
  }
}

describe("notUpgradedTags", () => {
  it("names the tags still on a retired rollup", async () => {
    const { session: open } = session({
      alice: { status: "staleRollup" },
      bob: { status: "notFound" },
    })
    expect(await notUpgradedTags(open, ["alice", "bob"])).toEqual(["alice"])
  })

  it("gives a tag that resolves its new address in the book", async () => {
    const { session: open, updateL2Address } = session({
      alice: { status: "resolved", l2Address: "0x01" },
    })
    expect(await notUpgradedTags(open, ["alice"])).toEqual([])
    expect(updateL2Address).toHaveBeenCalledWith("alice", "0x01")
  })

  it("reads a failed lookup or a failed book write as upgraded", async () => {
    const { session: open } = session(
      { alice: new Error("offline"), bob: { status: "resolved", l2Address: "0x02" } },
      vi.fn(async () => {
        throw new Error("book closed")
      }),
    )
    expect(await notUpgradedTags(open, ["alice", "bob"])).toEqual([])
  })
})
