/** The rules of the Standard/Faster choice: the speed it opens on, a refused Faster and the tip. */
import { describe, expect, it } from "vitest"
import type { FasterWithdrawal } from "@obsidion/front-core/headless"
import {
  FASTER_DEFAULT_MAX_TIP,
  opensOnFaster,
  selectFasterBlocked,
  selectSpeedTip,
} from "../../src/withdraw/speedChoice"

const offer = (proverTip: bigint, measured = true) => ({ proverTip, measured } as FasterWithdrawal)

describe("opensOnFaster", () => {
  it("opens on a measured tip of at most 2 DAI and 10% of the amount", () => {
    expect(opensOnFaster(offer(FASTER_DEFAULT_MAX_TIP), FASTER_DEFAULT_MAX_TIP * 10n)).toBe(true)
  })

  it.each([
    ["a tip over 2 DAI", offer(FASTER_DEFAULT_MAX_TIP + 1n), FASTER_DEFAULT_MAX_TIP * 100n],
    ["a tip over 10% of the amount", offer(10n), 99n],
    ["latencies that are not measured", offer(1n, false), 100n],
  ])("opens on Standard for %s", (_, o, amount) => {
    expect(opensOnFaster(o, amount)).toBe(false)
  })
})

describe("selectFasterBlocked", () => {
  it("refuses Faster the flow cannot afford", () => {
    expect(selectFasterBlocked(offer(5n), false, false, false)).toBe(true)
  })

  it.each<[string, FasterWithdrawal | undefined, boolean, boolean, boolean | undefined]>([
    ["without an offer", undefined, false, false, false],
    ["when no tip would help", offer(5n), true, false, false],
    ["on an offer a planned burn holds", offer(5n), false, true, false],
    ["while affordability is unknown", offer(5n), false, false, undefined],
    ["when the flow can afford it", offer(5n), false, false, true],
  ])("refuses nothing %s", (_, o, settled, held, covers) => {
    expect(selectFasterBlocked(o, settled, held, covers)).toBe(false)
  })
})

describe("selectSpeedTip", () => {
  it("burns the offer's tip on Faster", () => {
    expect(selectSpeedTip("faster", offer(5n), false)).toBe(5n)
  })

  it.each<[string, Parameters<typeof selectSpeedTip>]>([
    ["on Standard", ["standard", offer(5n), false]],
    ["without an offer", ["faster", undefined, false]],
    ["when no tip would help", ["faster", offer(5n), true]],
    ["when Faster is refused", ["faster", offer(5n), false, true]],
  ])("burns none %s", (_, args) => {
    expect(selectSpeedTip(...args)).toBe(0n)
  })
})
