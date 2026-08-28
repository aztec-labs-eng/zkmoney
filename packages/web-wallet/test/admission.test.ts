import { beforeEach, describe, expect, it, vi } from "vitest"

const getConfig = vi.fn()
vi.mock("../src/config/env", () => ({ getConfig }))
const current = vi.fn()
vi.mock("../src/features/onboarding/webRegistration", () => ({
  getPendingStore: () => ({ current }),
}))
vi.mock("../src/platform/auth/WebPasskeyIdentityMap", () => ({ hasMskRootBreadcrumb: () => true }))

const { cacheAdmission, hasCachedAdmission, hasWalletEntry, registrationAdmits } = await import(
  "../src/features/identity/admission"
)
const { clearWalletIdentity, saveWalletIdentity } = await import(
  "../src/features/identity/walletIdentity"
)

const EOA = "0xE0A0000000000000000000000000000000000001"
const L2_A = `0x${"aa".repeat(32)}`
const L2_B = `0x${"bb".repeat(32)}`

/** A cached grant is pinned to the identity it admitted: no other identity rides it. */
describe("admission cache identity pin", () => {
  beforeEach(() => {
    localStorage.clear()
    getConfig.mockReturnValue({ campaignUrl: "https://launch.test.invalid", rpId: "localhost" })
    current.mockReturnValue(null)
  })

  it("admits the identity the grant was proved for", () => {
    saveWalletIdentity({ address: L2_A, claimedAt: 1 })
    cacheAdmission(EOA, L2_A)
    expect(hasWalletEntry()).toBe(true)
  })

  it("bounces a cache proved for a different identity", () => {
    saveWalletIdentity({ address: L2_A, claimedAt: 1 })
    cacheAdmission(EOA, L2_B)
    expect(hasWalletEntry()).toBe(false)
  })

  it("ignores a cache entry that carries no identity pin", () => {
    saveWalletIdentity({ address: L2_A, claimedAt: 1 })
    localStorage.setItem(
      "webwallet.admission",
      JSON.stringify({ address: EOA.toLowerCase(), grantedAt: 1 }),
    )
    expect(hasWalletEntry()).toBe(false)
    expect(hasCachedAdmission()).toBe(false)
  })

  it("matches the record address on the record-only path", () => {
    cacheAdmission(EOA, L2_A)
    expect(registrationAdmits("created", L2_A)).toBe(true)
    expect(registrationAdmits("created", L2_B)).toBe(false)
    expect(registrationAdmits("funded", L2_B)).toBe(true)
  })

  it("clearing the identity drops the cached grant", () => {
    saveWalletIdentity({ address: L2_A, claimedAt: 1 })
    cacheAdmission(EOA, L2_A)
    clearWalletIdentity()
    expect(hasCachedAdmission()).toBe(false)
    expect(hasWalletEntry()).toBe(false)
  })
})
