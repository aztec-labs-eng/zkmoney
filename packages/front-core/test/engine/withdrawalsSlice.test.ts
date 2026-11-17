// @vitest-environment node
/**
 * A Session's withdrawals slice over the real core: its Store opens ahead of the core's, the
 * account's rescan waits for the boot's milestones, and a burn resumes after a page dies mid-phase
 * or a reorg takes it back.
 */
import { createPace } from "@obsidion/core/cadence"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import {
  canSelfFinalizeWithdrawal,
  WITHDRAWAL_DELAYED_THRESHOLD_MS,
} from "../../src/core/services/bridge/withdrawalPhases"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import { createCatchUp } from "../../src/engine/catchUp"
import { openDatabase } from "../../src/engine/database"
import { moveExitOffer } from "../../src/engine/feedRules"
import { memoryBackend } from "../../src/engine/memoryBackend"
import type { MoveRecord } from "../../src/engine/moveTransition"
import { startRuntime, type Runtime, type Task } from "../../src/engine/runtime"
import { fixed } from "../../src/engine/service"
import { openSessionCore } from "../../src/engine/sessionCore"
import { memoryStore } from "../../src/engine/store"
import {
  rescanWithdrawals,
  withdrawalsSlice,
  withdrawalTasks,
  type AccountRescan,
  type RescanDeps,
  type RescanToken,
} from "../../src/engine/withdrawalsSlice"
import type { TrackerRails } from "../../src/engine/withdrawalTracker"
import { burn, feedOf, HOUR, NOW } from "./feedFixtures"
import { flush, later, sessions, table } from "./taskTable"

const BURN = `0x${"11".repeat(32)}` as Hex
const WITHDRAWAL_ID = `0x${"ab".repeat(32)}` as Hex
const SELF_FINALIZE = `0x${"f1".repeat(32)}` as Hex
const RELEASE = `0x${"ef".repeat(32)}` as Hex
const ADDRESS = `0x${"0a".repeat(32)}`
const ACCOUNT = { getAddress: () => ({ toString: () => ADDRESS }) } as unknown as ObsidionAccount
const TOKEN = { symbol: "DAI" } as unknown as TokenService
const DEPLOYMENT = { portal: `0x${"aa".repeat(20)}` as Hex, l2Token: `0x${"0b".repeat(32)}` }

/** The node's and L1's answers for the burn, which a test moves as the chain does. */
const chain = { status: TxStatus.PROVEN, spent: false }
const WALLET = {
  networkId: "0xnet",
  node: { getTxReceipt: async () => ({ status: chain.status, blockNumber: 100 }) },
  pxe: { sync: async () => {} },
} as unknown as ObsidionWallet
const rails = async (): Promise<TrackerRails> => ({
  deployment: DEPLOYMENT,
  finalizationReader: {
    isSpent: async () => chain.spent,
    resolveL1TxHash: async () => RELEASE,
  },
})

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
  Object.assign(chain, { status: TxStatus.PROVEN, spent: false })
  vi.useRealTimers()
})

/** A page's Session over `backend`: the slice made first, as the web's is, then the core. */
function open(backend = memoryBackend()) {
  const db = openDatabase(backend)
  const now = () => Date.now()
  const slice = withdrawalsSlice({ db, now, wallet: fixed("wallet", WALLET), rails })
  return openSessionCore({
    db,
    now,
    sinceLoad: () => performance.now(),
    catchUp: createCatchUp(),
    account: true,
    slice,
  })
}
type Session = ReturnType<typeof open>

function run(session: Session, tasks: Task[]): Runtime {
  const runtime = startRuntime(tasks, {
    db: openDatabase(memoryBackend()),
    milestones: session.milestones,
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  ends.push(() => runtime.stop())
  return runtime
}

/** A burn mined in `session`, then patched with `fields`. */
async function seedBurn(session: Session, fields: Partial<WithdrawalRecord>) {
  await session.withdrawals.ready
  await session.withdrawals.create({
    localId: "w1",
    networkId: "0xnet",
    recipient: `0x${"b0".repeat(20)}`,
    recipientProvenance: "saved-recipient",
    amount: "1",
    tokenSymbol: "DAI",
    phase: "submitting",
    startTime: Date.now() - HOUR,
  })
  await session.withdrawals.apply("w1", {
    type: "mined",
    l2TxHash: BURN,
    blockNumber: 100,
    rawAmount: "1",
  })
  await session.withdrawals.apply("w1", { type: "patch", fields })
}

const taskOf = (session: Session, name: string, rescan?: Omit<AccountRescan, "account">) =>
  withdrawalTasks(session, {
    wallet: fixed("wallet", WALLET),
    onOutcome: () => {},
    rescan: rescan && { account: fixed("account", ACCOUNT), ...rescan },
  }).find((task) => task.name === name)!

describe("withdrawalsSlice", () => {
  it("opens its Store when made, so its reads queue ahead of the core Stores'", async () => {
    const backend = memoryBackend()
    const reads: string[] = []
    const { getMany } = backend
    backend.getMany = (keys) => {
      reads.push(...keys)
      return getMany(keys)
    }
    const session = open(backend)
    await Promise.all([session.withdrawals.ready, session.operations.ready])

    expect(reads[0]).toMatch(/withdrawals/)
  })

  it("runs the account's rescan once per session, after the first balance and the deposits' replay", async () => {
    vi.useFakeTimers()
    const session = open()
    const h = sessions(startRuntime, session.milestones)
    ends.push(h.end)
    const token = later<TokenService>("token")
    const rescan = vi.fn(async () => [])
    h.tasks.push(
      taskOf(session, "withdrawalRescan", {
        token: token.service,
        run: rescan,
        shares: async () => [],
      }),
    )

    await table(
      [
        ["start, the token pending", h.start, 0, 0],
        ["the token is ready", () => token.ready(TOKEN), 0, 0],
        ["the first balance", () => session.milestones.mark("firstBalance"), 0, 0],
        ["the deposits replayed", () => session.milestones.mark("depositsReplayed"), 0, 1],
        ["hidden", h.hide, 60_000, 1],
        ["show", h.show, 60_000, 1],
        ["stop", h.stop, 60_000, 1],
        ["restart", h.start, 0, 2],
      ],
      () => rescan.mock.calls.length,
    )
  })

  it("rebuilds a move out's burn on a fresh device, so its release that never came offers the finalize", async () => {
    vi.useFakeTimers()
    const session = open()
    const h = sessions(startRuntime)
    ends.push(h.end)
    const shares = { l2Token: `0x${"0b".repeat(32)}` } as NonNullable<RescanToken["tuple"]>
    const l2TxHash = `0x${"b1".repeat(32)}` as const
    // The chain's burns, by the token burned: the move out burned Savings' share token.
    const burned = burn({
      localId: "rebuilt",
      l2TxHash,
      phase: "finalizing_l1",
      startTime: NOW - 2 * HOUR,
      phaseEnteredAt: NOW - 2 * HOUR,
      endTime: undefined,
    })
    const scan: Parameters<typeof rescanWithdrawals>[1] = async (_deps, _wallet, _owner, token) => {
      if (token.tuple !== shares) return []
      return [(await session.withdrawals.adopt({ ...burned, networkId: "0xnet" })).record]
    }
    h.tasks.push(
      taskOf(session, "withdrawalRescan", {
        token: fixed("token", TOKEN),
        run: rescanWithdrawals({} as RescanDeps, scan),
        shares: async () => [{ tokenService: TOKEN, tuple: shares }],
      }),
    )
    h.start()
    await flush()

    const replayed = {
      id: "m1",
      holdingId: "fea-sky",
      rail: "skyEscrow",
      direction: "out",
      amount: 90n,
      nonce: `0x${"01".repeat(32)}`,
      scanFrom: 7n,
      phase: "burned",
      startTime: NOW - 2 * HOUR,
      replayedFrom: l2TxHash,
    } as MoveRecord
    const { records } = session.withdrawals.list.get()
    const [item] = feedOf({ moves: [replayed], withdrawals: [...records] }).items
    if (item?.kind !== "move") throw new Error("the feed shows no move")
    expect(moveExitOffer(item, { recoverable: true, runnable: true }, NOW)).toBe("finalize")
  })

  it("resumes a burn a killed page left finalizing to done, and offers no second release", async () => {
    const backend = memoryBackend()
    // The page sent its own finalize once the relayer was late, then died before L1 released.
    await seedBurn(open(backend), {
      phase: "finalizing_l1",
      phaseEnteredAt: Date.now() - WITHDRAWAL_DELAYED_THRESHOLD_MS - 1,
      withdrawalId: WITHDRAWAL_ID,
      finalizeTxHash: SELF_FINALIZE,
    })

    const page = open(backend)
    await page.withdrawals.ready
    expect(canSelfFinalizeWithdrawal((await page.withdrawals.get("w1"))!, Date.now())).toBe(false)

    chain.spent = true
    await run(page, [page.withdrawalTracker]).wake(page.withdrawalTracker)

    expect(await page.withdrawals.get("w1")).toMatchObject({
      phase: "done",
      l1TxHash: RELEASE,
      finalizeTxHash: SELF_FINALIZE,
    })
  })

  it("reopens the operation and the withdrawal of a burn a reorg took back to the mempool", async () => {
    const session = open()
    await session.operations.ready
    await session.operations.begin({ operationId: "burn", flow: "withdraw", summary: "" })
    await session.operations.apply("burn", { type: "sent", txHash: BURN })
    await session.operations.apply("burn", { type: "settled", at: Date.now() })
    await seedBurn(session, { phase: "finalizing_l1", withdrawalId: WITHDRAWAL_ID })
    const reorg = taskOf(session, "reorg")

    chain.status = TxStatus.PENDING
    await run(session, [session.withdrawalTracker, reorg]).wake(reorg)

    expect((await session.operations.get("burn"))?.state).toBe("sent")
    expect(await session.withdrawals.get("w1")).toMatchObject({
      phase: "awaiting_proven",
      reorgEpoch: 1,
    })
  })
})
