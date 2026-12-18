/**
 * The rules of the Standard/Faster choice: the speed it opens on, a refused Faster, the tip and
 * what a review shows.
 */
import { describe, expect, it } from "vitest"
import type { FasterWithdrawal } from "@obsidion/front-core/headless"
import {
  FASTER_DEFAULT_MAX_TIP,
  opensOnFaster,
  selectFasterBlocked,
  selectSpeedShown,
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

describe("selectSpeedShown", () => {
  const timed = { ...offer(5n), standardEtaSeconds: 2_700, tippedEtaSeconds: 600 }
  const eta = { standardSeconds: 3_000 } as Parameters<typeof selectSpeedShown>[0]["eta"]

  it.each<[string, Parameters<typeof selectSpeedShown>, boolean, number | undefined]>([
    [
      "a tipped burn as fast, at the offer's tipped ETA",
      [{ offer: timed, settled: false, eta }, 5n],
      true,
      600,
    ],
    ["a settled offer as fast, with no tip", [{ offer: timed, settled: true, eta }, 0n], true, 600],
    [
      "Standard at the offer's own standard ETA",
      [{ offer: timed, settled: false, eta }, 0n],
      false,
      2_700,
    ],
    [
      "Standard with no offer at the quote's standard ETA",
      [{ settled: false, eta }, 0n],
      false,
      3_000,
    ],
    ["no ETA before any quote", [{ settled: false }, 0n], false, undefined],
  ])("shows %s", (_, args, fast, etaSeconds) => {
    expect(selectSpeedShown(...args)).toEqual({ fast, etaSeconds })
  })
})
