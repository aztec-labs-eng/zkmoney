import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  buildWalletHandoffUrl,
  FREE_TAG_WINDOW_DAYS,
  reservationTerms,
  rememberReservation,
  reservationIsFree,
  walletHandoffUrl,
} from "../src/registration/handoff"
import { depositAmount, depositDollars } from "../src/registration/registrationFee"

const BASE = "http://localhost:5173"

describe("buildWalletHandoffUrl", () => {
  it("carries the earned-tag hint after invites, even when the earlier reservation was paid", () => {
    const reservation = {
      handle: "alice",
      free: false,
      terms: {
        fee: "10000000000000000000",
        minDeposit: "5000000000000000000",
        nonce: "1",
        deadline: "1790000000",
        signature: "0xabc",
      },
    } as const
    const earned = new URL(buildWalletHandoffUrl(BASE, "alice", reservation, null, true))
    expect(earned.searchParams.get("fee")).toBe("waived")
  })

  it("always marks the passkey entry and encodes the handle", () => {
    expect(buildWalletHandoffUrl(BASE, "al ice", null, null, false)).toBe(
      `${BASE}/claim/al%20ice?entry=passkey&src=campaign&rp=localhost`,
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
      rp: "localhost",
      fee: "waived",
      until: "1756000000",
      cred: "AbC_-",
      pk: "9f".repeat(64),
    })
  })

  it("withholds a free quote from the paid route, whatever the reservation carries", () => {
    const reservation = {
      handle: "alice",
      free: true,
      terms: {
        fee: "500000000000000000",
        minDeposit: "4500000000000000000",
        nonce: "1",
        deadline: "2",
        signature: "0xabc",
        reduced: true,
      },
    } as const
    const paid = new URL(buildWalletHandoffUrl(BASE, "alice", reservation, null, false))
    expect(Object.fromEntries(paid.searchParams)).toEqual({
      entry: "passkey",
      src: "campaign",
      rp: "localhost",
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
      rp: "localhost",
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

  it("carries a granted waiver through to the wallet on an earned route", () => {
    rememberReservation({ handle: "alice", free: true, deadline: "1790000000" })
    const url = new URL(walletHandoffUrl("alice", true))
    expect(url.pathname).toBe("/claim/alice")
    expect(url.searchParams.get("fee")).toBe("waived")
    expect(url.searchParams.get("until")).toBe("1790000000")
  })

  it("holds the waiver back when the tag was not earned", () => {
    rememberReservation({ handle: "alice", free: true, deadline: "1790000000" })
    const url = new URL(walletHandoffUrl("alice"))
    expect(url.searchParams.has("fee")).toBe(false)
    expect(url.searchParams.get("until")).toBe("1790000000")
  })

  it("says nothing about the fee when the claim carried no waiver", () => {
    rememberReservation({ handle: "alice", free: false })
    expect(new URL(walletHandoffUrl("alice")).searchParams.has("fee")).toBe(false)
  })

  // The queue's deposit row quotes the minimum alone off this, so the window has to bound it.
  it("keeps the tag free until the window closes, per name", () => {
    const reservedAt = 1_760_000_000_000
    const day = 24 * 60 * 60 * 1000
    expect(reservationIsFree("alice", reservedAt)).toBe(false)
    rememberReservation({ handle: "alice", free: true, reservedAt })
    expect(reservationIsFree("alice", reservedAt + day)).toBe(true)
    expect(reservationIsFree("alice", reservedAt + FREE_TAG_WINDOW_DAYS * day)).toBe(false)
    expect(reservationIsFree("bob", reservedAt + day)).toBe(false)
  })

  // The reservation still holds the signed terms locally for this site's own prompts.
  it("keeps the signed terms off the wallet link", () => {
    const terms = {
      fee: "500000000000000000",
      minDeposit: "4500000000000000000",
      nonce: "42",
      deadline: "1790000000",
      signature: `0x${"ab".repeat(65)}` as `0x${string}`,
      reduced: true,
    }
    rememberReservation({ handle: "alice", free: true, reservedAt: Date.now(), terms })
    expect(reservationTerms("alice")).toEqual(terms)
    expect(new URL(walletHandoffUrl("alice", true)).searchParams.get("terms")).toBeNull()
  })

  // The deposit prompt is what a visitor is asked to send, not the floor the signed terms set.
  it("prompts for the deposit each kind is asked for, not the floor behind it", () => {
    const reservedAt = Date.now()
    const signed = (fee: string, minDeposit: string, reduced: boolean) => ({
      fee,
      minDeposit,
      nonce: "1",
      deadline: "1790000000",
      signature: `0x${"ef".repeat(65)}` as `0x${string}`,
      reduced,
    })
    rememberReservation({
      handle: "alice",
      free: false,
      reservedAt,
      terms: signed("5000000000000000000", "9500000000000000000", false),
    })
    expect(reservationIsFree("alice", reservedAt)).toBe(false)
    expect(depositAmount("standard")).toBe("15 DAI")

    rememberReservation({
      handle: "alice",
      free: true,
      reservedAt,
      terms: signed("500000000000000000", "4400000000000000000", true),
    })
    expect(reservationIsFree("alice", reservedAt)).toBe(true)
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
  })

  // The signed fee outranks the window: a claim that priced the tag is the authority.
  it("lets the signed terms decide free, not the window", () => {
    const reservedAt = Date.now()
    rememberReservation({
      handle: "alice",
      free: true,
      reservedAt,
      terms: {
        fee: "5000000000000000000",
        minDeposit: "10000000000000000000",
        nonce: "1",
        deadline: "1790000000",
        signature: `0x${"cd".repeat(65)}` as `0x${string}`,
        reduced: false,
      },
    })
    expect(reservationIsFree("alice", reservedAt)).toBe(false)
  })

  // The hint is per-name, so a stale one cannot waive a different reservation. The wallet's own
  // /domain/sign still decides, so a dropped hint costs a re-quote, never a wrong price.
  it("drops a hint held for a different name", () => {
    rememberReservation({ handle: "alice", free: true, deadline: "1790000000" })
    const url = new URL(walletHandoffUrl("bob"))
    expect(url.pathname).toBe("/claim/bob")
    expect(url.searchParams.has("fee")).toBe(false)
  })
})
