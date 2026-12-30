// The Wallet's $0 is known once the account's past deposits are read, and a balance above $0 waits
// for them no longer than front-core's own wait.
import {
  createMilestones,
  memoryStore,
  type BalanceEntry,
  type RecordSet,
} from "@obsidion/front-core/headless"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { followDepositsReplay } from "../src/app/depositsReplay"
import { accountBalance } from "../src/app/session"

const MAIN = { scope: "s", token: "t", address: "0xme" }
const DAI = { symbol: "DAI", decimals: 18 }
/** The Session opened at 10, and the balance was read after it. */
const OPENED = 10
const READ_AT = 20
/** Past front-core's one-minute wait for the replay. */
const OVERDUE_MS = 61_000

/** An account that opens with `atomic` read, as the Session wires it, on real milestones. */
function opened(atomic: bigint, isNew = false) {
  const milestones = createMilestones({
    catchUp: { status: memoryStore(false).readonly, begin: () => () => {} },
    sinceLoad: () => 0,
  })
  const replay = followDepositsReplay(milestones)
  const entry: BalanceEntry = { scope: MAIN.scope, token: MAIN.token, atomic, readAt: READ_AT }
  const balances = memoryStore<RecordSet<BalanceEntry>>({
    records: [entry],
    loaded: true,
    failed: false,
  })
  const balance = accountBalance(
    {
      balances: balances.readonly,
      deposits: memoryStore({ records: [] }).readonly,
      replay: replay.state,
      readsFrom: memoryStore(OPENED).readonly,
    },
    { ...MAIN, isNew, display: DAI },
  )
  milestones.mark("firstBalance")
  replay.start(new AbortController().signal)
  return { balance, marks: replay.milestones }
}

describe("the Wallet's balance while past deposits are read", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it("knows no $0 while the deposit scan keeps failing, then once the replay ran", async () => {
    const { balance, marks } = opened(0n)
    expect(balance.get()).toEqual({ atomic: "0", ...DAI, complete: false, rebuilding: true })
    await vi.advanceTimersByTimeAsync(OVERDUE_MS)
    expect(balance.get()).toEqual({ atomic: "0", ...DAI, complete: false, rebuilding: true })
    marks.mark("depositsReplayed")
    expect(balance.get()).toEqual({ atomic: "0", ...DAI, complete: true })
  })

  it("stops waiting for a scan that keeps failing when the balance holds money", async () => {
    const { balance } = opened(5n)
    expect(balance.get()).toEqual({ atomic: "5", ...DAI, complete: false })
    await vi.advanceTimersByTimeAsync(OVERDUE_MS)
    expect(balance.get()).toEqual({ atomic: "5", ...DAI, complete: true })
  })

  it("knows a new account's $0 at once", async () => {
    const { balance } = opened(0n, true)
    expect(balance.get()).toEqual({ atomic: "0", ...DAI, complete: false })
    await vi.advanceTimersByTimeAsync(OVERDUE_MS)
    expect(balance.get()).toEqual({ atomic: "0", ...DAI, complete: true })
  })
})
