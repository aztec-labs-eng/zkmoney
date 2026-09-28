/**
 * The unresolved-send marker is wallet state: kept in the rollup's wallet database, one per account, never a device
 * key, and read back by a reloaded or newly opened tab. A hold is only reported as kept once it is committed, and a
 * failed commit or removal is reported as such, never as "no hold".
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import {
  closeWalletStore,
  openWalletStore,
  walletStorage,
} from "../src/platform/storage/walletStorage"
import {
  UnresolvedSendHeldError,
  UnresolvedSendStorageError,
  clearUnresolvedSend,
  holdUnresolvedSend,
  readUnresolvedSend,
} from "../src/features/deposit/unresolvedSend"
import { testWalletDbs } from "./support/fakeWalletDb"

const ALICE = `0x${"aa".repeat(32)}`
const BOB = `0x${"bb".repeat(32)}`
const SIPA = `0x${"51".repeat(20)}` as Address
const send = { address: SIPA, at: 1_700_000_000_000 }
const KEY = `webwallet.deposit.unresolved-send.testnet.${ALICE}`
const domError = (name: string) => Object.assign(new Error(name), { name })

afterEach(() => {
  vi.restoreAllMocks()
  testWalletDbs().onApply = undefined
})

describe("unresolved send marker", () => {
  it("is kept in the wallet database, not as a device key", async () => {
    await holdUnresolvedSend("testnet", ALICE, send)
    expect(walletStorage.keys()).toEqual([KEY])
    expect(Object.keys(localStorage)).toEqual([])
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

  it("belongs to one rollup, and is read back by a fresh page on it", async () => {
    const reopen = async (version: string) => {
      await closeWalletStore()
      await openWalletStore(version, { persistent: true })
    }
    await reopen("1821665230")
    await holdUnresolvedSend("testnet", ALICE, send)
    await reopen("999")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
    await clearUnresolvedSend("testnet", ALICE)
    await reopen("1821665230")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "held", send })
    await clearUnresolvedSend("testnet", ALICE)
    await reopen("1821665230")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
  })

  it.each([["QuotaExceededError"], ["SecurityError"]])(
    "refuses to report a hold the database rejects (%s), and keeps nothing",
    async (name) => {
      testWalletDbs().onApply = () => {
        throw domError(name)
      }
      await expect(holdUnresolvedSend("testnet", ALICE, send)).rejects.toThrow(
        UnresolvedSendStorageError,
      )
      expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "none" })
    },
  )

  it("reports an unreadable or foreign entry as unreadable, not as no hold", () => {
    walletStorage.setItem(KEY, JSON.stringify({ address: 7 }))
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "unreadable" })
    walletStorage.setItem(KEY, "{not json")
    expect(readUnresolvedSend("testnet", ALICE)).toEqual({ status: "unreadable" })
    vi.spyOn(walletStorage, "getItem").mockImplementation(() => {
      throw domError("SecurityError")
    })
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

  it("reports a removal that did not happen", async () => {
    await holdUnresolvedSend("testnet", ALICE, send)
    testWalletDbs().onApply = (_version, ops) => {
      if (ops.some(([, value]) => value === null)) throw domError("SecurityError")
    }
    await expect(clearUnresolvedSend("testnet", ALICE)).rejects.toThrow(UnresolvedSendStorageError)
    expect(readUnresolvedSend("testnet", ALICE).status).toBe("held")
  })
})
