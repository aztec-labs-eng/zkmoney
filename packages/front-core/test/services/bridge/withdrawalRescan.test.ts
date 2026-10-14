import { beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress, type Hash, type Hex } from "viem"
import type { ScannedWithdrawEvent } from "@obsidion/sdk"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import { WithdrawalStorage } from "../../../src/core/services/bridge/WithdrawalStorage"
import { rebuildWithdrawals } from "../../../src/core/services/bridge/withdrawalRescan"
import { globalEventEmitter } from "../../../src/core/services/GlobalEventEmitter"
import { withdrawalRecipients } from "../../../src/core/services/bridge/withdrawalRecipients"
import { savingsMoveOfWithdrawal } from "../../../src/oxide/savingsMoves"

const RECIPIENT = getAddress(`0x${"b0".repeat(20)}`)
const ESCROW = getAddress(`0x${"e5".repeat(20)}`)
const TIP = 10n ** 17n
const DIRECT_TX = `0x${"11".repeat(32)}` as Hash
const ESCROW_TX = `0x${"22".repeat(32)}` as Hash
const KNOWN_TX = `0x${"33".repeat(32)}` as Hash
const DEPLOYMENT = {
  portal: `0x${"70".repeat(20)}` as Hex,
  l2Token: "0xl2",
}

const EVENTS: ScannedWithdrawEvent[] = [
  {
    txHash: ESCROW_TX,
    blockNumber: 20,
    l1Recipient: ESCROW,
    amount: 100n * 10n ** 18n,
    relayerTip: TIP,
  },
  {
    txHash: DIRECT_TX,
    blockNumber: 10,
    l1Recipient: RECIPIENT,
    amount: 25n * 10n ** 17n,
    relayerTip: TIP,
  },
  {
    txHash: KNOWN_TX,
    blockNumber: 30,
    l1Recipient: RECIPIENT,
    amount: 10n ** 18n,
    relayerTip: TIP,
  },
]

function makeSource(
  events = EVENTS,
  times: Record<number, number | undefined> = { 10: 1_000, 20: 2_000 },
) {
  return {
    headBlock: vi.fn(async () => 40),
    listWithdrawals: vi.fn(async () => events),
    blockTimestampMs: vi.fn(async (block: number) => times[block]),
  }
}

async function newStore(): Promise<WithdrawalStorage> {
  resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
  const store = WithdrawalStorage.get(new InMemoryStorageAdapter())
  await store.load()
  return store
}

describe("rebuildWithdrawals", () => {
  it("joins an in-progress chain catch-up until its rows are written", async () => {
    const store = await newStore()
    let open!: () => void
    const gate = new Promise<number>((resolve) => (open = () => resolve(1_000)))
    const source = makeSource()
    source.blockTimestampMs.mockImplementation(() => gate)
    const endScan = globalEventEmitter.beginSyncCatchUp()
    const rebuild = rebuildWithdrawals({ source, store, tokenSymbol: "DAI" })
    await vi.waitFor(() => expect(source.blockTimestampMs).toHaveBeenCalled())
    endScan()
    expect(globalEventEmitter.isSyncCatchingUp()).toBe(true) // the rescan still holds it
    open()
    await rebuild
    expect(globalEventEmitter.isSyncCatchingUp()).toBe(false)

    // Without a catch-up in progress the rescan never starts one.
    await rebuildWithdrawals({ source: makeSource(), store: await newStore(), tokenSymbol: "DAI" })
    expect(globalEventEmitter.isSyncCatchingUp()).toBe(false)
  })

  beforeEach(() => {
    resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
  })

  it("creates a mined record per unknown burn, oldest first, and leaves stored ones alone", async () => {
    const store = await newStore()
    await store.create({
      localId: "known",
      l2TxHash: KNOWN_TX,
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      phase: "done",
      startTime: 5,
    })
    const source = makeSource()

    const rebuilt = await rebuildWithdrawals({
      source,
      store,
      tokenSymbol: "DAI",
      deployment: DEPLOYMENT,
      now: () => 9_999,
    })

    expect(source.listWithdrawals).toHaveBeenCalledWith(1, 41)
    expect(rebuilt.map((r) => r.l2TxHash)).toEqual([DIRECT_TX, ESCROW_TX])
    expect(store.list()).toHaveLength(3)
    expect(store.get("known")?.phase).toBe("done")

    const direct = store.getByL2TxHash(DIRECT_TX)!
    expect(direct).toMatchObject({
      phase: "l2_mined",
      blockNumber: 10,
      recipient: RECIPIENT,
      amount: "2.5",
      rawAmount: "2500000000000000000",
      relayerTip: TIP.toString(),
      tokenSymbol: "DAI",
      startTime: 1_000,
      deployment: DEPLOYMENT,
      rebuilt: true,
      recipientProvenance: "saved-recipient",
    })
    expect(direct.swapOutput).toBeUndefined()
    expect(withdrawalRecipients(direct).viaEscrow).toBe(false)
  })

  it("rebuilds an escrow burn as a direct record naming the escrow", async () => {
    // The recovered finalization data carries no escrow args.
    const store = await newStore()
    await rebuildWithdrawals({ source: makeSource(), store, tokenSymbol: "DAI" })

    const record = store.getByL2TxHash(ESCROW_TX)!
    expect(record).toMatchObject({ phase: "l2_mined", recipient: ESCROW, startTime: 2_000 })
    expect(record.deployment).toBeUndefined()
    expect(record.swapOutput).toBeUndefined()
    expect(record.skyMove).toBeUndefined()
    expect(withdrawalRecipients(record)).toEqual({
      release: ESCROW,
      final: ESCROW,
      viaEscrow: false,
    })
  })

  it("rebuilds no move from a plain burn", async () => {
    const store = await newStore()
    await rebuildWithdrawals({ source: makeSource(), store, tokenSymbol: "DAI" })
    expect(savingsMoveOfWithdrawal(store.getByL2TxHash(DIRECT_TX)!)).toBeUndefined()
  })

  it("stamps the fallback time on a burn whose block cannot be read, and creates nothing twice", async () => {
    const store = await newStore()
    const source = makeSource(EVENTS, {})
    const report = vi.fn()
    const first = await rebuildWithdrawals({
      source,
      store,
      tokenSymbol: "DAI",
      now: () => 4_242,
      report,
    })
    expect(first.every((r) => r.startTime === 4_242 && r.startTimeEstimated)).toBe(true)
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ tokenSymbol: "DAI", unknown: first.length, created: first }),
    )

    const again = await rebuildWithdrawals({ source, store, tokenSymbol: "DAI", now: () => 4_242 })
    expect(again).toEqual([])
    expect(store.list()).toHaveLength(3)
  })
})
