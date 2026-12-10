import assert from "node:assert/strict"
import { test } from "node:test"
import { foldTag, tagPickable, tagVerdict } from "../../../src/logic/signUp/tagPick.ts"

test("folds what is typed into a bare tag", () => {
  assert.equal(foldTag("  @Ada "), "ada")
  assert.equal(foldTag(""), "")
})

test("places the tag step by what is typed, the drawn tag and the page's last check", () => {
  const cases: [Parameters<typeof tagVerdict>[0], ReturnType<typeof tagVerdict>][] = [
    [{ typed: "" }, "drawing"],
    [{ typed: "", drawn: "brave-otter" }, "empty"],
    [{ typed: "", drawn: null }, "empty"],
    [{ typed: "brave-otter", drawn: "brave-otter" }, "drawn"],
    [{ typed: "@Brave-Otter", drawn: "brave-otter" }, "drawn"],
    [{ typed: "ada", drawn: "brave-otter" }, "checking"],
    [
      { typed: "ada", drawn: "brave-otter", check: { tag: "leo", status: "available" } },
      "checking",
    ],
    [
      { typed: "ada", drawn: "brave-otter", check: { tag: "ada", status: "available" } },
      "available",
    ],
    [{ typed: "ada", drawn: null, check: { tag: "ada", status: "taken" } }, "taken"],
  ]
  for (const [pick, verdict] of cases) assert.equal(tagVerdict(pick), verdict, JSON.stringify(pick))
})

test("goes on only with the drawn tag or a free one", () => {
  assert.deepEqual(
    (
      [
        "drawing",
        "empty",
        "drawn",
        "checking",
        "available",
        "taken",
        "blocked",
        "invalid",
        "unknown",
      ] as const
    ).filter(tagPickable),
    ["drawn", "available"],
  )
})
