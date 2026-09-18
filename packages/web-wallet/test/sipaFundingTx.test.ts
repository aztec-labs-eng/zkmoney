/**
 * Stamping the funding transfer RACES the deposit record's own creation, and normally loses: the L1
 * receipt lands seconds after the transfer, while only the sync loop's note discovery may create
 * the record, on its next tick. So the ordering these cover is the common one — hash first, record
 * second — and the hash has to survive the gap.
 */
import { beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import {
  drainFundingTxStash,
  stampFundingTx,
  type FundingStamp,
} from "../src/features/deposit/sipaGateway"

const SIPA = `0x${"ab".repeat(20)}` as Address
/** The same address as a wallet or an explorer hands it back. */
const MIXED_CASE_SIPA = `0x${"Ab".repeat(20)}` as Address
const OTHER = `0x${"cd".repeat(20)}` as Address
const HASH = `0x${"11".repeat(32)}` as Hex
const OTHER_HASH = `0x${"22".repeat(32)}` as Hex

function makeStore() {
  const records = new Map<string, Record<string, unknown>>()
  /** The addresses upsert was called with, before the store lowercases them into keys. */
  const upsertKeys: Address[] = []
  return {
    records,
    upsertKeys,
    load: async () => {},
    get: (address: Address) => records.get(address.toLowerCase()) ?? null,
    upsert: async (address: Address, patch: Record<string, unknown>) => {
      upsertKeys.push(address)
      const key = address.toLowerCase()
      const next = { ...(records.get(key) ?? {}), ...patch }
      records.set(key, next)
      return next
    },
    /** What note discovery does on a sync pass. */
    discover: (address: Address, phase: string) => {
      records.set(address.toLowerCase(), { sipaAddress: address, phase })
    },
  }
}

describe("stampFundingTx", () => {
  let pending: Map<string, FundingStamp>

  beforeEach(() => {
    pending = new Map()
  })

  it("stamps a record that already exists without touching its phase", async () => {
    const store = makeStore()
    store.discover(SIPA, "sweeping")

    await stampFundingTx(store as never, pending, SIPA, { fundingTxHash: HASH })

    expect(store.records.get(SIPA)).toMatchObject({ phase: "sweeping", fundingTxHash: HASH })
    expect(pending.size).toBe(0)
  })

  it("never blanks a stored field with an undefined stamp value", async () => {
    const store = makeStore()
    store.records.set(SIPA, { sipaAddress: SIPA, phase: "sweeping", tokenSymbol: "DAI" })

    await stampFundingTx(store as never, pending, SIPA, {
      fundingTxHash: HASH,
      tokenSymbol: undefined,
    })

    expect(store.records.get(SIPA)).toMatchObject({ tokenSymbol: "DAI", fundingTxHash: HASH })
  })

  it("keeps the credited token on a record the sweep already restated, and names the sent one", async () => {
    const store = makeStore()
    store.records.set(SIPA, {
      sipaAddress: SIPA,
      phase: "claimed",
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      netAmount: "99899500000000000000",
    })

    await stampFundingTx(store as never, pending, SIPA, {
      fundingTxHash: HASH,
      tokenSymbol: "USDC",
      fundedAmount: "100.5",
      fundedTokenSymbol: "USDC",
    })

    expect(store.records.get(SIPA)).toMatchObject({
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      fundedAmount: "100.5",
      fundedTokenSymbol: "USDC",
      fundingTxHash: HASH,
    })
  })

  it("drains a stashed stamp onto a swept record the same way", async () => {
    const store = makeStore()
    await stampFundingTx(store as never, pending, SIPA, {
      fundingTxHash: HASH,
      tokenSymbol: "USDC",
      fundedAmount: "100.5",
      fundedTokenSymbol: "USDC",
    })

    store.records.set(SIPA, {
      sipaAddress: SIPA,
      phase: "pendingClaim",
      tokenSymbol: "DAI",
      netAmount: "1",
    })
    await drainFundingTxStash(store as never, pending)

    expect(store.records.get(SIPA)).toMatchObject({ tokenSymbol: "DAI", fundedTokenSymbol: "USDC" })
    expect(pending.size).toBe(0)
  })

  it("carries the record's reorg epoch, so the store's fence cannot silently drop the stamp", async () => {
    const store = makeStore()
    store.records.set(SIPA, { sipaAddress: SIPA, phase: "pendingClaim", reorgEpoch: 2 })

    await stampFundingTx(store as never, pending, SIPA, { fundingTxHash: HASH })

    expect(store.records.get(SIPA)).toMatchObject({ reorgEpoch: 2, fundingTxHash: HASH })
  })

  it("writes under the address the record itself stores, not the caller's casing", async () => {
    const store = makeStore()
    store.discover(SIPA, "sweeping")

    await stampFundingTx(store as never, pending, MIXED_CASE_SIPA, { fundingTxHash: HASH })

    expect(store.upsertKeys).toEqual([SIPA])
  })

  it("stashes a hash that beats note discovery rather than losing it", async () => {
    const store = makeStore()

    await stampFundingTx(store as never, pending, SIPA, { fundingTxHash: HASH })

    // Nothing may be created here: the note fields recovery needs are not in hand.
    expect(store.records.size).toBe(0)
    expect(pending.get(SIPA)).toEqual({ fundingTxHash: HASH })
  })

  it("lands the stashed hash on the sync pass that creates the record", async () => {
    const store = makeStore()
    await stampFundingTx(store as never, pending, SIPA, { fundingTxHash: HASH })

    store.discover(SIPA, "broadcast")
    await drainFundingTxStash(store as never, pending)

    expect(store.records.get(SIPA)).toMatchObject({ phase: "broadcast", fundingTxHash: HASH })
    expect(pending.size).toBe(0)
  })

  it("holds a hash whose record is still undiscovered for a later pass", async () => {
    const store = makeStore()
    await stampFundingTx(store as never, pending, SIPA, { fundingTxHash: HASH })
    await stampFundingTx(store as never, pending, OTHER, { fundingTxHash: OTHER_HASH })

    store.discover(OTHER, "broadcast")
    await drainFundingTxStash(store as never, pending)

    expect(store.records.get(OTHER)).toMatchObject({ fundingTxHash: OTHER_HASH })
    expect([...pending]).toEqual([[SIPA, { fundingTxHash: HASH }]])
  })
})
