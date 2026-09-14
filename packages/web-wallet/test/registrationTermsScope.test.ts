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

  it("a zero fee over a real minimum is still a priced quote", () => {
    const zeroFee = { fee: "0", minDeposit: String(5n * 10n ** 18n) }
    expect(termsUnpriced(zeroFee)).toBe(false)
    expect(signedRegistrationAmounts(zeroFee)).toEqual({ minimum: 5n * 10n ** 18n, fee: 0n })
  })

  it("terms carrying no schedule at all fall through without claiming to be unpriced", () => {
    expect(termsUnpriced({})).toBe(false)
    expect(signedRegistrationAmounts({})).toBeUndefined()
  })
})

describe("registrationDepositCredit", () => {
  const base = { quotedTotal: 11n, feeOwed: 1n }
  const read = (skim: bigint, fpcCut = 1n) => ({ skim, fpcCut })

  it("is the gross while the deposit is short of the quoted total", () => {
    expect(registrationDepositCredit({ ...base, gross: 10n, deductions: undefined })).toBe(10n)
  })

  it("withholds the figure until the deductions are read", () => {
    expect(
      registrationDepositCredit({ ...base, gross: 11n, deductions: undefined }),
    ).toBeUndefined()
  })

  it("nets the larger of the fee and the skim, plus the portal's cut, never fee and skim both", () => {
    const credit = (feeOwed: bigint, skim: bigint) =>
      registrationDepositCredit({ ...base, gross: 15n, feeOwed, deductions: read(skim) })
    expect(credit(1n, 2n)).toBe(12n)
    expect(credit(3n, 2n)).toBe(11n)
    expect(credit(0n, 2n)).toBe(12n)
  })

  it("matches staging: a 15 DAI deposit, 5 DAI fee, 0.5 skim, 0.25 cut credits 9.75", () => {
    const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
    expect(
      registrationDepositCredit({
        gross: dai(15),
        quotedTotal: dai(15),
        feeOwed: dai(5),
        deductions: { skim: dai(0.5), fpcCut: dai(0.25) },
      }),
    ).toBe(dai(9.75))
  })
})

it("preserves the campaign expectation when the same quote is refreshed, but never transfers it to another tag", () => {
  saveRegistrationTerms({
    account: ACCOUNT_A,
    tag: "earned",
    deadline: 0,
    feeWaived: false,
    earnedExpected: true,
  })
  saveRegistrationTerms({
    account: ACCOUNT_A,
    tag: "earned",
    deadline: 100,
    feeWaived: false,
    fee: "5",
    minDeposit: "10",
  })
  expect(loadRegistrationTerms(ACCOUNT_A, "earned")).toMatchObject({
    earnedExpected: true,
    feeWaived: false,
  })
  saveRegistrationTerms({ account: ACCOUNT_A, tag: "different", deadline: 100, feeWaived: false })
  expect(loadRegistrationTerms(ACCOUNT_A, "different")?.earnedExpected).toBeUndefined()
})
