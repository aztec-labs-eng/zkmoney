import { describe, expect, it } from "vitest"
import {
  safeWalletRumError,
  shouldIgnoreWalletRumError,
  walletRumHttpAllowlist,
  walletRumPage,
} from "../src/lib/rumPolicy"

describe("wallet RUM privacy policy", () => {
  it("rejects automatic errors containing identifiers or credentials", () => {
    const event = (message: string) => ({ message, filename: "" }) as ErrorEvent
    expect(
      shouldIgnoreWalletRumError(
        event("failed for 0x1234567890123456789012345678901234567890"),
      ),
    ).toBe(true)
    expect(shouldIgnoreWalletRumError(event("request https://user:secret@example.com failed"))).toBe(
      true,
    )
    expect(shouldIgnoreWalletRumError(event("account initialization failed"))).toBe(false)
    expect(safeWalletRumError(new Error("Bearer abc123"))).toBe(false)
  })

  it("accepts stack locations only from immutable same-origin JavaScript assets", () => {
    const event = (filename: string) => ({ message: "failed", filename }) as ErrorEvent
    expect(
      shouldIgnoreWalletRumError(
        event("https://wallet.zk.money/assets/main-abc123.js"),
        "https://wallet.zk.money",
      ),
    ).toBe(false)
    expect(
      shouldIgnoreWalletRumError(
        event("https://wallet.zk.money/assets/main-abc123.js?address=private"),
        "https://wallet.zk.money",
      ),
    ).toBe(true)
    expect(
      shouldIgnoreWalletRumError(
        event("https://third-party.example/widget.js"),
        "https://wallet.zk.money",
      ),
    ).toBe(true)
  })

  it("accepts only identifier-free same-origin usage endpoints", () => {
    const [allowed] = walletRumHttpAllowlist("https://wallet.zk.money")
    expect(allowed.test("https://wallet.zk.money/svc/usage/events")).toBe(true)
    expect(allowed.test("https://wallet.zk.money/svc/account/sign?keyId=secret")).toBe(false)
    expect(allowed.test("https://wallet.zk.money/svc/usage/events?token=secret")).toBe(false)
    expect(allowed.test("https://other.example/svc/usage/events")).toBe(false)
  })

  it("maps dynamic wallet routes onto closed page names", () => {
    expect(walletRumPage("/contacts/alice/send")).toBe("wallet.contact_send")
    expect(walletRumPage("/claim/private-handle")).toBe("wallet.claim")
    expect(walletRumPage("/unexpected/private-value")).toBe("wallet.unknown")
  })
})
