/**
 * The unresolved-send marker is wallet state: kept in the active rollup's wallet database, one per account, never
 * in `localStorage`, and read back by a reloaded or newly opened tab. A hold is reported as kept only once the
 * database holds it, a removal only once it is saved, and a store that cannot keep the marker across a reload
 * refuses the hold; a marker that cannot be read is never read as "no hold".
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
const reopen = async (version: string, persistent = true) => {
  await closeWalletStore()
  await openWalletStore(version, { persistent })
}
/** Refuses every write that touches the marker. */
const refuseMarkerWrites = () => {
  testWalletDbs().onApply = (_version, ops) => {
    if (ops.some(([key]) => key.includes("unresolved-send"))) {
      throw new DOMException("full", "QuotaExceededError")
    }
  }
}

beforeEach(async () => {
  localStorage.clear()
  await reopen(ROLLUP)
})
afterEach(async () => {
  await closeWalletStore()
})

describe("unresolved send marker", () => {
  it("is kept in the wallet database, never in localStorage", async () => {
    await holdUnresolvedSend("testnet", ALICE, send)
    expect(walletStorage.keys()).toEqual([KEY])
    expect(Object.keys(localStorage).filter((key) => key.includes("unresolved-send"))).toEqual([])
  })

  it("belongs to one account", async () => {
    await holdUnresolvedSend("testnet", ALICE, send)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send })
    expect(readUnresolvedSend("testnet", BOB)).toEqual({ status: "none" })
    expect(readUnresolvedSend("testnet", ALICE.toUpperCase().replace("0X", "0x"))).toEqual({
      status: "held",
      send,
    })
    await clearUnresolvedSend("testnet", BOB)
    expect(readUnresolvedSend("testnet", ALICE).status).toBe("held")
  })

  it("belongs to one rollup: another database starts without it and keeps its own", async () => {
    await holdUnresolvedSend("testnet", ALICE, send)
    await reopen("999")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
    await clearUnresolvedSend("testnet", ALICE)
    await reopen(ROLLUP)
    expect(readUnresolvedSend("testnet", ALICE).status).toBe("held")
  })

  it("is read back by a fresh page on the same rollup, and cleared for it too", async () => {
    await holdUnresolvedSend("testnet", ALICE, send)
    await reopen(ROLLUP)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send })
    await clearUnresolvedSend("testnet", ALICE)
    await reopen(ROLLUP)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
    expect(walletStorage.keys()).toEqual([])
  })

  it("refuses to report a hold the database rejects, and keeps nothing", async () => {
    refuseMarkerWrites()
    await expect(holdUnresolvedSend("testnet", ALICE, send)).rejects.toThrow(
      UnresolvedSendStorageError,
    )
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
  })

  it("refuses a hold a memory-only database would lose on reload", async () => {
    await reopen(ROLLUP, false)
    await expect(holdUnresolvedSend("testnet", ALICE, send)).rejects.toThrow(
      UnresolvedSendStorageError,
    )
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
  })

  it("with no open wallet database, nothing is held or cleared, and a read says so", async () => {
    await closeWalletStore()
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "unreadable" })
    await expect(holdUnresolvedSend("testnet", ALICE, send)).rejects.toThrow(
      UnresolvedSendHeldError,
    )
    await expect(clearUnresolvedSend("testnet", ALICE)).rejects.toThrow(UnresolvedSendStorageError)
  })

  it("reports an unreadable or foreign entry as unreadable, not as no hold", () => {
    walletStorage.setItem(KEY, JSON.stringify({ address: 7 }))
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "unreadable" })
    walletStorage.setItem(KEY, "{not json")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "unreadable" })
  })

  it("never replaces another send's hold", async () => {
    const first = { ...send, submission: "s1" }
    await holdUnresolvedSend("testnet", ALICE, first)
    const again = { ...first, at: send.at + 1 }
    await holdUnresolvedSend("testnet", ALICE, again)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send: again })
    for (const other of [{ ...send, submission: "s2" }, send]) {
      await expect(holdUnresolvedSend("testnet", ALICE, other)).rejects.toThrow(
        UnresolvedSendHeldError,
      )
    }
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send: again })
    // A marker saved without a submission is another send's too.
    await clearUnresolvedSend("testnet", ALICE)
    await holdUnresolvedSend("testnet", ALICE, send)
    await expect(holdUnresolvedSend("testnet", ALICE, first)).rejects.toThrow(
      UnresolvedSendHeldError,
    )
  })

  it("never replaces a marker it cannot read", async () => {
    walletStorage.setItem(KEY, "{not json")
    await expect(
      holdUnresolvedSend("testnet", ALICE, { ...send, submission: "s1" }),
    ).rejects.toThrow(UnresolvedSendHeldError)
    expect(walletStorage.getItem(KEY)).toBe("{not json")
  })

  it("reports a removal the database refuses, and keeps the hold", async () => {
    await holdUnresolvedSend("testnet", ALICE, send)
    refuseMarkerWrites()
    await expect(clearUnresolvedSend("testnet", ALICE)).rejects.toThrow(UnresolvedSendStorageError)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send })
    testWalletDbs().onApply = undefined
    await clearUnresolvedSend("testnet", ALICE)
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
  })
})
