// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import {
  REGISTRATION_ASK_DEPOSIT_TOTAL as ASKS,
  REGISTRATION_SCHEDULE_DEFAULTS,
} from "@obsidion/core/constants"
import {
  floorExceedsAsk,
  quotedRegistrationKind,
  registrationOffer,
  registrationQuote,
  scheduleForRecord,
  signedSchedule,
  termsUnpriced,
  wireTermsFundTicket,
} from "../../src/core/registration/registrationAsk"

const PAID_ASK = ASKS.standard
const RANDOM_ASK = ASKS.earned_tag
const RANDOM = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag
/** DAI to the cent, in base units. */
const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n

describe("an unpriced quote prices nothing", () => {
  it("all-zero signed terms are a claim server with no schedule, not a free tag", () => {
    const zero = { fee: "0", minDeposit: "0" }
    expect(termsUnpriced(zero)).toBe(true)
    expect(signedSchedule(zero)).toBeUndefined()
  })

  it("a zero fee over a real minimum is still a priced quote", () => {
    const zeroFee = { fee: "0", minDeposit: String(5n * 10n ** 18n) }
    expect(termsUnpriced(zeroFee)).toBe(false)
    expect(signedSchedule(zeroFee)).toEqual({ min: 5n * 10n ** 18n, fee: 0n })
  })

  it("terms carrying no schedule at all fall through without claiming to be unpriced", () => {
    expect(termsUnpriced({})).toBe(false)
    expect(signedSchedule({})).toBeUndefined()
  })
})

describe("the schedule that prices one registration", () => {
  const signed = { fee: "5", minDeposit: "10" }

  it("prefers the signed schedule over the deployment's", () => {
    expect(scheduleForRecord(signed, { min: 2n, fee: 9n }, undefined)).toEqual({
      min: 10n,
      fee: 5n,
    })
  })

  it("prices nothing off a signed schedule that names another fee", () => {
    // A signed minimum paired with the committed fee would be a schedule nobody signed.
    expect(scheduleForRecord(signed, undefined, 9n)).toBeUndefined()
  })

  it("prices nothing off a deployment schedule that names another fee", () => {
    expect(scheduleForRecord(null, { min: 2n, fee: 9n }, 5n)).toBeUndefined()
  })

  it("takes either schedule when it names the committed fee", () => {
    expect(scheduleForRecord(signed, undefined, 5n)).toEqual({ min: 10n, fee: 5n })
    expect(scheduleForRecord(null, { min: 2n, fee: 9n }, 9n)).toEqual({ min: 2n, fee: 9n })
  })
})

describe("what funds a registration", () => {
  it("the wire ticket flag, not a reduced flag or a low fee, makes terms a paylink can pay", () => {
    const sweep = { fee: String(5n * 10n ** 17n), minDeposit: "0" }
    expect(wireTermsFundTicket({ ...sweep, ticket: true })).toBe(true)
    expect(wireTermsFundTicket({ ...sweep, ticket: true, reduced: true })).toBe(true)
    // Reduced alone is an earned tag: its deposit is asked for, never burned from a link.
    expect(wireTermsFundTicket({ ...sweep, reduced: true })).toBe(false)
    expect(wireTermsFundTicket(sweep)).toBe(false)
    // A ticket that prices no sweep, or nothing at all, cannot be paid by a burn.
    expect(
      wireTermsFundTicket({ fee: "0", minDeposit: String(5n * 10n ** 18n), ticket: true }),
    ).toBe(false)
    expect(wireTermsFundTicket({ fee: "0", minDeposit: "0", ticket: true })).toBe(false)
    expect(wireTermsFundTicket(undefined)).toBe(false)
  })

  it("the stored ticket binding decides the funding before the reduced flag does", () => {
    const stored = { fee: String(5n * 10n ** 17n), minDeposit: "0", feeWaived: true }
    expect(registrationOffer(stored)).toEqual({ kind: "earned_tag", funding: "external_deposit" })
    expect(registrationOffer({ ...stored, feeWaived: false })).toEqual({
      kind: "standard",
      funding: "external_deposit",
    })
    const bound = { ...stored, paylinkFunded: true, paylinkId: "id:link" }
    expect(registrationOffer(bound)).toEqual({
      kind: "golden_ticket",
      funding: "paylink",
      paylinkId: "id:link",
      blocked: false,
    })
    expect(registrationOffer({ ...bound, paylinkBlocked: true })).toMatchObject({
      funding: "paylink",
      blocked: true,
    })
    // A funded flag without the link's identity names no link to continue with.
    expect(registrationOffer({ ...stored, paylinkFunded: true }).funding).toBe("external_deposit")
    // An unpriced quote cannot waive a fee it never priced.
    expect(registrationOffer({ fee: "0", minDeposit: "0", feeWaived: true }).kind).toBe("standard")
  })
})

describe("what to ask for and what the chain takes are two figures", () => {
  // The default schedules: each floor is its fee plus its minimum.
  const earned = RANDOM
  // An earned schedule whose floor is over the earned ask.
  const overAsk = { min: RANDOM_ASK, fee: RANDOM.fee }

  it.each([["before any schedule is known, with no split", undefined, undefined, undefined]])(
    "asks the constant standard total %s",
    (_, schedule, fee, floor) => {
      expect(registrationQuote(schedule, "standard", ASKS)).toEqual({ total: PAID_ASK, fee, floor })
    },
  )

  it("asks the earned total for an earned schedule, with headroom over its floor", () => {
    const quote = registrationQuote(earned, "earned_tag", ASKS)
    expect(quote.total).toBe(RANDOM_ASK)
    expect(quote.floor).toBe(earned.fee + earned.min)
    expect(registrationQuote(undefined, "earned_tag", ASKS).total).toBe(RANDOM_ASK)
  })

  it("asks the figures it is given, and judges a floor against them", () => {
    const asks = { standard: dai(30), earned_tag: dai(0.6) }
    expect(registrationQuote(undefined, "standard", asks).total).toBe(dai(30))
    expect(registrationQuote(undefined, "earned_tag", asks).total).toBe(dai(0.6))
    expect(floorExceedsAsk(earned, "earned_tag", asks)).toBe(true)
    expect(quotedRegistrationKind(true, earned, asks)).toBe("standard")
  })

  it("reads a signed earned floor under the ask as quotable, and one over it as not", () => {
    expect(floorExceedsAsk(earned, "earned_tag", ASKS)).toBe(false)
    expect(floorExceedsAsk(overAsk, "earned_tag", ASKS)).toBe(true)
    // The standard ask leaves the same schedule inside its own bar.
    expect(floorExceedsAsk(overAsk, "standard", ASKS)).toBe(false)
  })

  it("quotes a floor above the asked total, never a refused figure, and reports nothing", () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      // Renders call this, so a misconfigured deployment must not take the screen down with it.
      const quote = registrationQuote({ min: dai(15), fee: dai(1) }, "standard", ASKS)
      expect(quote.total).toBe(dai(16))
      expect(quote.floor).toBe(dai(16))
      // The schedule's read reports it, not each render.
      expect(report).not.toHaveBeenCalled()
    } finally {
      report.mockRestore()
    }
  })

  it("decides the kind a registration is quoted as", () => {
    expect(quotedRegistrationKind(false, undefined, ASKS)).toBe("standard")
    expect(quotedRegistrationKind(undefined, earned, ASKS)).toBe("standard")
    expect(quotedRegistrationKind(true, earned, ASKS)).toBe("earned_tag")
    // A waived schedule whose floor outgrew the earned ask is quoted on the standard one.
    expect(quotedRegistrationKind(true, overAsk, ASKS)).toBe("standard")
    // With no schedule the waiver's hint stands.
    expect(quotedRegistrationKind(true, undefined, ASKS)).toBe("earned_tag")
  })
})
