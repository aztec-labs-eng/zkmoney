import { beforeEach, describe, expect, it } from "vitest"
import {
  clearRegistrationTerms,
  loadRegistrationTerms,
  registrationDepositCredit,
  saveRegistrationTerms,
  signedRegistrationAmounts,
  termsUnpriced,
} from "../src/features/onboarding/registrationTerms"

const ACCOUNT_A = "0x00000000000000000000000000000000000000aa"
const ACCOUNT_B = "0x00000000000000000000000000000000000000bb"

const stale = () =>
  saveRegistrationTerms({
    account: ACCOUNT_A,
    tag: "oldtag",
    deadline: Math.floor(Date.now() / 1000) + 7200,
    fee: String(5n * 10n ** 18n),
    minDeposit: String(10n * 10n ** 18n),
    feeWaived: false,
  })

beforeEach(() => {
  localStorage.clear()
})

describe("registration terms are scoped to one account", () => {
  it("a caller that names no account gets nothing", () => {
    stale()
    // The terms step runs before any record exists, so it has no account to name. Handing it the
    // last claim's quote priced a new tag off a dead reservation.
    expect(loadRegistrationTerms(undefined)).toBeNull()
  })

  it("another account's registration never reads these terms", () => {
    stale()
    expect(loadRegistrationTerms(ACCOUNT_B)).toBeNull()
    expect(loadRegistrationTerms(ACCOUNT_A)?.tag).toBe("oldtag")
  })

  it("the owning account still reads them, case-insensitively", () => {
    stale()
    expect(loadRegistrationTerms(ACCOUNT_A.toUpperCase())?.tag).toBe("oldtag")
  })

  it("the same device's next tag does not inherit the last tag's quote", () => {
    stale()
    // One passkey CREATE2-derives one OxideAccount, so every claim from this device shares an
    // account. Only the tag separates the quote that priced @oldtag from the next one.
    expect(loadRegistrationTerms(ACCOUNT_A, "newtag")).toBeNull()
    expect(loadRegistrationTerms(ACCOUNT_A, "oldtag")?.tag).toBe("oldtag")
    expect(loadRegistrationTerms(ACCOUNT_A, "OLDTAG")?.tag).toBe("oldtag")
  })

  it("clearing drops them for everyone", () => {
    stale()
    clearRegistrationTerms()
    expect(loadRegistrationTerms(ACCOUNT_A)).toBeNull()
  })
})

describe("an unpriced quote prices nothing", () => {
  it("all-zero signed terms are a claim server with no schedule, not a free tag", () => {
    const zero = { fee: "0", minDeposit: "0" }
    expect(termsUnpriced(zero)).toBe(true)
    expect(signedRegistrationAmounts(zero)).toBeUndefined()
  })

  it("a waived fee over a real minimum is a genuine quote", () => {
    const waived = { fee: "0", minDeposit: String(5n * 10n ** 18n) }
    expect(termsUnpriced(waived)).toBe(false)
    expect(signedRegistrationAmounts(waived)).toEqual({ minimum: 5n * 10n ** 18n, fee: 0n })
  })

  it("terms carrying no schedule at all fall through without claiming to be unpriced", () => {
    expect(termsUnpriced({})).toBe(false)
    expect(signedRegistrationAmounts({})).toBeUndefined()
  })
})

describe("registrationDepositCredit", () => {
  const base = { quotedTotal: 11n, feeOwed: 1n }

  it("is the gross while the deposit is short of the quoted total", () => {
    expect(registrationDepositCredit({ ...base, gross: 10n, skim: undefined })).toBe(10n)
  })

  it("withholds the figure until the skim is read", () => {
    expect(registrationDepositCredit({ ...base, gross: 11n, skim: undefined })).toBeUndefined()
  })

  it("nets the larger of the fee and the skim off a covering deposit, never both", () => {
    expect(registrationDepositCredit({ ...base, gross: 15n, skim: 2n })).toBe(13n)
    expect(registrationDepositCredit({ ...base, gross: 15n, feeOwed: 3n, skim: 2n })).toBe(12n)
    expect(registrationDepositCredit({ ...base, gross: 15n, feeOwed: 0n, skim: 2n })).toBe(13n)
  })
})
