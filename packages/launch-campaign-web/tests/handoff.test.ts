import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  buildWalletHandoffUrl,
  rememberReservation,
  walletHandoffUrl,
} from "../src/registration/handoff"

const BASE = "http://localhost:5173"

describe("buildWalletHandoffUrl", () => {
  it("always marks the passkey entry and encodes the handle", () => {
    expect(buildWalletHandoffUrl(BASE, "al ice", null, null)).toBe(
      `${BASE}/claim/al%20ice?entry=passkey`,
    )
  })

  it("carries the deadline and passkey hints when known", () => {
    const url = new URL(
      buildWalletHandoffUrl(
        BASE,
        "alice",
        { handle: "alice", deadline: "1756000000" },
        { credentialId: "AbC_-", pubkeyHex: "9f".repeat(64) },
      ),
    )
    expect(Object.fromEntries(url.searchParams)).toEqual({
      entry: "passkey",
      until: "1756000000",
      cred: "AbC_-",
      pk: "9f".repeat(64),
    })
  })

  it("omits what it does not know: no deadline and no public key", () => {
    const url = new URL(
      buildWalletHandoffUrl(BASE, "alice", { handle: "alice" }, { credentialId: "x" }),
    )
    expect(Object.fromEntries(url.searchParams)).toEqual({ entry: "passkey", cred: "x" })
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

  it("carries the reservation deadline through to the wallet", () => {
    rememberReservation({ handle: "alice", deadline: "1790000000" })
    const url = new URL(walletHandoffUrl("alice"))
    expect(url.pathname).toBe("/claim/alice")
    expect(url.searchParams.get("until")).toBe("1790000000")
  })

  it("carries no claim or fee data", () => {
    rememberReservation({ handle: "alice" })
    expect(new URL(walletHandoffUrl("alice")).searchParams.has("fee")).toBe(false)
    expect(new URL(walletHandoffUrl("alice")).searchParams.has("terms")).toBe(false)
  })

  it("drops a hint held for a different name", () => {
    rememberReservation({ handle: "alice", deadline: "1790000000" })
    const url = new URL(walletHandoffUrl("bob"))
    expect(url.pathname).toBe("/claim/bob")
    expect(url.searchParams.has("until")).toBe(false)
  })
})
