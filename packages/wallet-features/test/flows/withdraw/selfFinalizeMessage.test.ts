/**
 * The user releases one message of a withdrawal from their own L1 wallet: the exit freezes it as it
 * opens, and what became of the submission is kept on it, so a wallet that opens again knows
 * whether to offer the release again.
 */
import { BaseError, ExecutionRevertedError, formatUnits, type Address, type Hex } from "viem"
import { describe, expect, it } from "vitest"
import {
  burnSeen,
  canSelfFinalizeWithdrawal,
  createWithdrawals,
  memoryBackend,
  openDatabase,
  withdrawalRecord,
  WITHDRAWAL_DELAYED_THRESHOLD_MS,
  type HelperPageChannelParams,
  type L1ExitChannel,
  type ManualRelease,
  type ReleaseTarget,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  openRelease,
  selfFinalize,
  type SelfFinalizeOptions,
} from "../../../src/flows/withdraw/selfFinalize"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const [BURN, ID_1, ID_2] = ["0a", "1d", "2d"].map(hash)
const [BEFORE, SENT, RETRY, NEWER] = ["5d", "5e", "5f", "6a"].map(hash)
const [PORTAL, EXECUTOR, RECIPIENT] = ["cc", "e1", "dd"].map(address)
const NOW = 10_000_000_000
const DECIMALS = 2
/** What each message takes, raw. */
const AMOUNTS: Record<Hex, string> = { [ID_1]: "300", [ID_2]: "450" }
const raise = (error: Error): never => {
  throw error
}
const inTokens = (raw: bigint | string) => formatUnits(BigInt(raw), DECIMALS)

type OnReplaced = NonNullable<Parameters<L1ExitChannel["waitForReceipt"]>[1]>

/** A burn of `ids` past its delay, over a chain and an L1 wallet a test moves. */
async function burnOf(ids: readonly Hex[], fields: Partial<WithdrawalRecord> = {}) {
  const backend = memoryBackend()
  const l1 = {
    /** The messages the portal reads released. */
    spent: new Set<Hex>(),
    /** The messages it does not answer for, where several are asked at once. */
    unread: new Set<Hex>(),
    /** Whether that read fails whole. */
    down: false,
    /** Times the tracker was woken. */
    woken: 0,
    /** What the wallet was asked to send. */
    sent: [] as Hex[],
    /** What sending answers. */
    send: () => [SENT, RETRY][l1.sent.length - 1] ?? NEWER,
    /** The wait for what the wallet sent. */
    receipt: (async () => true) as L1ExitChannel["waitForReceipt"],
    /** The summary the user signs under. */
    summary: undefined as HelperPageChannelParams["display"] | undefined,
    /** The message the call that comes back releases. */
    built: (target: ReleaseTarget) => target.withdrawalId!,
  }
  const open = async () => {
    const store = createWithdrawals({ db: openDatabase(backend), now: () => NOW })
    await store.all()
    const page = {
      config: { l1ChainId: 1 },
      platform: {
        l1: {
          viaHelperPage: () => true,
          helperPageChannel: ({ destination, display }: HelperPageChannelParams) => {
            l1.summary = display
            return {
              target: destination,
              sendTransaction: async (_to: Address, data: Hex) => {
                l1.sent.push(data)
                return l1.send()
              },
              waitForReceipt: (...args: Parameters<L1ExitChannel["waitForReceipt"]>) =>
                l1.receipt(...args),
            }
          },
        },
      },
      chain: {
        l1Client: () => ({
          readContract: async ({ args: [id] }: { args: [Hex] }) => l1.spent.has(id),
          multicall: async ({ contracts }: { contracts: { args: [Hex] }[] }) =>
            contracts.map(({ args: [id] }) => {
              const error = new Error("no answer")
              if (l1.down) throw error
              return l1.unread.has(id)
                ? { status: "failure", error }
                : { status: "success", result: l1.spent.has(id) }
            }),
        }),
      },
    }
    const wake = async () => void l1.woken++
    const session = { withdrawals: store, page, wake } as unknown as SelfFinalizeOptions["session"]
    const attempted: ReleaseTarget[] = []
    const record = async () => (await store.get("w1"))!
    return {
      store,
      record,
      /** The exit as it opens: confirming it releases the message it froze, or notes that it failed. */
      exit: async () => {
        const burn = await record()
        const target = await openRelease(burn, attempted, session)
        const confirm = () =>
          selfFinalize(burn, target, null, {
            session,
            stubBuilder: async (to, frozen) => async () => {
              const withdrawalId = l1.built(frozen)
              return { to, data: "0x", withdrawalId }
            },
          }).catch((error: unknown) => {
            attempted.push(target)
            throw error
          })
        return { target, confirm }
      },
      /** L1's release of `withdrawalId`, as the tracker saves it. */
      released: async (withdrawalId: Hex) => {
        l1.spent.add(withdrawalId)
        const seen = burnSeen(await record())
        await store.apply("w1", { type: "messageReleased", withdrawalId, ...seen })
      },
    }
  }
  const wallet = await open()
  const total = inTokens(ids.reduce((sum, id) => sum + BigInt(AMOUNTS[id]), 0n))
  const record: WithdrawalRecord = {
    ...withdrawalRecord({
      localId: "w1",
      networkId: "0xnet",
      phase: "finalizing_l1",
      phaseEnteredAt: NOW - WITHDRAWAL_DELAYED_THRESHOLD_MS,
      l2TxHash: BURN,
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: total,
      tokenSymbol: "DAI",
      tokenDecimals: DECIMALS,
      startTime: 1_000,
      deployment: { portal: PORTAL, l2Token: hash("0b"), executor: EXECUTOR },
    }),
    messages: ids.map((withdrawalId) => ({
      withdrawalId,
      amount: AMOUNTS[withdrawalId],
      released: false,
    })),
    ...fields,
  }
  await wallet.store.create({ ...record, networkId: "0xnet" })
  return { ...wallet, backend, l1, open, total }
}

const offered = async ({ record }: { record: () => Promise<WithdrawalRecord> }) =>
  canSelfFinalizeWithdrawal(await record(), NOW)

describe("releasing one message of a withdrawal by hand", () => {
  it("names that message's amount to the user who signs, and offers the next after it", async () => {
    const wallet = await burnOf([ID_1, ID_2])
    const { l1, total } = wallet
    for (const id of [ID_1, ID_2]) {
      await (await wallet.exit()).confirm()
      const { Amount } = Object.fromEntries(l1.summary!.lines)
      expect(Amount).toContain(inTokens(AMOUNTS[id]))
      expect(Amount).not.toContain(total)
    }
    expect(await offered(wallet)).toBe(false)
  })

  it("ends with no hash once a relayer releases that one, and offers the next after it", async () => {
    const wallet = await burnOf([ID_1, ID_2])
    const { l1 } = wallet
    const { confirm } = await wallet.exit()
    await wallet.released(ID_1)
    expect(await confirm()).toBeUndefined()
    expect(l1.sent).toEqual([])
    expect(l1.woken).toBe(1)
    expect((await wallet.exit()).target.withdrawalId).toBe(ID_2)
  })

  it("ends so too where L1 does not say whether another is left", async () => {
    const wallet = await burnOf([ID_1, ID_2])
    const { l1 } = wallet
    const { confirm } = await wallet.exit()
    for (const id of [ID_1, ID_2]) l1.spent.add(id)
    l1.unread.add(ID_2)
    expect(await confirm()).toBeUndefined()
    l1.down = true
    expect(await confirm()).toBeUndefined()

    l1.down = false
    l1.unread.clear()
    await expect(confirm()).rejects.toMatchObject({ code: "withdraw.alreadyReleased" })
  })

  it("ends so too where the relayer won once the user's own was sent", async () => {
    const wallet = await burnOf([ID_1, ID_2])
    wallet.l1.receipt = async () => {
      wallet.l1.spent.add(ID_1)
      return false
    }
    expect(await (await wallet.exit()).confirm()).toBeUndefined()
    expect((await wallet.exit()).target.withdrawalId).toBe(ID_2)
  })

  it("refuses a call built for another message before the wallet is asked to sign it", async () => {
    const wallet = await burnOf([ID_1, ID_2])
    const before = await wallet.record()
    wallet.l1.built = () => ID_2
    await expect((await wallet.exit()).confirm()).rejects.toMatchObject({ code: "invariant" })
    expect(wallet.l1.sent).toEqual([])
    expect(await wallet.record()).toEqual(before)
  })
})

describe("opening the exit of a withdrawal of several messages", () => {
  it("offers one the record holds as released once L1 took that back", async () => {
    const wallet = await burnOf([ID_1, ID_2])
    for (const id of [ID_1, ID_2]) await wallet.released(id)
    wallet.l1.spent.delete(ID_2)
    expect((await wallet.exit()).target.withdrawalId).toBe(ID_2)
  })

  it("offers none that L1 did not answer for", async () => {
    const wallet = await burnOf([ID_1, ID_2])
    const { unread, spent } = wallet.l1
    unread.add(ID_1)
    expect((await wallet.exit()).target.withdrawalId).toBe(ID_2)
    spent.add(ID_2)
    await expect(wallet.exit()).rejects.toMatchObject({ code: "withdraw.releaseUnread" })
    spent.clear()
    wallet.l1.down = true
    await expect(wallet.exit()).rejects.toMatchObject({ code: "withdraw.releaseUnread" })
    expect(wallet.l1.woken).toBe(0)
  })

  it("leaves to a relayer those of a link's burn that kept no request", async () => {
    const wallet = await burnOf([ID_1, ID_2], { source: "paylink" })
    await expect(wallet.exit()).rejects.toMatchObject({ code: "withdraw.linkRelayerOnly" })
  })

  it("ends once L1 released them all, and has the tracker read that", async () => {
    const wallet = await burnOf([ID_1, ID_2])
    for (const id of [ID_1, ID_2]) wallet.l1.spent.add(id)
    await expect(wallet.exit()).rejects.toMatchObject({ code: "withdraw.alreadyReleased" })
    expect(wallet.l1.woken).toBe(1)
  })

  const reverted = new BaseError("estimate", {
    cause: new ExecutionRevertedError({ message: "refused" }),
  })
  it.each<[string, (l1: Awaited<ReturnType<typeof burnOf>>["l1"]) => void]>([
    ["has no recovery data", (l1) => (l1.built = () => raise(new Error("no recovery event")))],
    ["reverts as its gas is estimated", (l1) => (l1.send = () => raise(reverted))],
    ["reverts", (l1) => (l1.receipt = async () => false)],
    ["stays unconfirmed", (l1) => (l1.receipt = async () => raise(new Error("timed out")))],
  ])("takes its messages in turn while each release %s", async (_, failing) => {
    const wallet = await burnOf([ID_1, ID_2])
    failing(wallet.l1)
    const opened: Hex[] = []
    for (let i = 0; i < 4; i++) {
      const { target, confirm } = await wallet.exit()
      opened.push(target.withdrawalId!)
      await expect(confirm()).rejects.toThrow()
    }
    expect(opened).toEqual([ID_1, ID_2, ID_1, ID_2])
  })
})

it("opens the exit of a withdrawal of one message without asking L1", async () => {
  const wallet = await burnOf([ID_1])
  wallet.l1.down = true
  expect((await wallet.exit()).target.withdrawalId).toBe(ID_1)
})

describe.each([
  ["one message", [ID_1]],
  ["several messages, the others released", [ID_1, ID_2]],
])("a release of a burn of %s", (_, ids) => {
  /** The wallet with only the first message left to release. */
  const lastOf = async () => {
    const wallet = await burnOf(ids)
    for (const id of ids.slice(1)) await wallet.released(id)
    return wallet
  }

  /** How a wait for the receipt goes; `closeTab` where no answer ever comes. */
  type Receipt = (closeTab: () => void, onReplaced: OnReplaced) => Promise<boolean>
  it.each<[string, ManualRelease["state"], Receipt]>([
    [
      "has no receipt when the tab closes",
      "pending",
      (closeTab) => {
        closeTab()
        return new Promise(() => {})
      },
    ],
    ["reverts", "failed", async () => false],
    ...(["replaced", "cancelled"] as const).map((reason): [string, "pending", Receipt] => [
      `the user's wallet ${reason}`,
      "pending",
      async (_closeTab, onReplaced) => {
        onReplaced({ reason, hash: NEWER })
        return true
      },
    ]),
    ["times out", "pending", () => Promise.reject(new Error("timed out"))],
  ])("that %s is offered again after a restart, unless L1 shows it", async (_, state, receipt) => {
    const { l1, open, exit } = await lastOf()
    const { confirm } = await exit()
    const closed = new Promise<void>((closeTab) => {
      l1.receipt = (_hash, onReplaced) => receipt(closeTab, onReplaced!)
    })
    // Not `rejects`: vitest would wait for the run a closed tab never ends.
    const ended = confirm().catch((error: unknown) => error)
    expect(await Promise.race([closed, ended])).not.toBe(SENT)

    const reopened = await open()
    expect((await reopened.record()).messages[0].manualRelease).toEqual({ hash: SENT, state })
    expect(await offered(reopened)).toBe(true)

    const again = await reopened.exit()
    l1.spent.add(ID_1)
    await expect(again.confirm()).rejects.toMatchObject({ code: "withdraw.alreadyReleased" })
    expect(l1.sent).toHaveLength(1)

    l1.spent.delete(ID_1)
    l1.receipt = async () => true
    await again.confirm()
    expect((await reopened.record()).messages[0].manualRelease).toEqual({
      hash: RETRY,
      state: "succeeded",
    })
    expect(await offered(reopened)).toBe(false)
  })

  it.each<[string, Partial<Record<"sent" | "answered", boolean>>, ManualRelease | undefined]>([
    ["as it is sent", { sent: true }, { hash: SENT, state: "succeeded" }],
    ["as its receipt comes", { answered: true }, { hash: SENT, state: "pending" }],
    ["at all", { sent: true, answered: true }, undefined],
  ])("that the store could not save %s still ends as its receipt says", async (_, fails, kept) => {
    const { l1, backend, record, exit } = await lastOf()
    backend.failing.commits = fails.sent
    l1.receipt = async () => {
      backend.failing.commits = fails.answered
      return true
    }
    expect(await (await exit()).confirm()).toBe(SENT)
    expect((await record()).messages[0].manualRelease).toEqual(kept)
  })

  it("that could not be saved as it was sent settles a retry, not a newer one", async () => {
    const wallet = await lastOf()
    const { l1, backend, store, record, exit } = wallet
    const seen = burnSeen(await record())
    const save = (release: ManualRelease) =>
      store.apply("w1", { type: "manualRelease", withdrawalId: ID_1, release, ...seen })
    await save({ hash: BEFORE, state: "pending" })
    await save({ hash: BEFORE, state: "failed" })

    const retry = async (meanwhile: () => Promise<unknown>) => {
      const { confirm } = await exit()
      backend.failing.commits = true
      l1.receipt = async () => {
        backend.failing.commits = false
        await meanwhile()
        return false
      }
      await expect(confirm()).rejects.toMatchObject({ code: "withdraw.finalizeReverted" })
      return (await record()).messages[0].manualRelease
    }
    expect(await retry(async () => {})).toEqual({ hash: SENT, state: "failed" })
    const newer = { hash: NEWER, state: "pending" } as const
    expect(await retry(() => save(newer))).toEqual(newer)
    expect(await offered(wallet)).toBe(true)
  })

  it("that a retry from the same sheet makes is kept where it could not be saved as it was sent", async () => {
    const { l1, backend, record, exit } = await lastOf()
    const { confirm } = await exit()
    l1.receipt = async () => false
    await expect(confirm()).rejects.toMatchObject({ code: "withdraw.finalizeReverted" })

    backend.failing.commits = true
    l1.receipt = async () => {
      backend.failing.commits = false
      return true
    }
    expect(await confirm()).toBe(RETRY)
    expect((await record()).messages[0].manualRelease).toEqual({ hash: RETRY, state: "succeeded" })
  })

  it.each<[string, ManualRelease["state"], boolean]>([
    ["succeeds", "succeeded", true],
    ["reverts", "failed", false],
  ])("that the user's wallet sped up %s under the hash that mined", async (_, state, success) => {
    const { l1, record, exit } = await lastOf()
    l1.receipt = async (_hash, onReplaced) => {
      onReplaced!({ reason: "repriced", hash: NEWER })
      return success
    }
    const ended = (await exit()).confirm()
    if (success) expect(await ended).toBe(NEWER)
    else await expect(ended).rejects.toMatchObject({ code: "withdraw.finalizeReverted" })
    expect((await record()).messages[0].manualRelease).toEqual({ hash: NEWER, state })
  })

  it("that another call replaced, and a relayer made, ends with the relayer's", async () => {
    const wallet = await lastOf()
    const { l1, record } = wallet
    l1.receipt = async (_hash, onReplaced) => {
      onReplaced!({ reason: "replaced", hash: NEWER })
      l1.spent.add(ID_1)
      return true
    }
    await expect((await wallet.exit()).confirm()).rejects.toMatchObject({
      code: "withdraw.alreadyReleased",
    })
    expect((await record()).messages[0].manualRelease).toEqual({ hash: SENT, state: "pending" })
  })

  it.each([
    ["before its receipt", true],
    ["after its receipt", false],
  ])("that a relayer beats ends with the relayer's, read %s", async (_, before) => {
    const wallet = await lastOf()
    const { l1, released, record } = wallet
    l1.receipt = async () => {
      l1.spent.add(ID_1)
      if (before) await released(ID_1)
      return false
    }
    await expect((await wallet.exit()).confirm()).rejects.toMatchObject({
      code: "withdraw.alreadyReleased",
    })
    if (!before) await released(ID_1)
    expect((await record()).messages[0]).toMatchObject({
      released: true,
      manualRelease: { hash: SENT, state: "failed" },
    })
  })
})
