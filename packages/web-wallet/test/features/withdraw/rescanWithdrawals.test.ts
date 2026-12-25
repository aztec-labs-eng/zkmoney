// @vitest-environment node
/** A session's rescans: which tokens each call scans, and what one token's scan saves. */
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import {
  burnSeen,
  createWithdrawals,
  memoryBackend,
  openDatabase,
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "@obsidion/front-core"
import { decodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import { encodeWithdrawalMemo, type ObsidionWallet } from "@obsidion/sdk"
import { formatUnits, getAddress, type Address } from "viem"
import { describe, expect, it, vi } from "vitest"
import { only } from "../../../../front-core/test/services/activity/csvFixtures"
import {
  BURN,
  PORTAL,
  TX,
  effectOf,
  eventsOf,
  walletOn,
  withdrawalsOf,
} from "../../../../sdk/test/utils/burnEvents.js"
import { fakeExecutors, fakeReads } from "../../support/fakeReads"
import {
  rescanWithdrawals,
  type RescanDeps,
  type RescanToken,
} from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import {
  releaseRows,
  selectWithdrawalBreakdown,
} from "@obsidion/wallet-features/flows/withdraw/withdrawalReleases"

const WALLET = {} as ObsidionWallet
const OWNER = "0xowner"
const DEPS = {} as RescanDeps
const MAIN: RescanToken = { tokenService: {} as RescanToken["tokenService"] }
const SAVINGS: RescanToken = { ...MAIN, tuple: { l2Token: "0xsavings" } as RescanToken["tuple"] }
type TokenRescan = NonNullable<Parameters<typeof rescanWithdrawals>[1]>
const record = (id: string) => withdrawalRecord({ localId: id } as WithdrawalBurnFields)

const OWED = [{ l2TxHash: BURN, unsaved: true }]
const nodeDown = new Error("node unreachable")

/**
 * A scan that answers from `outcomes` in turn, per token. `calls` names each token it ran for, and
 * the burns it was asked for where it was not the whole history.
 */
function scanner(outcomes: Record<string, Array<"ok" | "fail" | "skip" | "short">>) {
  const calls: string[][] = []
  const scan = vi.fn<TokenRescan>(async (_deps, _wallet, _owner, token, skip, owed) => {
    const key = token.tuple?.l2Token ?? "main"
    calls.push([key, ...(owed ?? []).map((burn) => burn.l2TxHash)])
    await Promise.resolve()
    const outcome = outcomes[key]?.shift() ?? "ok"
    if (outcome === "fail") throw nodeDown
    if (outcome === "skip") skip()
    const records = [record(`${key}-${calls.length}`)]
    return { records, owed: outcome === "ok" ? [] : OWED }
  })
  return { scan, calls }
}

describe("rescanWithdrawals", () => {
  it("scans each token once per session, and a token a later call names then", async () => {
    const { scan, calls } = scanner({})
    const rescan = rescanWithdrawals(DEPS, scan)

    const first = await rescan(WALLET, OWNER, [MAIN])
    const again = await rescan(WALLET, OWNER, [MAIN, SAVINGS])

    expect(calls).toEqual([["main"], ["0xsavings"]])
    expect(again).toEqual({
      records: [...first.records, record("0xsavings-2")],
      complete: true,
      unsaved: false,
    })
  })

  it.each([
    ["failed", { main: ["fail" as const] }, MAIN],
    ["ran without every executor", {}, { ...MAIN, partial: true }],
  ])("scans a token again after its pass %s", async (_, outcomes, first) => {
    const { scan, calls } = scanner(outcomes)
    const rescan = rescanWithdrawals(DEPS, scan)

    // The first pass may fail or resolve; either way it leaves no pass behind.
    await Promise.allSettled([rescan(WALLET, OWNER, [first])])
    await rescan(WALLET, OWNER, [MAIN])
    await rescan(WALLET, OWNER, [MAIN])

    expect(calls).toEqual([["main"], ["main"]])
  })

  it("resolves a pass that skipped a burn, and rejects it when strict; either reads the burn again", async () => {
    const { scan, calls } = scanner({ main: ["skip", "skip"] })

    await expect(rescanWithdrawals(DEPS, scan)(WALLET, OWNER, [MAIN])).resolves.toMatchObject({
      records: [record("main-1")],
      complete: false,
      unsaved: true,
    })
    const strict = rescanWithdrawals({ ...DEPS, strict: true }, scan)
    await expect(strict(WALLET, OWNER, [MAIN])).rejects.toMatchObject({ code: "scan.incomplete" })
    await strict(WALLET, OWNER, [MAIN])

    expect(calls).toEqual([["main"], ["main"], ["main", BURN]])
  })

  it.each<[string, Parameters<typeof scanner>[0], ("rejects" | "resolves")[], string[][]]>([
    [
      "left a burn unread",
      { main: ["short"] },
      ["resolves", "resolves"],
      [["main"], ["0xsavings"], ["main", BURN]],
    ],
    ["failed", { main: ["fail"] }, ["rejects", "resolves"], [["main"], ["0xsavings"], ["main"]]],
    [
      "left one unread and then failed, beside one that failed at first",
      { "main": ["short", "fail"], "0xsavings": ["fail"] },
      ["rejects", "rejects", "resolves"],
      [["main"], ["0xsavings"], ["main", BURN], ["0xsavings"], ["main", BURN]],
    ],
  ])(
    "scans every token past one that %s, and again only what is left",
    async (_, outcomes, ends, ran) => {
      const { scan, calls } = scanner(outcomes)
      const rescan = rescanWithdrawals(DEPS, scan)

      for (const [i, end] of ends.entries()) {
        const pass = expect(rescan(WALLET, OWNER, [MAIN, SAVINGS]))
        if (end === "rejects") await pass.rejects.toBe(nodeDown)
        else await pass.resolves.toMatchObject({ complete: i === ends.length - 1 })
      }

      expect(calls).toEqual(ran)
    },
  )

  it("keeps each session's passes to itself", async () => {
    const { scan, calls } = scanner({ main: ["short"] })

    await rescanWithdrawals(DEPS, scan)(WALLET, OWNER, [MAIN])
    await rescanWithdrawals(DEPS, scan)(WALLET, OWNER, [MAIN])

    expect(calls).toEqual([["main"], ["main"]])
  })
})

const L1_PORTAL = getAddress(PORTAL.l1Portal.toString())
const DAI = `0x${"da".repeat(20)}`
const SUSDS = `0x${"5d".repeat(20)}`
const BURNED_AT_S = 1_234n
const [SENT] = withdrawalsOf([60n * 10n ** 18n])
type Sent = typeof SENT
const TUPLE = {
  ...fakeExecutors(L1_PORTAL).tuple,
  portal: L1_PORTAL,
  token: DAI,
  l2Token: PORTAL.l2Token.toString(),
}
const EXECUTOR_FEE = 7n
/** An executor `TUPLE` does not list. */
const RETIRED = EthAddress.fromNumber(0xe9)
const RELEASE_TX = `0x${"4e".repeat(32)}` as const
/** A second burn beside `TX`. */
const OTHER = TxHash.fromBigInt(8n)

/** An account whose PXE holds the events of `burns`, and the rescan its session runs. */
async function account(burns: readonly { tx: TxHash; sent: Sent | Sent[]; memo?: Buffer }[]) {
  const effects = new Map<string, unknown>()
  for (const { tx, sent } of burns) effects.set(tx.toString(), await effectOf([sent].flat()))
  const events = burns.flatMap(({ tx, sent, memo }) => eventsOf([sent].flat(), memo, tx))
  /** The burns the node was asked for. */
  const asked: string[] = []
  const wallet = walletOn({
    events,
    effect: async (txHash) => {
      asked.push(txHash.toString())
      const effect = effects.get(txHash.toString())
      if (effect instanceof Error) throw effect
      return effect
    },
  })
  Object.assign(wallet, { networkId: "0xnet" })
  Object.assign(wallet.node, {
    getBlockNumber: async () => 4,
    getBlockData: async () => ({ header: { globalVariables: { timestamp: BURNED_AT_S } } }),
  })
  const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: Date.now })
  const wake = vi.fn()
  const sighted: string[] = []
  const readExecutor = vi.fn(async (address: string) => ({
    address,
    portal: L1_PORTAL,
    fee: EXECUTOR_FEE,
  }))
  const rescan = rescanWithdrawals({
    now: Date.now,
    store,
    deployment: async () => TUPLE as never,
    l1Symbol: async (token) => (token === SUSDS ? "sUSDS" : "DAI"),
    wake,
    onSighted: (txHash) => void sighted.push(txHash),
    readExecutor: fakeReads({ withdrawalExecutorAt: readExecutor }).withdrawalExecutorAt,
    chain: fakeReads({
      tokenImmutablesOf: () => ({ portal: L1_PORTAL }),
      portalDomain: () => PORTAL,
    }),
  })
  const tokenService = {
    // The L2 token's own symbol, which no record shows.
    fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: 18 }),
    getTokenContract: async () => ({}),
  } as unknown as RescanToken["tokenService"]
  return {
    store,
    wake,
    sighted,
    readExecutor,
    effects,
    events,
    asked,
    pass: (tuple?: object) =>
      rescan(wallet, TUPLE.l2Token, [{ tokenService, tuple: tuple as RescanToken["tuple"] }]),
  }
}

const storedBurn = (tx: TxHash, fields: Partial<WithdrawalBurnFields>) =>
  withdrawalRecord({
    localId: "stored",
    networkId: "0xnet",
    l2TxHash: tx.toString(),
    phase: "submitting",
    recipient: getAddress(EthAddress.fromNumber(0xa1).toString()),
    recipientProvenance: "saved-recipient",
    amount: formatUnits(SENT.amount, 18),
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    startTime: Date.now(),
    deployment: {
      portal: L1_PORTAL,
      l2Token: TUPLE.l2Token,
      executor: getAddress(SENT.executor.toString()),
    },
    ...fields,
  })

describe("a token's rescan", () => {
  it("rebuilds the burns no record holds, on the executor each paid", async () => {
    const { store, pass, wake } = await account([
      { tx: TX, sent: SENT },
      { tx: OTHER, sent: { ...SENT, executor: RETIRED } },
    ])
    await store.create(storedBurn(TX, { phase: "done" }))

    const { records } = await pass()
    expect(records).toMatchObject([
      {
        tokenSymbol: "DAI",
        l2TxHash: OTHER.toString(),
        phase: "l2_mined",
        amount: "60",
        startTime: Number(BURNED_AT_S) * 1000,
        deployment: {
          portal: L1_PORTAL,
          l2Token: TUPLE.l2Token,
          executor: getAddress(RETIRED.toString()),
        },
        withdrawalFee: EXECUTOR_FEE.toString(),
        rebuilt: true,
      },
    ])
    expect(await store.all()).toHaveLength(2)
    expect(wake).toHaveBeenCalledOnce()
  })

  it.each<[string, object | undefined, object[]]>([
    [
      "rebuilds a burn of several through an executor the bridge no longer lists",
      undefined,
      [{ l2TxHash: BURN, messages: [{}, {}] }],
    ],
    ["leaves out the same burn of a share token", { ...TUPLE, underlying: SUSDS }, []],
  ])("%s", async (_, tuple, records) => {
    const sent = withdrawalsOf([60n, 40n]).map((one) => ({ ...one, executor: RETIRED }))
    const { pass } = await account([{ tx: TX, sent }])
    expect(await pass(tuple)).toMatchObject({ records, complete: true, unsaved: false })
  })

  it("rebuilds a burn of several with the figures its releases then bear out", async () => {
    const sent = withdrawalsOf([60n, 40n].map((dai) => dai * 10n ** 18n))
    const { store, pass } = await account([{ tx: TX, sent }])
    const [rebuilt] = (await pass()).records
    const planned = selectWithdrawalBreakdown(rebuilt, undefined)
    const amounts = sent.map(({ amount }) => formatUnits(amount, 18))
    const listed = releaseRows(rebuilt)
    expect(listed.map((row) => row.state)).toEqual(["releasing", "releasing"])
    expect(listed.map((row, i) => row.amount.startsWith(amounts[i]))).toEqual([true, true])

    const spent = rebuilt.messages.map(({ withdrawalId }, i) => {
      const { relayerTip } = decodePlainWithdrawalPayload(sent[i].userPayload)
      const payout = (sent[i].amount - EXECUTOR_FEE - relayerTip).toString()
      const beneficiary = rebuilt.recipient as Address
      const paid = { kind: "paid", beneficiary, payout, l1TxHash: RELEASE_TX } as const
      return { withdrawalId: withdrawalId!, outcome: paid }
    })
    const { localId } = rebuilt
    const seen = burnSeen(rebuilt)
    await store.apply(localId, { type: "patch", fields: { phase: "finalizing_l1" } })
    for (const { withdrawalId } of spent)
      await store.apply(localId, { type: "messageReleased", withdrawalId, ...seen })
    const fields = { phase: "done" } as const
    const settled = (await store.apply(localId, { type: "settled", spent, fields, ...seen }))!
    expect(releaseRows(settled).map((row) => row.state)).toEqual(["paid", "paid"])
    expect(selectWithdrawalBreakdown(settled, undefined)).toEqual({ ...planned, received: true })
    expect(only({ items: [{ kind: "bridge.withdrawal", record: settled }] })).toMatchObject({
      sent: { amount: planned?.net },
      fee: { amount: planned?.fee },
    })
  })

  it("names a Savings burn in its bridge's underlying shares, not the token it pays out", async () => {
    const { pass } = await account([{ tx: TX, sent: SENT }])
    expect((await pass({ ...TUPLE, underlying: SUSDS })).records).toMatchObject([
      { tokenSymbol: "sUSDS" },
    ])
  })

  it("tells its caller of a burn for the moves engine, and keeps no record of it", async () => {
    const memo = encodeWithdrawalMemo({ vaultMove: { nonce: `0x${"aa".repeat(32)}` } })
    const { pass, sighted } = await account([{ tx: TX, sent: SENT, memo }])
    expect(await pass()).toEqual({ records: [], complete: true, unsaved: false })
    expect(sighted).toEqual([BURN])
  })

  it("reads a burn again after a pass that could not read its executor, and until then holds it unsaved", async () => {
    const { pass, readExecutor } = await account([{ tx: TX, sent: SENT }])
    readExecutor.mockRejectedValueOnce(new Error("L1 read timed out"))
    expect(await pass()).toEqual({ records: [], complete: false, unsaved: true })
    expect(await pass()).toMatchObject({ records: [{ l2TxHash: BURN }], complete: true })
  })

  it("saves what it read past a burn the node did not answer for, and then reads that one alone", async () => {
    const { store, pass, wake, effects, asked } = await account([
      { tx: TX, sent: SENT },
      { tx: OTHER, sent: SENT },
    ])
    await store.create(storedBurn(TX, {}))
    const other = effects.get(OTHER.toString())
    effects.set(OTHER.toString(), nodeDown)

    expect(await pass()).toEqual({
      records: [],
      complete: false,
      unsaved: true,
      nodeError: nodeDown,
    })
    expect((await store.get("stored"))?.messages).toMatchObject([
      { withdrawalId: expect.any(String), amount: SENT.amount.toString(), released: false },
    ])
    expect(wake).toHaveBeenCalledOnce()

    asked.length = 0
    effects.set(OTHER.toString(), other)
    expect(await pass()).toMatchObject({
      records: [{ l2TxHash: OTHER.toString() }],
      complete: true,
    })
    expect(new Set(asked)).toEqual(new Set([OTHER.toString()]))
  })

  it("is not failed by the node's error for a burn already saved, beside one short of an event", async () => {
    const sent = withdrawalsOf([60n, 40n].map((dai) => dai * 10n ** 18n))
    const { store, pass, effects, events } = await account([
      { tx: TX, sent: SENT },
      { tx: OTHER, sent },
    ])
    await store.create(storedBurn(TX, { phase: "done" }))
    effects.set(BURN, nodeDown)
    const last = events.pop()!

    expect(await pass()).toMatchObject({ records: [], complete: false, unsaved: true })
    events.push(last)
    expect(await pass()).toMatchObject({
      records: [{ l2TxHash: OTHER.toString(), messages: [{}, {}] }],
      complete: true,
      unsaved: false,
    })
  })
})
