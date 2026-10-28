import { describe, expect, it } from "vitest"
import { ELIGIBILITY_ROOT } from "@obsidion/core/constants"
import { pastUserLeaves, pastUserList, pastUserRoot } from "../../src/eligibility/leaves.js"

describe("past-user tree", () => {
  it("derives the pinned root from the served leaves, and a different one with extra addresses", async () => {
    const list = new URL("../../data/eligibility/zkmoney-addresses.txt", import.meta.url)
    expect(await pastUserRoot(await pastUserLeaves(await pastUserList(list)))).toBe(
      ELIGIBILITY_ROOT,
    )
    const extended = await pastUserList(list, ["0x2823C4EFef492EAD4CF896cC57281DfB9b2352CE"])
    expect(await pastUserRoot(await pastUserLeaves(extended))).not.toBe(ELIGIBILITY_ROOT)
  }, 240_000)
})
