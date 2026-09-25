/**
 * The unresolved-send marker is wallet state: kept in the active rollup's partition, one per account, never a device
 * key, and read back by a reloaded or newly opened tab.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import {
  DEVICE_KEYS,
  __resetActiveRollupForTests,
  setActiveRollup,
} from "../src/platform/storage/rollupStorage"
import {
  clearUnresolvedSend,
  loadUnresolvedSend,
  saveUnresolvedSend,
} from "../src/features/deposit/unresolvedSend"

const ALICE = `0x${"aa".repeat(32)}`
const BOB = `0x${"bb".repeat(32)}`
const SIPA = `0x${"51".repeat(20)}` as Address
const send = { address: SIPA, at: 1_700_000_000_000 }

beforeEach(() => {
  localStorage.clear()
  __resetActiveRollupForTests()
  setActiveRollup("1821665230")
})
afterEach(() => {
  __resetActiveRollupForTests()
})

describe("unresolved send marker", () => {
  it("is kept inside the active rollup partition, not as a device key", () => {
    saveUnresolvedSend("testnet", ALICE, send)
    const physical = Object.keys(localStorage)
    expect(physical).toHaveLength(1)
    expect(physical[0]).toBe(`rollup.1821665230.webwallet.deposit.unresolved-send.testnet.${ALICE}`)
    expect([...DEVICE_KEYS].some((key) => physical[0]!.endsWith(key))).toBe(false)
  })

  it("belongs to one account", () => {
    saveUnresolvedSend("testnet", ALICE, send)
    expect(loadUnresolvedSend("testnet", ALICE)).toEqual(send)
    expect(loadUnresolvedSend("testnet", BOB)).toBeUndefined()
    expect(loadUnresolvedSend("testnet", ALICE.toUpperCase().replace("0X", "0x"))).toEqual(send)
    clearUnresolvedSend("testnet", BOB)
    expect(loadUnresolvedSend("testnet", ALICE)).toEqual(send)
  })

  it("belongs to one rollup: another partition starts without it and keeps its own", () => {
    saveUnresolvedSend("testnet", ALICE, send)
    __resetActiveRollupForTests()
    setActiveRollup("999")
    expect(loadUnresolvedSend("testnet", ALICE)).toBeUndefined()
    clearUnresolvedSend("testnet", ALICE)
    __resetActiveRollupForTests()
    setActiveRollup("1821665230")
    expect(loadUnresolvedSend("testnet", ALICE)).toEqual(send)
  })

  it("is read back by a fresh page on the same rollup, and cleared for it too", () => {
    saveUnresolvedSend("testnet", ALICE, send)
    // A reload or a newly opened tab: same storage, partition set again at boot.
    __resetActiveRollupForTests()
    setActiveRollup("1821665230")
    expect(loadUnresolvedSend("testnet", ALICE)).toEqual(send)
    clearUnresolvedSend("testnet", ALICE)
    expect(Object.keys(localStorage)).toEqual([])
  })

  it("ignores a malformed entry", () => {
    localStorage.setItem(
      `rollup.1821665230.webwallet.deposit.unresolved-send.testnet.${ALICE}`,
      JSON.stringify({ address: 7 }),
    )
    expect(loadUnresolvedSend("testnet", ALICE)).toBeUndefined()
  })
})
