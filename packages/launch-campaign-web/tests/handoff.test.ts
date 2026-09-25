import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  buildWalletHandoffUrl,
  FREE_TAG_WINDOW_DAYS,
  freeTagWindowEndsAt,
  rememberReservation,
  walletHandoffUrl,
} from "../src/registration/handoff"
import { buyTagHelper, depositAmount, depositDollars } from "../src/registration/registrationFee"

const BASE = "http://localhost:5173"
/** Hand-off links are root-relative: the wallet is this origin. */
const ORIGIN = "http://localhost:3000"

describe("buildWalletHandoffUrl", () => {
  it("carries the earned-tag hint after invites, even when the earlier reservation was paid", () => {
    const reservation = { handle: "alice", free: false } as const
    const earned = new URL(buildWalletHandoffUrl(BASE, "alice", reservation, null, true))
    expect(earned.searchParams.get("fee")).toBe("waived")
  })

  it("always marks the passkey entry and encodes the handle", () => {
    expect(buildWalletHandoffUrl(BASE, "al ice", null, null, false)).toBe(
      `${BASE}/claim/al%20ice?entry=passkey&src=campaign`,
    )
  })

  it("carries the waiver, deadline, and passkey hints when known", () => {
    const url = new URL(
      buildWalletHandoffUrl(
        BASE,
        "alice",
        { handle: "alice", free: true, deadline: "1756000000" },
        { credentialId: "AbC_-", pubkeyHex: "9f".repeat(64) },
        true,
      ),
    )
    expect(Object.fromEntries(url.searchParams)).toEqual({
      entry: "passkey",
      src: "campaign",
      fee: "waived",
      until: "1756000000",
      cred: "AbC_-",
      pk: "9f".repeat(64),
    })
  })

  it("withholds a free quote from the paid route, whatever the reservation carries", () => {
    const reservation = { handle: "alice", free: true } as const
    const paid = new URL(buildWalletHandoffUrl(BASE, "alice", reservation, null, false))
    expect(Object.fromEntries(paid.searchParams)).toEqual({
      entry: "passkey",
      src: "campaign",
    })
    // The same reservation, taken through an earned route, keeps the hint.
    const earned = new URL(buildWalletHandoffUrl(BASE, "alice", reservation, null, true))
    expect(earned.searchParams.get("fee")).toBe("waived")
    expect(earned.searchParams.get("terms")).toBeNull()
  })

  it("omits what it does not know: no waiver, no deadline, no public key", () => {
    const url = new URL(
      buildWalletHandoffUrl(
        BASE,
        "alice",
        { handle: "alice", free: false },
        { credentialId: "x" },
        false,
      ),
    )
    expect(Object.fromEntries(url.searchParams)).toEqual({
      entry: "passkey",
      src: "campaign",
      cred: "x",
    })
  })
})

/** Tests run in node; the reservation hint lives in localStorage. */
function installLocalStorage(): void {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  })
}

describe("walletHandoffUrl", () => {
  beforeEach(installLocalStorage)
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  it("links to this origin's wallet unless a wallet elsewhere is named", () => {
    expect(walletHandoffUrl("alice")).toBe("/claim/alice?entry=passkey&src=campaign")
    vi.stubEnv("VITE_WALLET_URL", "https://wallet.example/")
    try {
      expect(walletHandoffUrl("alice")).toBe(
        "https://wallet.example/claim/alice?entry=passkey&src=campaign",
      )
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("carries a granted waiver through to the wallet on an earned route", () => {
    rememberReservation({ handle: "alice", free: true, deadline: "1790000000" })
    const url = new URL(walletHandoffUrl("alice", true), ORIGIN)
    expect(url.pathname).toBe("/claim/alice")
    expect(url.searchParams.get("fee")).toBe("waived")
    expect(url.searchParams.get("until")).toBe("1790000000")
  })

  it("holds the waiver back when the tag was not earned", () => {
    rememberReservation({ handle: "alice", free: true, deadline: "1790000000" })
    const url = new URL(walletHandoffUrl("alice"), ORIGIN)
    expect(url.searchParams.has("fee")).toBe(false)
    expect(url.searchParams.get("until")).toBe("1790000000")
  })

  it("says nothing about the fee when the claim carried no waiver", () => {
    rememberReservation({ handle: "alice", free: false })
    expect(new URL(walletHandoffUrl("alice"), ORIGIN).searchParams.has("fee")).toBe(false)
  })

  // The claim server anchors the hold at the first reserve, so its end outranks a window counted
  // from this (possibly repeated) reserve.
  it("takes the window end from the claim server's hold when it reported one", () => {
    const reservedAt = 1_760_000_000_000
    const day = 24 * 60 * 60 * 1000
    rememberReservation({ handle: "alice", free: true, reservedAt })
    expect(freeTagWindowEndsAt("alice")).toBe(reservedAt + FREE_TAG_WINDOW_DAYS * day)
    rememberReservation({ handle: "alice", free: true, reservedAt, holdEndsAt: reservedAt + day })
    expect(freeTagWindowEndsAt("alice")).toBe(reservedAt + day)
    expect(freeTagWindowEndsAt("bob")).toBeNull()
  })

  // The route the reservation took decides the prompt, so the two kinds quote different figures.
  it("prompts for the deposit each kind is asked for", () => {
    expect(depositAmount("standard")).toBe("15 DAI")
    expect(depositAmount("earned_tag")).toBe("5 DAI")
  })

  it("names no deposit at all when this build asks for none", () => {
    vi.stubEnv("VITE_REGISTRATION_ASK_DEPOSIT_TOTAL", "0")
    try {
      expect(depositAmount("standard")).toBeNull()
      expect(depositDollars("standard")).toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
    expect(depositDollars("standard")).toBe("$15")
    expect(buyTagHelper()).toBe("$15 total · $5 tag + $10 opening balance")
    expect(buyTagHelper("earned_tag")).toBe("$5 total")
  })

  // The hint is per-name, so a stale one cannot waive a different reservation. The wallet's own
  // /domain/sign still decides, so a dropped hint costs a re-quote, never a wrong price.
  it("drops a hint held for a different name", () => {
    rememberReservation({ handle: "alice", free: true, deadline: "1790000000" })
    const url = new URL(walletHandoffUrl("bob"), ORIGIN)
    expect(url.pathname).toBe("/claim/bob")
    expect(url.searchParams.has("fee")).toBe(false)
  })
})
