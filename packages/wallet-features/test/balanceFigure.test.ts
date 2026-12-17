// @vitest-environment node
/** How far a balance figure can be trusted, and a sum of figures. */
import { describe, expect, it } from "vitest"
import { selectFigure, sumFigures } from "../src/balanceFigure"

describe("selectFigure", () => {
  it.each([
    ["unknown while unread", undefined, false, true, { state: "unknown", value: undefined }],
    ["unknown at a zero found while syncing", 0n, true, true, { state: "unknown" }],
    ["provisional above zero while syncing", 5n, true, true, { state: "provisional", value: 5n }],
    ["provisional from the cache", 0n, false, false, { state: "provisional", value: 0n }],
    ["final once read after the sync", 0n, false, true, { state: "final", value: 0n }],
  ] as const)("is %s", (_, value, syncing, readThisSession, expected) => {
    expect(selectFigure(value, { syncing, readThisSession })).toMatchObject(expected)
  })
})

describe("sumFigures", () => {
  const final = (value: bigint) => ({ value, state: "final" as const })
  it("is unknown while any part is", () => {
    expect(sumFigures([final(1n), { value: undefined, state: "unknown" }]).state).toBe("unknown")
  })
  it("is provisional while any part is", () => {
    expect(sumFigures([final(1n), { value: 2n, state: "provisional" }])).toEqual({
      value: 3n,
      state: "provisional",
    })
  })
  it("is final once every part is", () => {
    expect(sumFigures([final(1n), final(2n)])).toEqual(final(3n))
  })
  const syncing = { syncing: true, readThisSession: true }
  it("counts a part the sync has found nothing in yet as zero, and is provisional", () => {
    expect(sumFigures([final(5n), selectFigure(0n, syncing)])).toEqual({
      value: 5n,
      state: "provisional",
    })
  })
  it("is unknown while the sync has found nothing in every part", () => {
    expect(sumFigures([selectFigure(0n, syncing), selectFigure(0n, syncing)]).state).toBe("unknown")
  })
})
