// An account's one-shot tasks run once their needs are ready, once per session.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createWithdrawals,
  fixed,
  memoryBackend,
  moveExitOffer,
  openDatabase,
  startRuntime,
  type Contacts,
  type MoveRecord,
} from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import { historicImports } from "@obsidion/wallet-features/flows/migration/historicActivityImport"
import { namespaceOf } from "../../src/session/session"
import { testCore } from "../support/page"
import {
  rescanWithdrawals,
  withdrawalRescan,
  type RescanDeps,
  type RescanToken,
} from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { burn, feedOf, HOUR, NOW } from "../../../front-core/test/engine/feedFixtures"
import { flush, later, onceSteps, sessions, table } from "../../../front-core/test/engine/taskTable"

const WALLET = { node: "node" } as unknown as ObsidionWallet
const ADDRESS = `0x${"0a".repeat(32)}`
const ACCOUNT = { getAddress: () => ({ toString: () => ADDRESS }) } as unknown as ObsidionAccount
const TOKEN = { symbol: "DAI" } as unknown as TokenService
/** What a rescan that read every burn answers. */
const READ = { records: [], owed: [], complete: true, unsaved: false }
/** What one that left a burn to a later pass answers. */
const short = (unsaved: boolean) => ({ ...READ, complete: false, unsaved })
const ends: (() => void)[] = []
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  for (const end of ends.splice(0)) end()
  vi.useRealTimers()
})

/** Sessions whose milestones are all reached. */
function harness() {
  const h = sessions(startRuntime, { after: async () => true, reached: () => false })
  ends.push(h.end)
  return h
}

describe("the account's one-shot rescans and imports", () => {
  it("rescans Main's withdrawals once per session, once the token is ready", async () => {
    const h = harness()
    const token = later<TokenService>("token")
    const rescan = vi.fn(async () => READ)
    const { task } = withdrawalRescan(
      {
        wallet: fixed("wallet", WALLET),
        account: fixed("account", ACCOUNT),
        token: token.service,
      },
      rescan,
      async () => [],
    )
    h.tasks.push(task)
    await table(
      onceSteps(h, () => token.ready(TOKEN)),
      () => rescan.mock.calls.length,
    )
    expect(rescan).toHaveBeenLastCalledWith(WALLET, ADDRESS, [{ tokenService: TOKEN }])
  })

  /** A session's rescan over `rescan`, and what it says of the burns read. */
  const rescanTask = (rescan: ReturnType<typeof rescanWithdrawals>) =>
    withdrawalRescan(
      {
        wallet: fixed("wallet", WALLET),
        account: fixed("account", ACCOUNT),
        token: fixed("token", TOKEN),
      },
      rescan,
      async () => [],
    )
  const answers = () => vi.fn<ReturnType<typeof rescanWithdrawals>>()
  /** The longest that internal-docs/bridge/withdrawals.md has the first retry wait. */
  const RETRIED_BY_MS = 30_000
  /** The longest it has any retry wait. */
  const RETRIED_AT_MOST_MS = 10 * 60_000

  it.each([
    ["failed", answers().mockRejectedValueOnce(new Error("node down")), false],
    ["left a burn its record names unread", answers().mockResolvedValueOnce(short(false)), true],
    ["left a burn it verified with no record", answers().mockResolvedValueOnce(short(true)), false],
  ])(
    "runs again after a pass that %s, and says the withdrawals are read once each verified one is saved",
    async (_, rescan, read) => {
      const h = harness()
      const { task, rescanned } = rescanTask(rescan.mockResolvedValue(READ))
      h.tasks.push(task)
      h.start()
      await flush()
      expect(rescan).toHaveBeenCalledOnce()
      expect(rescanned.get()).toBe(read)

      await vi.advanceTimersByTimeAsync(RETRIED_BY_MS)
      expect(rescan).toHaveBeenCalledTimes(2)
      expect(rescanned.get()).toBe(true)
    },
  )

  it("says the withdrawals are unread again once a retry verifies one it cannot save", async () => {
    const h = harness()
    const rescan = answers()
      .mockResolvedValue(READ)
      .mockResolvedValueOnce(short(false))
      .mockResolvedValueOnce(short(true))
    const { task, rescanned } = rescanTask(rescan)
    h.tasks.push(task)
    h.start()
    await flush()
    expect(rescanned.get()).toBe(true)

    await vi.advanceTimersByTimeAsync(RETRIED_BY_MS)
    expect(rescan).toHaveBeenCalledTimes(2)
    expect(rescanned.get()).toBe(false)

    await vi.advanceTimersByTimeAsync(RETRIED_AT_MOST_MS)
    expect(rescan).toHaveBeenCalledTimes(3)
    expect(rescanned.get()).toBe(true)
  })

  it("waits out in the next page load what a pass left to wait, with the withdrawals unread till then", async () => {
    const h = harness()
    h.tasks.push(rescanTask(answers().mockResolvedValue(short(false))).task)
    h.start()
    await flush()
    h.stop()

    const rescan = answers().mockResolvedValue(READ)
    const { task, rescanned } = rescanTask(rescan)
    h.tasks.splice(0, h.tasks.length, task)
    h.start()
    await flush()
    expect(rescan).not.toHaveBeenCalled()
    expect(rescanned.get()).toBe(false)

    await vi.advanceTimersByTimeAsync(RETRIED_BY_MS)
    expect(rescan).toHaveBeenCalledOnce()
    expect(rescanned.get()).toBe(true)
  })

  it("rebuilds a move out's burn on a fresh device, so its release that never came offers the finalize", async () => {
    const h = harness()
    const withdrawals = createWithdrawals({ db: openDatabase(memoryBackend()), now: Date.now })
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
      if (token.tuple !== shares) return READ
      const { record } = await withdrawals.adopt({ ...burned, networkId: "0xnet" })
      return { ...READ, records: [record] }
    }
    h.tasks.push(
      withdrawalRescan(
        {
          wallet: fixed("wallet", WALLET),
          account: fixed("account", ACCOUNT),
          token: fixed("token", TOKEN),
        },
        rescanWithdrawals({} as RescanDeps, scan),
        async () => [{ tokenService: TOKEN, tuple: shares }],
      ).task,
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
    const { records } = await withdrawals.list.get()
    const [item] = feedOf({ moves: [replayed], withdrawals: [...records] }).items
    if (item?.kind !== "move") throw new Error("the feed shows no move")
    expect(moveExitOffer(item, { recoverable: true, runnable: true }, NOW)).toBe("finalize")
  })

  it("imports the account's retired activity and contacts once per session, once the wallet is ready", async () => {
    const h = harness()
    const wallet = later<ObsidionWallet>("wallet")
    const activity = vi.fn(async () => null)
    const contacts = vi.fn<(storageId: string, contacts: unknown) => Promise<number>>(async () => 0)
    const account = { storageId: "acct", contacts: {} as Contacts }
    const own = { ...testCore(), namespace: namespaceOf("acct") }
    h.tasks.push(...historicImports(wallet.service, account, own as never, { activity, contacts }))
    await table(
      onceSteps(h, () => wallet.ready(WALLET)),
      () => activity.mock.calls.length,
    )
    expect(contacts).toHaveBeenCalledTimes(2)
    expect(contacts).toHaveBeenLastCalledWith("acct", account.contacts)
    expect(activity).toHaveBeenLastCalledWith("acct")
  })
})
