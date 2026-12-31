// The app reads the account's withdrawals again while it is in front, so one made on another
// device reaches Activity without a new sign-in.
import { createPace } from "@obsidion/core/cadence"
import {
  createWithdrawals,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import type { ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import {
  rescanWithdrawals,
  withdrawalRescan,
  type RescanDeps,
  type RescanToken,
} from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  WITHDRAWAL_RECHECK_GAP_MS as GAP,
  WITHDRAWAL_RECHECK_MS as EVERY,
  withdrawalRecheck,
} from "../src/app/withdrawalRecheck"

const ACCOUNT = { getAddress: () => ({ toString: () => "0xowner" }) } as unknown as ObsidionAccount
const NEEDS = {
  wallet: fixed("wallet", {} as ObsidionWallet),
  account: fixed("account", ACCOUNT),
  token: fixed("token", {} as TokenService),
}
const stops: (() => void)[] = []
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A Savings share token whose every read fails. */
const FAILING_SHARE = { tokenService: {}, tuple: { l2Token: "0xshare" } } as RescanToken

const burn = (n: number): WithdrawalRecord =>
  ({
    localId: `w${n}`,
    networkId: "0xnet",
    l2TxHash: `0x${n.toString(16).padStart(64, "0")}`,
    recipient: `0x${"e1".repeat(20)}`,
    amount: "7",
    tokenSymbol: "DAI",
    phase: "l2_mined",
    startTime: Date.now(),
  } as WithdrawalRecord)

/** A Session's rescan and recheck over one chain, and the passes each read of it makes. */
function session(shares: () => Promise<RescanToken[]> = async () => []) {
  const withdrawals = createWithdrawals({ db: openDatabase(memoryBackend()), now: Date.now })
  const chain: WithdrawalRecord[] = []
  const reads = { passes: 0, held: undefined as Promise<void> | undefined }
  const scan: Parameters<typeof rescanWithdrawals>[1] = async (_deps, _wallet, _owner, token) => {
    reads.passes++
    await reads.held
    if (token.tuple) throw new Error("the share token's read failed")
    const created: WithdrawalRecord[] = []
    for (const burned of [...chain]) {
      const { record, adopted } = await withdrawals.adopt({ ...burned, networkId: "0xnet" })
      if (adopted) created.push(record)
    }
    return created
  }
  const rescans = () => rescanWithdrawals({} as RescanDeps, scan)
  const first = rescans()
  const visible = memoryStore(true)
  const runtime = startRuntime(
    [
      withdrawalRescan(NEEDS, first, shares).task,
      withdrawalRecheck(NEEDS, { first, fresh: rescans, shares, now: Date.now }),
    ],
    {
      db: openDatabase(memoryBackend()),
      milestones: { after: async () => true, reached: () => false },
      visible: visible.readonly,
      pace: createPace(),
      now: () => Date.now(),
      sinceLoad: () => performance.now(),
    },
  )
  stops.push(() => runtime.stop())
  const listed = async () => (await withdrawals.list.get()).records.map((r) => r.localId).sort()
  return { chain, reads, listed, hide: () => visible.set(false), show: () => visible.set(true) }
}

describe("withdrawalRecheck", () => {
  it("lists another device's withdrawal within one recheck in front, and at once back in front", async () => {
    const s = session()
    await vi.advanceTimersByTimeAsync(0)
    s.chain.push(burn(1))
    await vi.advanceTimersByTimeAsync(EVERY - 1_000)
    expect(await s.listed(), "before the recheck").toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await s.listed(), "at the recheck").toEqual(["w1"])

    s.hide()
    s.chain.push(burn(2))
    await vi.advanceTimersByTimeAsync(4 * EVERY)
    expect(await s.listed(), "hidden").toEqual(["w1"])
    s.show()
    await vi.advanceTimersByTimeAsync(0)
    expect(await s.listed(), "back in front").toEqual(["w1", "w2"])

    s.hide()
    s.chain.push(burn(3))
    await vi.advanceTimersByTimeAsync(GAP / 2)
    s.show()
    await vi.advanceTimersByTimeAsync(0)
    expect(await s.listed(), "back in front within a minute of the last read").toEqual(["w1", "w2"])
    await vi.advanceTimersByTimeAsync(EVERY)
    expect(await s.listed(), "at the next recheck").toEqual(["w1", "w2", "w3"])
  })

  it("never reads the chain twice at once: it joins the Session's rescan, and the pass hiding cut off", async () => {
    const s = session()
    let release = () => {}
    s.reads.held = new Promise((resolve) => (release = resolve))
    s.chain.push(burn(1))
    await vi.advanceTimersByTimeAsync(0)
    expect(s.reads.passes, "the Session's rescan and the first recheck").toBe(1)

    s.hide()
    await vi.advanceTimersByTimeAsync(EVERY)
    s.show()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.reads.passes, "back in front, the pass still running").toBe(1)

    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(await s.listed()).toEqual(["w1"])
    await vi.advanceTimersByTimeAsync(EVERY)
    expect(s.reads.passes, "the next recheck").toBe(2)
  })

  it("reads again a minute after a read that hiding cut off ended while hidden", async () => {
    const s = session()
    let release = () => {}
    s.reads.held = new Promise((resolve) => (release = resolve))
    await vi.advanceTimersByTimeAsync(0)
    s.hide()
    await vi.advanceTimersByTimeAsync(0)
    release()
    await vi.advanceTimersByTimeAsync(0)
    s.chain.push(burn(1))
    await vi.advanceTimersByTimeAsync(GAP)
    s.show()
    await vi.advanceTimersByTimeAsync(0)
    expect(await s.listed()).toEqual(["w1"])
  })

  it("reads on time after the clock is set back", async () => {
    const s = session()
    await vi.advanceTimersByTimeAsync(0)
    vi.setSystemTime(Date.now() - 2 * EVERY)
    s.chain.push(burn(1))
    await vi.advanceTimersByTimeAsync(EVERY)
    expect(await s.listed()).toEqual(["w1"])
  })

  it("reads the chain again after a first read whose share tokens failed to load", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    // The sign-in rescan's first load and the recheck's both fail.
    let loads = 0
    const s = session(async () => {
      if (loads++ < 2) throw new Error("the holdings read failed")
      return []
    })
    await vi.advanceTimersByTimeAsync(GAP)
    s.chain.push(burn(1))
    await vi.advanceTimersByTimeAsync(EVERY)
    expect(await s.listed()).toEqual(["w1"])
  })

  it("holds a return off for a minute after a read whose share tokens failed to load", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    let loads = 0
    const s = session(async () => {
      loads++
      throw new Error("the holdings read failed")
    })
    await vi.advanceTimersByTimeAsync(0)
    const before = loads
    expect(before, "the Session's load and the first recheck's").toBe(2)
    s.hide()
    s.show()
    await vi.advanceTimersByTimeAsync(0)
    expect(loads, "back in front within a minute of the failed load").toBe(before)
  })

  it("keeps reading Main while a share token's read fails every time", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const s = session(async () => [FAILING_SHARE])
    await vi.advanceTimersByTimeAsync(0)
    const passes = s.reads.passes
    s.hide()
    s.show()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.reads.passes, "back in front within a minute of the failed read").toBe(passes)

    s.chain.push(burn(1))
    await vi.advanceTimersByTimeAsync(EVERY)
    expect(await s.listed()).toEqual(["w1"])
  })
})
