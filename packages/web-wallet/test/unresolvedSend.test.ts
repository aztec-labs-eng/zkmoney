/**
 * The unresolved-send marker is wallet state: kept in the active rollup's wallet database, one per account, never
 * in `localStorage`, and read back by a reloaded or newly opened tab. A hold is reported as kept once it is
 * written; a read or removal the store cannot take is reported as such, never as "no hold".
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import {
  closeWalletStore,
  openWalletStore,
  walletStorage,
} from "../src/platform/storage/walletStorage"
import { sandboxProfile } from "./fixtures/sandboxProfile"
import { testWalletDbs } from "./support/fakeWalletDb"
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
const KEY = `webwallet.deposit.unresolved-send.testnet.${ALICE}`
const ROLLUP = sandboxProfile().shared.rollupVersion

/** The wallet database of `version`, kept across opens as the real one is. */
const reopen = async (version: string) => {
  await closeWalletStore()
  await openWalletStore(version, { persistent: true })
}

beforeEach(async () => {
  localStorage.clear()
  await reopen(ROLLUP)
})
afterEach(async () => {
  await closeWalletStore()
})

describe("unresolved send marker", () => {
  it("is kept in the wallet database, never in localStorage", () => {
    holdUnresolvedSend("testnet", ALICE, send)
    expect(walletStorage.keys()).toEqual([KEY])
    expect(Object.keys(localStorage).filter((key) => key.includes("unresolved-send"))).toEqual([])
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

  it("belongs to one rollup: another database starts without it and keeps its own", async () => {
    holdUnresolvedSend("testnet", ALICE, send)
    await reopen("999")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
    clearUnresolvedSend("testnet", ALICE)
    await reopen(ROLLUP)
    expect(readUnresolvedSend("testnet", ALICE).status).toBe("held")
  })

  it("is read back by a fresh page on the same rollup, and cleared for it too", async () => {
    holdUnresolvedSend("testnet", ALICE, send)
    await reopen(ROLLUP)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send })
    clearUnresolvedSend("testnet", ALICE)
    await reopen(ROLLUP)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
    expect(walletStorage.keys()).toEqual([])
  })

  it("a write the database refuses is dropped: the hold ends once the write settles", async () => {
    testWalletDbs().onApply = () => {
      throw new DOMException("full", "QuotaExceededError")
    }
    holdUnresolvedSend("testnet", ALICE, send)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send })
    await expect(walletStorage.flush()).rejects.toThrow("full")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
  })

  it("with no open wallet database, nothing is held or cleared, and a read says so", async () => {
    await closeWalletStore()
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "unreadable" })
    expect(() => holdUnresolvedSend("testnet", ALICE, send)).toThrow(UnresolvedSendHeldError)
    expect(() => clearUnresolvedSend("testnet", ALICE)).toThrow(UnresolvedSendStorageError)
  })

  it("reports an unreadable or foreign entry as unreadable, not as no hold", () => {
    walletStorage.setItem(KEY, JSON.stringify({ address: 7 }))
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "unreadable" })
    walletStorage.setItem(KEY, "{not json")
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
    walletStorage.setItem(KEY, "{not json")
    expect(() => holdUnresolvedSend("testnet", ALICE, { ...send, submission: "s1" })).toThrow(
      UnresolvedSendHeldError,
    )
    expect(walletStorage.getItem(KEY)).toBe("{not json")
  })
})
