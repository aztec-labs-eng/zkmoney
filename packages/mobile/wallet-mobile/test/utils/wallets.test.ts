import { describe, expect, it } from "vitest"
import {
  UNKNOWN_PROVIDER_SLUG,
  WALLETS,
  normalizeWalletName,
  walletProviderSlug,
  walletProviderSlugByName,
} from "../../src/wallet/wallets"

describe("WALLETS table", () => {
  it("every entry carries a non-empty slug", () => {
    expect(WALLETS.length).toBeGreaterThan(0)
    for (const w of WALLETS) {
      expect(w.slug, `entry ${w.name} missing slug`).toBeTruthy()
      expect(w.slug).toMatch(/^[a-z0-9-]+$/)
    }
  })

  it("slugs are unique across the table", () => {
    const slugs = WALLETS.map((w) => w.slug)
    expect(new Set(slugs).size).toBe(slugs.length)
  })

  it("none of the entry slugs collide with the unknown sentinel", () => {
    for (const w of WALLETS) {
      expect(w.slug).not.toBe(UNKNOWN_PROVIDER_SLUG)
    }
  })
})

describe("walletProviderSlug(walletId)", () => {
  it("returns the slug for a known walletId", () => {
    const rainbow = WALLETS.find((w) => w.name === "Rainbow")!
    expect(walletProviderSlug(rainbow.id)).toBe("rainbow")
  })

  it("resolves every WALLETS entry by id", () => {
    for (const w of WALLETS) {
      expect(walletProviderSlug(w.id)).toBe(w.slug)
    }
  })

  it("returns 'unknown' for an unrecognised id", () => {
    expect(walletProviderSlug("0xnope")).toBe(UNKNOWN_PROVIDER_SLUG)
  })

  it("returns 'unknown' for null / undefined / empty", () => {
    expect(walletProviderSlug(null)).toBe(UNKNOWN_PROVIDER_SLUG)
    expect(walletProviderSlug(undefined)).toBe(UNKNOWN_PROVIDER_SLUG)
    expect(walletProviderSlug("")).toBe(UNKNOWN_PROVIDER_SLUG)
  })
})

describe("normalizeWalletName(walletName)", () => {
  it("strips the leading emoji Rainbow reports over WalletConnect", () => {
    expect(normalizeWalletName("🌈 Rainbow")).toBe("Rainbow")
  })

  it("removes emoji anywhere and collapses whitespace", () => {
    expect(normalizeWalletName("Rainbow 🌈")).toBe("Rainbow")
    expect(normalizeWalletName("My  Wallet")).toBe("My Wallet")
  })

  it("leaves plain names untouched", () => {
    expect(normalizeWalletName("MetaMask")).toBe("MetaMask")
    expect(normalizeWalletName("Trust Wallet")).toBe("Trust Wallet")
  })

  it("returns empty string for null / undefined / empty / emoji-only", () => {
    expect(normalizeWalletName(null)).toBe("")
    expect(normalizeWalletName(undefined)).toBe("")
    expect(normalizeWalletName("")).toBe("")
    expect(normalizeWalletName("🌈")).toBe("")
  })
})

describe("walletProviderSlugByName(walletName)", () => {
  it("returns the slug for a known wallet name", () => {
    expect(walletProviderSlugByName("Rainbow")).toBe("rainbow")
    expect(walletProviderSlugByName("MetaMask")).toBe("metamask")
    expect(walletProviderSlugByName("Coinbase")).toBe("coinbase")
    expect(walletProviderSlugByName("Trust Wallet")).toBe("trust")
  })

  it("matches case-insensitively and trims whitespace", () => {
    expect(walletProviderSlugByName("rainbow")).toBe("rainbow")
    expect(walletProviderSlugByName("RAINBOW")).toBe("rainbow")
    expect(walletProviderSlugByName("  Rainbow  ")).toBe("rainbow")
  })

  it("matches an emoji-prefixed name (Rainbow's WalletConnect peer name)", () => {
    expect(walletProviderSlugByName("🌈 Rainbow")).toBe("rainbow")
  })

  it("returns 'unknown' for an unrecognised name", () => {
    expect(walletProviderSlugByName("Phantom")).toBe(UNKNOWN_PROVIDER_SLUG)
  })

  it("returns 'unknown' for null / undefined / empty", () => {
    expect(walletProviderSlugByName(null)).toBe(UNKNOWN_PROVIDER_SLUG)
    expect(walletProviderSlugByName(undefined)).toBe(UNKNOWN_PROVIDER_SLUG)
    expect(walletProviderSlugByName("")).toBe(UNKNOWN_PROVIDER_SLUG)
  })
})
