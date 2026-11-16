// @vitest-environment node
import { describe, expect, it } from "vitest"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { tagRefusal } from "../../src/core/registration/tagRefusal"

describe("tagRefusal", () => {
  it.each([
    ["alice", undefined],
    [" @Alice.zk.money ", undefined],
    ["_alice-1", undefined],
    ["", "empty"],
    ["@.zk.money", "empty"],
    ["a".repeat(MAX_TAG_LENGTH + 1), "tooLong"],
    ["al!ce", "characters"],
    ["-alice", "edgeHyphen"],
    ["alice-", "edgeHyphen"],
    ["al_ice", "innerUnderscore"],
    ["ab--cd", "doubleHyphen"],
  ])("names the first rule %j breaks, if any: %s", (typed, refusal) => {
    expect(tagRefusal(typed)).toBe(refusal)
  })
})
