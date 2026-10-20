import { describe, expect, it } from "vitest"
import {
  aboutLimitsView,
  type AboutLimitsFacts,
  type ProductLimitFacts,
  type SponsorshipFacts,
} from "../src/features/limits/aboutLimitsView"
import * as copy from "../src/features/limits/limitsCopy"

const product: ProductLimitFacts = {
  deposit: { maximumUsd: "2500" },
  withdrawal: { maximumUsd: "2500" },
  send: { maximumUsd: "2500" },
}

const view = (facts: Partial<AboutLimitsFacts>) =>
  aboutLimitsView({
    product,
    sponsorship: { state: "available", uses: 3, renews: true, refillPeriodSeconds: 86_400 },
    ...facts,
  })

const row = (section: { rows: { label: string; value: string }[] }, label: string) =>
  section.rows.find((r) => r.label === label)?.value

const SPONSORSHIP_STATES: SponsorshipFacts[] = [
  { state: "loading" },
  { state: "unavailable" },
  { state: "unsupported" },
  { state: "no-account" },
  { state: "not-subscribed", maxTx: 100, renews: true, refillPeriodSeconds: 86_400 },
  { state: "not-subscribed", maxTx: 1, renews: false },
  { state: "available", uses: 1, renews: true, refillPeriodSeconds: 86_400 },
  { state: "available", uses: 1, renews: false },
  { state: "available", uses: 1 },
  { state: "available", uses: 1, maxTx: 100, renews: true, refillPeriodSeconds: 86_400 },
  { state: "renewal-unknown", maxTx: 100, refillPeriodSeconds: 86_400 },
  { state: "renewal-unknown", maxTx: 100 },
  { state: "spent" },
]

describe("aboutLimitsView per-transaction maximum", () => {
  it("states each supplied maximum and the fees inside it", () => {
    const { operation } = view({})
    expect(operation.state).toBe("known")
    expect(row(operation, copy.LIMIT_ROW.send)).toBe("$2,500")
    expect(row(operation, copy.LIMIT_ROW.deposit)).toBe("$2,500")
    expect(row(operation, copy.LIMIT_ROW.withdrawal)).toBe("$2,500")
    expect(operation.notes).toContain(copy.LIMIT_FEES_NOTE)
  })

  it("keeps a missing or malformed maximum unknown instead of inventing one", () => {
    const partial = view({ product: { deposit: product.deposit } }).operation
    expect(partial.state).toBe("partial")
    expect(row(partial, copy.LIMIT_ROW.withdrawal)).toBe(copy.UNAVAILABLE)
    expect(partial.notes).toContain(copy.LIMIT_FEES_NOTE)

    const malformed = view({
      product: { deposit: { maximumUsd: "2,500" } },
    })
    expect(malformed.operation.state).toBe("unknown")
    expect(row(malformed.operation, copy.LIMIT_ROW.deposit)).toBe(copy.UNAVAILABLE)

    const none = view({ product: {} }).operation
    expect(none.state).toBe("unknown")
    expect(none.notes).toEqual([])
  })

  it("scopes the maximum to each transaction, not a day or a balance", () => {
    expect(view({}).operation.notes).toContain(copy.LIMIT_SPLIT_NOTE)
  })
})

describe("aboutLimitsView sponsorship allowance", () => {
  const sponsorship = (facts: SponsorshipFacts) => view({ sponsorship: facts }).sponsorship

  it("gives every allowance state its own status text", () => {
    // Variants of one state share its status text; the rows tell them apart.
    const variant = (s: SponsorshipFacts) =>
      (s.state === "available" && (s.renews !== true || s.maxTx !== undefined)) ||
      (s.state === "renewal-unknown" && !s.refillPeriodSeconds) ||
      (s.state === "not-subscribed" && s.maxTx === 1)
    const texts = SPONSORSHIP_STATES.filter((s) => !variant(s)).map(
      (s) => sponsorship(s).status?.text,
    )
    expect(new Set(texts).size).toBe(texts.length)
    expect(texts.every(Boolean)).toBe(true)
  })

  it("shows remaining uses, the configured allowance and its renewal period", () => {
    const available = sponsorship({
      state: "available",
      uses: 3,
      maxTx: 100,
      renews: true,
      refillPeriodSeconds: 86_400,
    })
    expect(available.status?.text).toBe(copy.usesLeft(3))
    expect(row(available, copy.SPONSORSHIP_ROW.allowance)).toBe("100")
    expect(row(available, copy.SPONSORSHIP_ROW.renews)).toBe(
      copy.renewsAfter("24 hours", "the last renewal"),
    )
    expect(available.notes).toContain(copy.RENEWAL_NOTE)
    expect(row(sponsorship({ state: "available", uses: 3 }), copy.SPONSORSHIP_ROW.renews)).toBe(
      copy.RENEWS_VALUE.unknown,
    )
  })

  it("splits the spent uses between your transactions and deposit addresses", () => {
    const usage = { yours: 4, depositAddresses: 2 }
    const available = sponsorship({ state: "available", uses: 4, maxTx: 10, usage })
    expect(row(available, copy.SPONSORSHIP_ROW.usedByYou)).toBe("4")
    expect(row(available, copy.SPONSORSHIP_ROW.usedByAddresses)).toBe("2")
    expect(
      row(
        sponsorship({ state: "renewal-unknown", maxTx: 6, usage }),
        copy.SPONSORSHIP_ROW.usedByAddresses,
      ),
    ).toBe("2")
    expect(
      row(sponsorship({ state: "available", uses: 4 }), copy.SPONSORSHIP_ROW.usedByYou),
    ).toBeUndefined()
  })

  it("says the first sponsored transaction opens the allowance", () => {
    const opening = sponsorship({
      state: "not-subscribed",
      maxTx: 100,
      renews: true,
      refillPeriodSeconds: 86_400,
    })
    expect(opening.status?.text).toBe(copy.SPONSORSHIP_STATUS.notSubscribed)
    expect(row(opening, copy.SPONSORSHIP_ROW.firstAllowance)).toBe("100")
    expect(row(opening, copy.SPONSORSHIP_ROW.renews)).toBe(
      copy.renewsAfter("24 hours", "it opened"),
    )
    expect(opening.notes).toContain(copy.firstAllowanceNote(100))
    expect(opening.notes).toContain(copy.RENEWAL_NOTE)

    const single = sponsorship({ state: "not-subscribed", maxTx: 1, renews: false })
    expect(single.notes).toContain(copy.firstAllowanceNote(1))
    expect(single.notes).toContain(copy.NO_RENEWAL_NOTE)
  })

  it("offers a retry only when the allowance read failed", () => {
    for (const facts of SPONSORSHIP_STATES) {
      expect(sponsorship(facts).canRetry).toBe(facts.state === "unavailable")
    }
  })

  it("says a stored zero that may renew is unknown, never used up", () => {
    const unknown = sponsorship({
      state: "renewal-unknown",
      maxTx: 100,
      refillPeriodSeconds: 86_400,
    })
    expect(unknown.state).toBe("renewal-unknown")
    expect(unknown.status?.text).toBe(copy.SPONSORSHIP_STATUS.renewalUnknown)
    expect(unknown.status?.icon).toBe("info-circle")
    expect(row(unknown, copy.SPONSORSHIP_ROW.allowance)).toBe("100")
    expect(row(unknown, copy.SPONSORSHIP_ROW.renews)).toBe(
      copy.renewsAfter("24 hours", "the last renewal"),
    )
    // The next eligible action is never held back.
    expect(unknown.notes).toContain(copy.RENEWAL_UNKNOWN_NOTE)
  })

  it("says none are left only for an allowance that never renews", () => {
    const spent = sponsorship({ state: "spent" })
    expect(spent.status?.text).toBe(copy.SPONSORSHIP_STATUS.spent)
    expect(row(spent, copy.SPONSORSHIP_ROW.renews)).toBe(copy.RENEWS_VALUE.no)
  })

  it("never describes a non-renewing allowance as renewing", () => {
    const nonRenewing: SponsorshipFacts[] = [
      { state: "spent" },
      { state: "available", uses: 1, renews: false },
      { state: "not-subscribed", maxTx: 1, renews: false },
    ]
    for (const facts of nonRenewing) {
      const { notes } = sponsorship(facts)
      expect(notes).toContain(copy.NO_RENEWAL_NOTE)
      expect(notes).not.toContain(copy.RENEWAL_NOTE)
    }
  })

  it("states the allowance scope with the allowance sheet's wording", () => {
    for (const facts of SPONSORSHIP_STATES) {
      expect(sponsorship(facts).notes[0]).toBe(copy.ALLOWANCE_SCOPE)
    }
  })
})
