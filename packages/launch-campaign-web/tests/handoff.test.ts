import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  buildWalletHandoffUrl,
  FREE_TAG_WINDOW_DAYS,
  freeTagWindowEndsAt,
  rememberReservation,
  walletHandoffUrl,
} from "../src/registration/handoff"

const BASE = "http://localhost:5173"

describe("buildWalletHandoffUrl", () => {
  const PASSKEY = { credentialId: "AbC_-", pubkeyHex: "9f".repeat(64) }
  const BARE = { entry: "passkey", src: "campaign", rp: "localhost" }

  // The fee hint follows the route alone; every other hint rides only when known.
  it.each([
    { name: "the bare link", handle: "al ice", path: "/claim/al%20ice", params: BARE },
    { name: "the earned route's fee hint", tagEarned: true, params: { ...BARE, fee: "waived" } },
    {
      name: "every hint when known",
      reservation: { handle: "alice", holdEndsAt: 1756000000_000 },
      passkey: PASSKEY,
      tagEarned: true,
      params: { ...BARE, fee: "waived", until: "1756000000", cred: "AbC_-", pk: "9f".repeat(64) },
    },
    {
      name: "the hold end in whole seconds, and no fee hint on the paid route",
      reservation: { handle: "alice", holdEndsAt: 1756000000_999 },
      params: { ...BARE, until: "1756000000" },
    },
    {
      name: "the credential alone when nothing else is known",
      reservation: { handle: "alice" },
      passkey: { credentialId: "x" },
      params: { ...BARE, cred: "x" },
    },
  ])(
    "carries $name",
    ({ handle = "alice", path = "/claim/alice", reservation, passkey, tagEarned, params }) => {
      const url = new URL(
        buildWalletHandoffUrl(BASE, handle, reservation ?? null, passkey ?? null, !!tagEarned),
      )
      expect(url.pathname).toBe(path)
      expect(Object.fromEntries(url.searchParams)).toEqual(params)
    },
  )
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

  it.each([
    ["an earned", true, "waived"],
    ["the paid", false, null],
  ])("reads the stored hint for the name on %s route", (_, tagEarned, fee) => {
    rememberReservation({ handle: "alice", holdEndsAt: 1790000000_000 })
    const url = new URL(walletHandoffUrl("alice", tagEarned))
    expect(url.pathname).toBe("/claim/alice")
    expect(url.searchParams.get("fee")).toBe(fee)
    expect(url.searchParams.get("until")).toBe("1790000000")
  })

  // The claim server anchors the hold at the first reserve, so its end outranks a window counted
  // from this (possibly repeated) reserve.
  it("takes the window end from the claim server's hold when it reported one", () => {
    const reservedAt = 1_760_000_000_000
    const day = 24 * 60 * 60 * 1000
    rememberReservation({ handle: "alice", reservedAt })
    expect(freeTagWindowEndsAt("alice")).toBe(reservedAt + FREE_TAG_WINDOW_DAYS * day)
    rememberReservation({ handle: "alice", reservedAt, holdEndsAt: reservedAt + day })
    expect(freeTagWindowEndsAt("alice")).toBe(reservedAt + day)
    expect(freeTagWindowEndsAt("bob")).toBeNull()
  })

  // The hint is per-name: another name's hold end never rides the link.
  it("drops a hint held for a different name", () => {
    rememberReservation({ handle: "alice", holdEndsAt: 1790000000_000 })
    const url = new URL(walletHandoffUrl("bob"))
    expect(url.pathname).toBe("/claim/bob")
    expect(url.searchParams.has("until")).toBe(false)
  })
})
