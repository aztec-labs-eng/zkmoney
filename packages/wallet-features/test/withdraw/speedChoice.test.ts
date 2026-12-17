/** The rules of the Standard/Faster choice: the speed it opens on, a refused Faster and the tip. */
import { describe, expect, it } from "vitest"
import type { FasterWithdrawal } from "@obsidion/front-core/headless"
import {
  coversFastTip,
  FASTER_DEFAULT_MAX_TIP,
  opensOnFaster,
  selectFasterBlocked,
  selectSpeedTip,
  selectWithdrawalSpeed,
  type SpeedOfferSnapshot,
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

describe("coversFastTip", () => {
  it.each<[string, Parameters<typeof coversFastTip>, boolean | undefined]>([
    ["covers a bridge amount above its own fee and the tip", [false, 11n, 5n, 5n], true],
    ["refuses a bridge amount at its own fee and the tip", [false, 10n, 5n, 5n], false],
    ["refuses nothing on Ethereum, whose fee holds the tip", [true, 1n, 5n, 5n], undefined],
    ["refuses nothing before the amount is typed", [false, undefined, 5n, 5n], undefined],
    ["refuses nothing before the fee is quoted", [false, 1n, undefined, 5n], undefined],
    ["refuses nothing without an offer", [false, 1n, 5n, undefined], undefined],
  ])("%s", (_, args, covers) => {
    expect(coversFastTip(...args)).toBe(covers)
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

describe("selectWithdrawalSpeed", () => {
  const baseFee = 50_000n
  const tip = 500_000n
  const live: SpeedOfferSnapshot = {
    loading: false,
    standardEtaSeconds: 2_400,
    faster: { proverTip: tip, etaSeconds: 180, settled: false },
  }

  it("suppresses totalFeeAtomic while the first speed quote is loading", () => {
    expect(selectWithdrawalSpeed(undefined, undefined, true, baseFee)).toEqual({
      loading: true,
      selected: undefined,
      settled: false,
      blocked: false,
      proverTip: 0n,
      totalFeeAtomic: undefined,
      standardEtaSeconds: undefined,
    })
    expect(
      selectWithdrawalSpeed({ loading: true, standardEtaSeconds: 2_400 }, undefined, true, baseFee),
    ).toMatchObject({ loading: true, selected: undefined, totalFeeAtomic: undefined })
  })

  it("falls back to Standard when no fast offer stands", () => {
    expect(
      selectWithdrawalSpeed({ loading: false, standardEtaSeconds: 2_400 }, "faster", true, baseFee),
    ).toEqual({
      loading: false,
      selected: "standard",
      settled: false,
      blocked: false,
      proverTip: 0n,
      totalFeeAtomic: baseFee,
      standardEtaSeconds: 2_400,
    })
  })

  it("selects Fast with zero tip when the offer is already settled", () => {
    const settled: SpeedOfferSnapshot = {
      loading: false,
      standardEtaSeconds: 200,
      faster: { proverTip: tip, etaSeconds: 180, settled: true },
    }
    expect(selectWithdrawalSpeed(settled, "standard", false, baseFee)).toEqual({
      loading: false,
      selected: "faster",
      settled: true,
      blocked: false,
      proverTip: 0n,
      totalFeeAtomic: baseFee,
      standardEtaSeconds: 200,
      faster: settled.faster,
    })
  })

  it("opens on Fast when offered and affordable, adding proverTip to totalFeeAtomic", () => {
    expect(selectWithdrawalSpeed(live, undefined, true, baseFee)).toEqual({
      loading: false,
      selected: "faster",
      settled: false,
      blocked: false,
      proverTip: tip,
      totalFeeAtomic: baseFee + tip,
      standardEtaSeconds: 2_400,
      faster: live.faster,
    })
  })

  it("drops proverTip when the user picks Standard", () => {
    expect(selectWithdrawalSpeed(live, "standard", true, baseFee)).toEqual({
      loading: false,
      selected: "standard",
      settled: false,
      blocked: false,
      proverTip: 0n,
      totalFeeAtomic: baseFee,
      standardEtaSeconds: 2_400,
      faster: live.faster,
    })
  })

  it("does not block Fast while covers or baseFee is unknown", () => {
    expect(selectWithdrawalSpeed(live, undefined, undefined, undefined)).toEqual({
      loading: false,
      selected: "faster",
      settled: false,
      blocked: false,
      proverTip: tip,
      totalFeeAtomic: undefined,
      standardEtaSeconds: 2_400,
      faster: live.faster,
    })
  })

  it("blocks Fast and falls back to Standard when covers is false", () => {
    expect(selectWithdrawalSpeed(live, "faster", false, baseFee)).toEqual({
      loading: false,
      selected: "standard",
      settled: false,
      blocked: true,
      proverTip: 0n,
      totalFeeAtomic: baseFee,
      standardEtaSeconds: 2_400,
      faster: live.faster,
    })
  })
})
