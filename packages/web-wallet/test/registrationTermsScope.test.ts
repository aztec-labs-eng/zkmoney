import { beforeEach, describe, expect, it, vi } from "vitest"
import { keccak256, toBytes } from "viem"
import {
  clearRegistrationTerms,
  loadRegistrationTerms,
  registrationDepositCredit,
  saveRegistrationTerms,
  signedRegistrationAmounts,
  signedTermsFundableByPaylink,
  signedTermsWaiveTag,
  termsUnpriced,
} from "../src/features/onboarding/registrationTerms"
import { stashTicketSignup } from "../src/features/paylink/claimStash"
import { linkIdentity } from "../src/features/paylink/linkIdentity"
import { boundTicketSignup } from "../src/features/paylink/ticketContinuation"
import { signOutNow } from "../src/features/identity/signOut"

// The real codec needs a node realm (see linkIdentity.test.ts); here a hash stands in for it,
// with the one property the binding relies on: the identity carries nothing of the fragment.
vi.mock("../src/features/paylink/linkIdentity", () => ({
  linkIdentity: (fragment: string) => {
    if (fragment === "not-a-link") throw new Error("Invalid paylink link")
    return keccak256(toBytes(`link:${fragment}`))
  },
}))

const PAYLINK_FRAGMENT = "inline-bearer-secret"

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
    expect(signedTermsWaiveTag(zero)).toBe(false)
  })

  it("a waived fee over a real minimum is a genuine quote", () => {
    const waived = { fee: "0", minDeposit: String(5n * 10n ** 18n) }
    expect(termsUnpriced(waived)).toBe(false)
    expect(signedRegistrationAmounts(waived)).toEqual({ minimum: 5n * 10n ** 18n, fee: 0n })
    expect(signedTermsWaiveTag(waived)).toBe(true)
  })

  it("a sweep-only fee with no opening min is a genuine waived quote, not an unpriced server", () => {
    const sweep = { fee: String(5n * 10n ** 17n), minDeposit: "0" }
    expect(termsUnpriced(sweep)).toBe(false)
    expect(signedRegistrationAmounts(sweep)).toEqual({ minimum: 0n, fee: 5n * 10n ** 17n })
    expect(signedTermsWaiveTag(sweep)).toBe(true)
  })

  it("the paid tag schedule is not a waiver", () => {
    expect(
      signedTermsWaiveTag({ fee: String(10n * 10n ** 18n), minDeposit: String(5n * 10n ** 18n) }),
    ).toBe(false)
  })

  it("terms carrying no schedule at all fall through without claiming to be unpriced", () => {
    expect(termsUnpriced({})).toBe(false)
    expect(signedRegistrationAmounts({})).toBeUndefined()
  })

  it("the claim server's own reduced flag outranks the fee heuristic", () => {
    const paid = { fee: String(10n * 10n ** 18n), minDeposit: String(5n * 10n ** 18n) }
    expect(signedTermsWaiveTag({ ...paid, reduced: true })).toBe(true)
    const discounted = { fee: String(9n * 10n ** 18n), minDeposit: "0" }
    expect(signedTermsWaiveTag({ ...discounted, reduced: false })).toBe(false)
    expect(signedTermsWaiveTag({ fee: "0", minDeposit: "0", reduced: true })).toBe(false)
  })

  it("a paylink funds a waived schedule only when its fee can sweep", () => {
    expect(signedTermsFundableByPaylink({ fee: String(5n * 10n ** 17n), minDeposit: "0" })).toBe(
      true,
    )
    expect(signedTermsFundableByPaylink({ fee: "0", minDeposit: String(5n * 10n ** 18n) })).toBe(
      false,
    )
    expect(
      signedTermsFundableByPaylink({
        fee: String(10n * 10n ** 18n),
        minDeposit: String(5n * 10n ** 18n),
      }),
    ).toBe(false)
    expect(signedTermsFundableByPaylink(undefined)).toBe(false)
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

describe("a paylink-funded registration names its link without its secret", () => {
  const TERMS_KEY = "webwallet.registration.terms"
  const funded = () =>
    saveRegistrationTerms({
      account: ACCOUNT_A,
      tag: "taga",
      deadline: 1_100,
      fee: "1",
      minDeposit: "0",
      feeWaived: true,
      paylinkFunded: true,
      paylinkId: linkIdentity(PAYLINK_FRAGMENT),
    })

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it("survives sign-out and a closed tab in localStorage, with no bearer secret in it", () => {
    stashTicketSignup({
      fragment: PAYLINK_FRAGMENT,
      threshold: "2",
      schedule: { fee: "1", minDeposit: "0" },
    })
    funded()
    signOutNow()
    sessionStorage.clear()
    const stored = localStorage.getItem(TERMS_KEY)!
    expect(stored).not.toContain(PAYLINK_FRAGMENT)
    expect(stored).toContain(linkIdentity(PAYLINK_FRAGMENT))
    // The link reopened in the tab binds again by identity alone.
    stashTicketSignup({
      fragment: PAYLINK_FRAGMENT,
      threshold: "2",
      schedule: { fee: "1", minDeposit: "0" },
    })
    expect(boundTicketSignup(loadRegistrationTerms(ACCOUNT_A, "taga"))?.fragment).toBe(
      PAYLINK_FRAGMENT,
    )
  })

  it("a record that still holds the fragment is rewritten to the identity on read, or dropped when it no longer decodes", () => {
    const base = {
      account: ACCOUNT_A,
      tag: "taga",
      deadline: 1_100,
      feeWaived: true,
      paylinkFunded: true,
    }
    localStorage.setItem(TERMS_KEY, JSON.stringify({ ...base, paylinkFragment: PAYLINK_FRAGMENT }))
    expect(loadRegistrationTerms(ACCOUNT_A, "taga")).toMatchObject({
      paylinkId: linkIdentity(PAYLINK_FRAGMENT),
    })
    expect(localStorage.getItem(TERMS_KEY)).not.toContain(PAYLINK_FRAGMENT)
    expect(localStorage.getItem(TERMS_KEY)).not.toContain("paylinkFragment")

    localStorage.setItem(TERMS_KEY, JSON.stringify({ ...base, paylinkFragment: "not-a-link" }))
    const scrubbed = loadRegistrationTerms(ACCOUNT_A, "taga")
    expect(scrubbed?.paylinkId).toBeUndefined()
    expect(localStorage.getItem(TERMS_KEY)).not.toContain("not-a-link")
  })
})
