/**
 * The unresolved-send marker is wallet state: kept in the active rollup's partition, one per account, never a device
 * key, and read back by a reloaded or newly opened tab. A hold is only reported as kept once it reads back, and a
 * failed read or removal is reported as such, never as "no hold".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import {
  DEVICE_KEYS,
  __resetActiveRollupForTests,
  setActiveRollup,
} from "../src/platform/storage/rollupStorage"
import {
  UnresolvedSendHeldError,
  UnresolvedSendStorageError,
  clearUnresolvedSend,
  holdUnresolvedSend,
  readUnresolvedSend,
} from "../src/features/deposit/unresolvedSend"

const ALICE = `0x${"aa".repeat(32)}`
const BOB = `0x${"bb".repeat(32)}`
const SIPA = `0x${"51".repeat(20)}` as Address
const send = { address: SIPA, at: 1_700_000_000_000 }
const PHYSICAL = `rollup.1821665230.webwallet.deposit.unresolved-send.testnet.${ALICE}`
const domError = (name: string) => Object.assign(new Error(name), { name })

beforeEach(() => {
  localStorage.clear()
  __resetActiveRollupForTests()
  setActiveRollup("1821665230")
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  __resetActiveRollupForTests()
})

describe("unresolved send marker", () => {
  it("is kept inside the active rollup partition, not as a device key", () => {
    holdUnresolvedSend("testnet", ALICE, send)
    const physical = Object.keys(localStorage)
    expect(physical).toEqual([PHYSICAL])
    expect([...DEVICE_KEYS].some((key) => physical[0]!.endsWith(key))).toBe(false)
  })

  it("belongs to one account", () => {
    holdUnresolvedSend("testnet", ALICE, send)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send })
    expect(readUnresolvedSend("testnet", BOB)).toEqual({ status: "none" })
    expect(readUnresolvedSend("testnet", ALICE.toUpperCase().replace("0X", "0x"))).toEqual({
      status: "held",
      send,
    })
    clearUnresolvedSend("testnet", BOB)
    expect(readUnresolvedSend("testnet", ALICE).status).toBe("held")
  })

  it("belongs to one rollup: another partition starts without it and keeps its own", () => {
    holdUnresolvedSend("testnet", ALICE, send)
    __resetActiveRollupForTests()
    setActiveRollup("999")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
    clearUnresolvedSend("testnet", ALICE)
    __resetActiveRollupForTests()
    setActiveRollup("1821665230")
    expect(readUnresolvedSend("testnet", ALICE).status).toBe("held")
  })

  it("is read back by a fresh page on the same rollup, and cleared for it too", () => {
    holdUnresolvedSend("testnet", ALICE, send)
    __resetActiveRollupForTests()
    setActiveRollup("1821665230")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send })
    clearUnresolvedSend("testnet", ALICE)
    expect(Object.keys(localStorage)).toEqual([])
  })

  it.each([["QuotaExceededError"], ["SecurityError"]])(
    "refuses to report a hold the browser rejects (%s), and keeps nothing",
    (name) => {
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw domError(name)
      })
      expect(() => holdUnresolvedSend("testnet", ALICE, send)).toThrow(UnresolvedSendStorageError)
      expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
    },
  )

  it("refuses to report a hold that does not read back", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {})
    expect(() => holdUnresolvedSend("testnet", ALICE, send)).toThrow(UnresolvedSendStorageError)
  })

  it("refuses to report a hold with no storage at all", () => {
    vi.stubGlobal("localStorage", undefined)
    expect(() => holdUnresolvedSend("testnet", ALICE, send)).toThrow(UnresolvedSendStorageError)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
  })

  it("reports an unreadable or foreign entry as unreadable, not as no hold", () => {
    localStorage.setItem(PHYSICAL, JSON.stringify({ address: 7 }))
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "unreadable" })
    localStorage.setItem(PHYSICAL, "{not json")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "unreadable" })
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw domError("SecurityError")
    })
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "unreadable" })
  })

  it("never replaces another send's hold", () => {
    const first = { ...send, submission: "s1" }
    holdUnresolvedSend("testnet", ALICE, first)
    const again = { ...first, at: send.at + 1 }
    holdUnresolvedSend("testnet", ALICE, again)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send: again })
    for (const other of [{ ...send, submission: "s2" }, send]) {
      expect(() => holdUnresolvedSend("testnet", ALICE, other)).toThrow(UnresolvedSendHeldError)
    }
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send: again })
    // A marker saved without a submission is another send's too.
    clearUnresolvedSend("testnet", ALICE)
    holdUnresolvedSend("testnet", ALICE, send)
    expect(() => holdUnresolvedSend("testnet", ALICE, first)).toThrow(UnresolvedSendHeldError)
  })

  it("never replaces a marker it cannot read", () => {
    localStorage.setItem(PHYSICAL, "{not json")
    expect(() => holdUnresolvedSend("testnet", ALICE, { ...send, submission: "s1" })).toThrow(
      UnresolvedSendHeldError,
    )
    expect(localStorage.getItem(PHYSICAL)).toBe("{not json")
  })

  it("reports a removal that did not happen", () => {
    holdUnresolvedSend("testnet", ALICE, send)
    const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw domError("SecurityError")
    })
    expect(() => clearUnresolvedSend("testnet", ALICE)).toThrow(UnresolvedSendStorageError)
    remove.mockImplementation(() => {})
    expect(() => clearUnresolvedSend("testnet", ALICE)).toThrow(UnresolvedSendStorageError)
    expect(readUnresolvedSend("testnet", ALICE).status).toBe("held")
  })
})
