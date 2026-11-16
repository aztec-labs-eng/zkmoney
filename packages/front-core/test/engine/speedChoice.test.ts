// @vitest-environment node
/**
 * The Standard/Faster choice. It opens on Faster only for a measured tip of at most 2 DAI and 10% of
 * the amount, decided once per open flow. A tip that saves under a minute is settled: Faster shows as
 * chosen and the burn carries none. A tip the flow cannot cover blocks Faster; a held offer stands.
 */
import { describe, expect, it } from "vitest"
import type { FasterWithdrawal } from "../../src/engine/fasterOffers"
import { openingSpeed, speedTerms } from "../../src/engine/speedChoice"

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const TIP = dai(0.5)
/** An amount the tip is exactly 10% of. */
const AMOUNT = dai(5)
const OFFER: FasterWithdrawal = {
  proverTip: TIP,
  standardEtaSeconds: 2_700,
  tippedEtaSeconds: 900,
  worstSpeedupSeconds: 1_800,
  measured: true,
}

describe("openingSpeed", () => {
  it.each([
    ["Faster for a measured tip of 10% of the amount", OFFER, AMOUNT, "faster"],
    [
      "Faster at a 2 DAI tip that is 10% of the amount",
      { ...OFFER, proverTip: dai(2) },
      dai(20),
      "faster",
    ],
    [
      "Standard when the tip is over 2 DAI",
      { ...OFFER, proverTip: dai(2.01) },
      dai(100),
      "standard",
    ],
    ["Standard when the tip is over 10% of the amount", OFFER, AMOUNT - 1n, "standard"],
    [
      "Standard when the latencies are not measured",
      { ...OFFER, measured: false },
      AMOUNT,
      "standard",
    ],
  ] as const)("opens on %s", (_, offer, amount, speed) => {
    expect(openingSpeed(undefined, { active: true, offer, amount })).toBe(speed)
  })

  it("keeps the opening choice when a re-quote crosses the limit", () => {
    const over = { ...OFFER, proverTip: dai(3) }
    expect(openingSpeed("faster", { active: true, offer: over, amount: AMOUNT })).toBe("faster")
  })

  it("waits for a settled offer and an amount, and clears once the flow closes", () => {
    expect(openingSpeed(undefined, { active: true, amount: AMOUNT })).toBeUndefined()
    expect(openingSpeed(undefined, { active: true, offer: OFFER })).toBeUndefined()
    expect(openingSpeed("faster", { active: false, offer: OFFER, amount: AMOUNT })).toBeUndefined()
  })
})

describe("speedTerms", () => {
  const SLOW = { ...OFFER, worstSpeedupSeconds: 59 }

  it.each([
    [
      "Faster burns the tip it can cover",
      { speed: "faster", offer: OFFER, covers: true },
      { settled: false, blocked: false, pricedTip: TIP, proverTip: TIP },
    ],
    [
      "Faster waits on an unknown cover without blocking",
      { speed: "faster", offer: OFFER },
      { settled: false, blocked: false, pricedTip: TIP, proverTip: TIP },
    ],
    [
      "Standard carries no tip",
      { speed: "standard", offer: OFFER, covers: true },
      { settled: false, blocked: false, pricedTip: 0n, proverTip: 0n },
    ],
    [
      "a tip the flow cannot cover blocks Faster",
      { speed: "faster", offer: OFFER, covers: false },
      { settled: false, blocked: true, pricedTip: TIP, proverTip: 0n },
    ],
    [
      "a tip that saves under a minute is settled",
      { speed: "faster", offer: SLOW, covers: false },
      { settled: true, blocked: false, pricedTip: 0n, proverTip: 0n },
    ],
    [
      "a held offer stands whatever it saves or costs",
      { speed: "faster", offer: SLOW, held: true, covers: false },
      { settled: false, blocked: false, pricedTip: TIP, proverTip: TIP },
    ],
    [
      "no offer carries no tip",
      { speed: "faster" },
      { settled: false, blocked: false, pricedTip: 0n, proverTip: 0n },
    ],
  ] as const)("%s", (_, choice, terms) => {
    expect(speedTerms(choice)).toEqual(terms)
  })
})
