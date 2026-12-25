// @vitest-environment node
/**
 * A rescan of burns that send L1 several messages, over the events and tx effects Oxide itself
 * writes: a burn comes back as the one withdrawal its sender made, or not at all until all of it
 * reads.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import {
  createWithdrawEventSource,
  encodeWithdrawalMemo,
  fetchWithdrawalIds,
  signedWithdrawal,
  withdrawalIdentity,
  type BurnMemo,
} from "@obsidion/sdk"
import {
  decodePlainWithdrawalPayload,
  encodePlainWithdrawalPayload,
} from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import {
  encodeStablecoinWithdrawalPayload,
  StablecoinWithdrawalRoute,
} from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import type { WithdrawalFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { formatUnits, getAddress, type Address, type Hex } from "viem"
import {
  BURN,
  PORTAL,
  TX,
  effectOf,
  eventsOf,
  messageHashOf,
  walletOn,
  withdrawalsOf,
} from "../../../../sdk/test/utils/burnEvents.js"
import {
  BRIDGE,
  BRIDGE_ESCROW,
  PLAN,
  SKY,
  SKY_ESCROW,
  SWAP,
} from "../../../../sdk/test/utils/escrowMemos.js"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  rebuildWithdrawals,
  type OwedBurn,
  type WithdrawalRescanDeps,
} from "../../../src/core/services/bridge/withdrawalRescan"
import { createProver } from "../../../src/engine/runtime/prover"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { burnSeen } from "../../../src/engine/withdrawals/withdrawalMessageEvents"
import { withdrawalRecord } from "../../../src/engine/withdrawals/withdrawalRecord"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import type { WithdrawalEvent } from "../../../src/engine/withdrawals/withdrawalTransition"
import {
  trackWithdrawalSubmission,
  withdrawalStepper,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"

const addressOf = (bytes: { toString(): string }) => getAddress(bytes.toString())
const EXECUTOR_FEE = 1n
const DECIMALS = 18
const DEPLOYMENT = { portal: addressOf(PORTAL.l1Portal), l2Token: PORTAL.l2Token.toString() }
/** The executor of a stablecoin payload; `withdrawalsOf` burns through the plain one's. */
const STABLECOIN_EXECUTOR = EthAddress.fromNumber(0xe5)
const RELEASE_TX: Hex = `0x${"4e".repeat(32)}`
const rpcDown = new Error("rpc down")

type Sent = readonly WithdrawalFinalizationData[]

/** Two messages of one amount and one of another. */
const SENT: Sent = withdrawalsOf([5n, 5n, 7n])
const [FIRST] = SENT
const { recipient, relayerTip } = decodePlainWithdrawalPayload(FIRST.userPayload)
const RECIPIENT = addressOf(recipient)
const EXECUTOR = addressOf(FIRST.executor)
const TOTAL = SENT.reduce((sum, { amount }) => sum + amount, 0n)

/** Each withdrawal as the sdk names it, at its send or on a scan. */
const identitiesOf = (sent: Sent) =>
  sent.map((withdrawal) =>
    withdrawalIdentity(TX, signedWithdrawal(messageHashOf(withdrawal), withdrawal)),
  )
const idsOf = (sent: Sent) => identitiesOf(sent).map(({ withdrawalId }) => withdrawalId)
const identitiesNamed = (sent: Sent) =>
  identitiesOf(sent).map(({ amount, ...identity }) => ({ ...identity, amount: amount.toString() }))
/** The messages of a record that knows its burn. */
const boundTo = (sent: Sent) =>
  identitiesNamed(sent).map((identity) => ({ ...identity, released: false }))

/** What a pass owes for the burn. */
const owes = (unsaved = false): OwedBurn[] => [{ l2TxHash: BURN, unsaved }]

/** The chain once it holds the burn of `sent`. A test moves what the PXE finds and the nodes say. */
async function chainWith(sent: Sent, memo?: BurnMemo) {
  const effect = await effectOf([...sent])
  const chain = {
    events: eventsOf([...sent], memo && encodeWithdrawalMemo(memo)),
    effect: async (_: TxHash): Promise<unknown> => effect,
    receipt: async (_: TxHash): Promise<unknown> => ({ status: TxStatus.PROVEN, blockNumber: 3 }),
    executor: async (_: Address): Promise<"plain" | "sky"> => "plain",
    /** The withdrawals L1 released. */
    spent: new Set<Hex>(),
  }
  return chain
}
type Chain = Awaited<ReturnType<typeof chainWith>>

/** A device of the account, with what `backend` holds. */
async function deviceOn(chain: Chain, backend = memoryBackend()) {
  const now = () => 2_000
  const db = openDatabase(backend)
  const store = createWithdrawals({ db, now })
  await store.all()
  const wallet = walletOn({
    get events() {
      return chain.events
    },
    effect: (txHash) => chain.effect(txHash),
    receipt: (txHash) => chain.receipt(txHash),
  })
  const source = createWithdrawEventSource({
    wallet: { ...wallet, node: { ...wallet.node, getBlockNumber: async () => 4 } } as never,
    portal: PORTAL,
    accountAddress: PORTAL.l2Token.toString(),
    readExecutor: async (address) => {
      const terms = { address, portal: DEPLOYMENT.portal }
      return (await chain.executor(address)) === "sky"
        ? { ...terms, kind: "sky", fee: 0n }
        : { ...terms, kind: "plain", fee: EXECUTOR_FEE }
    },
  })
  let owed: readonly OwedBurn[] | undefined
  const isSpent = async (id: Hex) => chain.spent.has(id)
  const wiring = {
    db,
    node: wallet.node as unknown as WithdrawalTrackerNode,
    live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
    deployment: DEPLOYMENT,
    finalizationReader: {
      isSpent,
      spentMany: async (ids: readonly Hex[]) =>
        Promise.all(
          ids.map(async (id) => ({ status: "success", result: await isSpent(id) } as const)),
        ),
      releasesOf: async (ids: readonly Hex[]) =>
        ids.map(() => ({ txHash: RELEASE_TX, blockNumber: 1n, logIndex: 0 })),
    },
  }
  return {
    store,
    /** The session's next pass, over `saved` where a test comes between its reads and writes. */
    async rescan(saved: WithdrawalRescanDeps["store"] = store) {
      const pass = await rebuildWithdrawals({
        source,
        owed,
        attestedIds: async (l2TxHash) => {
          const hash = TxHash.fromString(l2TxHash)
          if (!(await wallet.node.getTxEffect(hash))) return undefined
          const ids = await fetchWithdrawalIds(wallet.node, hash, PORTAL.l2Token)
          return ids.map(({ withdrawalId }) => withdrawalId.toString())
        },
        store: saved,
        ownToken: true,
        tokenSymbol: "DAI",
        tokenDecimals: DECIMALS,
        networkId: "0xnet",
        deployment: DEPLOYMENT,
        now,
      })
      owed = pass.owed.length ? pass.owed : undefined
      return pass
    },
    track: withdrawalStepper(store, wiring, now),
    submission: () =>
      trackWithdrawalSubmission(createProver({ now }).progress, store, "sent", "op"),
    only: async () => {
      const records = await store.all()
      expect(records).toHaveLength(1)
      return records[0]
    },
  }
}

/** The withdrawal of `SENT` as its sender's device keeps it: the burn's totals, and `fields`. */
const sendersRecord = (fields: Partial<WithdrawalRecord> = {}) => ({
  ...withdrawalRecord({
    localId: "sent",
    networkId: "0xnet",
    operationId: "op",
    phase: "submitting",
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: formatUnits(TOTAL, DECIMALS),
    rawAmount: TOTAL.toString(),
    relayerTip: (relayerTip * BigInt(SENT.length)).toString(),
    withdrawalFee: (EXECUTOR_FEE * BigInt(SENT.length)).toString(),
    tokenSymbol: "DAI",
    tokenDecimals: DECIMALS,
    startTime: 1_000,
    deployment: { ...DEPLOYMENT, executor: EXECUTOR },
  }),
  messages: SENT.map(({ amount }) => ({ amount: amount.toString(), released: false })),
  ...fields,
})

/** What a withdrawal is on every device, whoever rebuilt it. */
const factsOf = (record: WithdrawalRecord) => {
  const { recipient, amount, rawAmount, relayerTip, withdrawalFee, proverTip } = record
  const { tokenSymbol, tokenDecimals, deployment, l2TxHash, messages } = record
  const terms = { recipient, amount, rawAmount, relayerTip, withdrawalFee, proverTip }
  return { ...terms, tokenSymbol, tokenDecimals, deployment, l2TxHash, messages }
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

describe("a burn a fresh device finds whole", () => {
  it.each([
    ["in the order the burn made them", SENT],
    ["the other way round", [...SENT].reverse()],
  ])("comes back as the withdrawal its sender made, its events %s", async (_, found) => {
    const chain = await chainWith(SENT)
    const sender = await deviceOn(chain)
    await sender.store.create(sendersRecord())
    const sent = sender.submission()
    await sent.stamp(BURN, { withdrawals: identitiesOf(SENT) })
    sent.stop()

    chain.events = eventsOf([...found])
    const fresh = await deviceOn(chain)
    expect(await fresh.rescan()).toMatchObject({ created: [{ l2TxHash: BURN }], owed: [] })
    expect(factsOf(await fresh.only())).toEqual(factsOf(await sender.only()))
  })

  it("keeps a release in part across a restart, whatever a repeated scan reads", async () => {
    const chain = await chainWith(SENT)
    const backend = memoryBackend()
    const fresh = await deviceOn(chain, backend)
    await fresh.rescan()
    const ids = idsOf(SENT)
    chain.spent.add(ids[1])
    await fresh.track()

    const reopened = await deviceOn(chain, backend)
    const releases = [false, true, false].map((released, i) => ({ withdrawalId: ids[i], released }))
    const waiting = { phase: "finalizing_l1", messages: releases }
    expect(await reopened.only()).toMatchObject(waiting)
    expect(await reopened.rescan()).toMatchObject({ created: [], reconciled: [], owed: [] })
    expect(await reopened.only()).toMatchObject(waiting)

    for (const id of ids) chain.spent.add(id)
    await reopened.track()
    expect(await reopened.only()).toMatchObject({ phase: "done" })
  })
})

describe("a burn the scan did not find whole", () => {
  // One not indexed yet proves no withdrawal, but one the node failed to answer for may be one.
  it.each<[string, (chain: Chain) => void, boolean]>([
    ["misses the events of one", (chain) => (chain.events = eventsOf(SENT.slice(1))), true],
    ["has no receipt", (chain) => (chain.receipt = () => Promise.reject(rpcDown)), true],
    ["has an executor unread", (chain) => (chain.executor = () => Promise.reject(rpcDown)), true],
    ["is not indexed yet", (chain) => (chain.effect = async () => undefined), false],
    ["does not read", (chain) => (chain.effect = () => Promise.reject(rpcDown)), true],
  ])("is owed a later pass, which then takes all of it: it %s", async (_, breaks, unsaved) => {
    const chain = await chainWith(SENT)
    const whole = { ...chain }
    const fresh = await deviceOn(chain)
    breaks(chain)
    expect(await fresh.rescan()).toMatchObject({ created: [], owed: owes(unsaved) })
    expect(await fresh.store.all()).toEqual([])

    Object.assign(chain, whole)
    expect(await fresh.rescan()).toMatchObject({ created: [{ l2TxHash: BURN }], owed: [] })
    expect((await fresh.only()).messages).toEqual(boundTo(SENT))
  })

  it("holds nothing back once a reorg takes its events, and is still read in case it lands again", async () => {
    const chain = await chainWith(SENT)
    const landed = { ...chain }
    const fresh = await deviceOn(chain)
    chain.receipt = () => Promise.reject(rpcDown)
    expect(await fresh.rescan()).toMatchObject({ created: [], owed: owes(true) })
    Object.assign(chain, { events: [], effect: async () => undefined })
    expect(await fresh.rescan()).toMatchObject({ created: [], owed: owes(false) })

    Object.assign(chain, landed)
    expect(await fresh.rescan()).toMatchObject({ created: [{ l2TxHash: BURN }], owed: [] })
  })

  it("is held as unsaved without its events too, until the node answers that it has no such burn", async () => {
    const chain = await chainWith(SENT)
    const { effect } = chain
    const fresh = await deviceOn(chain)
    chain.receipt = () => Promise.reject(rpcDown)
    await fresh.rescan()

    chain.events = []
    const reads: [Chain["effect"], boolean][] = [
      [() => Promise.reject(rpcDown), true],
      [effect, true],
      [async () => undefined, false],
      [() => Promise.reject(rpcDown), true],
    ]
    for (const [answer, unsaved] of reads) {
      chain.effect = answer
      expect(await fresh.rescan()).toMatchObject({ created: [], owed: owes(unsaved) })
    }
  })

  it("is owed none where its tx attests no withdrawal", async () => {
    const chain = await chainWith(SENT)
    const empty = await effectOf([])
    chain.effect = async () => empty
    expect(await (await deviceOn(chain)).rescan()).toMatchObject({ created: [], owed: [] })
  })

  it.each<[string, (chain: Chain) => void]>([
    ["misses one's events", (chain) => (chain.events = eventsOf(SENT.slice(1)))],
    ["does not read the burn", (chain) => (chain.effect = () => Promise.reject(rpcDown))],
  ])("is owed none once its record has every message, though a scan %s", async (_, breaks) => {
    const chain = await chainWith(SENT)
    const fresh = await deviceOn(chain)
    await fresh.rescan()
    breaks(chain)
    expect(await fresh.rescan()).toMatchObject({ created: [], owed: [] })
    expect((await fresh.only()).messages).toEqual(boundTo(SENT))
  })
})

/** `SENT` with its last message changed, as the wallet never sends one. */
const lastSentWith = (terms: Partial<WithdrawalFinalizationData>): Sent => [
  ...SENT.slice(0, -1),
  { ...SENT.at(-1)!, ...terms },
]
const stablecoinPayload = (terms: { route: StablecoinWithdrawalRoute; daiForGas: bigint }) =>
  encodeStablecoinWithdrawalPayload({
    recipient,
    relayerTip,
    minOut: 1n,
    recoveryCommitment: SWAP.recoveryCommitment,
    ...terms,
  })
/** `SENT` through the stablecoin executor, each with `terms`. */
const paidOut = (terms: Parameters<typeof stablecoinPayload>[0]) =>
  SENT.map((sent) => ({
    ...sent,
    executor: STABLECOIN_EXECUTOR,
    userPayload: stablecoinPayload(terms),
  }))
const DIRECT = { route: StablecoinWithdrawalRoute.DAI, daiForGas: 0n }
/** `SENT` with the burned token paid to `escrow`, which only the burn's memo names as one. */
const toEscrow = (escrow: Address) =>
  SENT.map((sent) => ({
    ...sent,
    userPayload: encodePlainWithdrawalPayload({
      recipient: EthAddress.fromString(escrow),
      relayerTip,
    }),
  }))

it.each<[string, Sent, BurnMemo?]>([
  [
    "a second recipient",
    lastSentWith({
      userPayload: encodePlainWithdrawalPayload({
        recipient: EthAddress.fromNumber(0xa2),
        relayerTip,
      }),
    }),
  ],
  [
    "a second tip",
    lastSentWith({
      userPayload: encodePlainWithdrawalPayload({ recipient, relayerTip: relayerTip + 1n }),
    }),
  ],
  ["a second executor", lastSentWith({ executor: STABLECOIN_EXECUTOR })],
  ["a second kind of payload", lastSentWith({ userPayload: stablecoinPayload(DIRECT) })],
  ["a payout in another token", paidOut({ ...DIRECT, route: StablecoinWithdrawalRoute.USDC })],
  ["a gas share", paidOut({ ...DIRECT, daiForGas: 1n })],
  ["a payout nonce in its memo", paidOut(DIRECT), { stablecoin: { nonce: SWAP.nonce } }],
  ["a swap", toEscrow(PLAN.escrow), { swap: SWAP }],
  ["a Sky move", toEscrow(SKY_ESCROW), { sky: SKY }],
  ["a bridge-out", toEscrow(BRIDGE_ESCROW), { bridge: BRIDGE }],
])("leaves out a whole burn with %s, and owes it no pass", async (_, sent, memo) => {
  const fresh = await deviceOn(await chainWith(sent, memo))
  expect(await fresh.rescan()).toMatchObject({ created: [], owed: [] })
  expect(await fresh.store.all()).toEqual([])
})

it("leaves out a whole burn through a Sky executor, which pays out another token", async () => {
  const chain = await chainWith(SENT)
  chain.executor = async () => "sky"
  const fresh = await deviceOn(chain)
  expect(await fresh.rescan()).toMatchObject({ created: [], owed: [] })
  expect(await fresh.store.all()).toEqual([])
})

it("rebuilds a whole burn that pays the burned token through the stablecoin executor", async () => {
  const sent = paidOut(DIRECT)
  const fresh = await deviceOn(await chainWith(sent))
  expect(await fresh.rescan()).toMatchObject({ created: [{ l2TxHash: BURN }], owed: [] })
  expect((await fresh.only()).messages).toEqual(boundTo(sent))
})

describe("a sent withdrawal whose messages the device lost", () => {
  const lost = { l2TxHash: BURN } as const

  it.each<[string, Partial<WithdrawalRecord>]>([
    ["knows what each message takes", {}],
    ["knows only what the burn takes", { messages: [{ released: false }] }],
  ])("takes them all from the scan, and settles as they are released: it %s", async (_, held) => {
    const chain = await chainWith(SENT)
    const sender = await deviceOn(chain)
    await sender.store.create(sendersRecord({ ...lost, ...held }))
    // The IDs alone do not say which message each is for.
    await sender.track()
    expect((await sender.only()).messages.every((m) => !m.withdrawalId)).toBe(true)

    expect(await sender.rescan()).toMatchObject({
      created: [],
      reconciled: [{ localId: "sent" }],
      owed: [],
    })
    expect((await sender.only()).messages).toEqual(boundTo(SENT))
    for (const id of idsOf(SENT)) chain.spent.add(id)
    await sender.track()
    expect(await sender.only()).toMatchObject({ localId: "sent", phase: "done" })
  })

  it.each<[string, Partial<WithdrawalRecord>]>([
    ["another total", { rawAmount: (TOTAL + 1n).toString() }],
    ["another recipient", { recipient: addressOf(EthAddress.fromNumber(0xa2)) }],
    [
      "another executor",
      { deployment: { ...DEPLOYMENT, executor: addressOf(EthAddress.fromNumber(0xe1)) } },
    ],
  ])("takes nothing from a burn with %s", async (_, other) => {
    const sender = await deviceOn(await chainWith(SENT))
    await sender.store.create(sendersRecord({ ...lost, ...other }))
    const before = await sender.only()
    expect(await sender.rescan()).toMatchObject({ created: [], reconciled: [], owed: [] })
    expect(await sender.only()).toEqual(before)
  })

  /** A burn of one, which the tracker names from its tx alone. */
  const one = { messages: [{ released: false }] }
  const elsewhere = { deployment: { ...DEPLOYMENT, l2Token: BURN, executor: EXECUTOR } }
  it.each<[string, Sent, Partial<WithdrawalRecord>, OwedBurn[], Chain["effect"]?]>([
    ["several its tx attests", SENT, {}, owes()],
    ["several, where the record names one", SENT, one, owes()],
    ["one its tx attests", [FIRST], one, []],
    ["one not mined yet", [FIRST], one, [], async () => undefined],
    ["one the node did not answer for", [FIRST], one, owes(), () => Promise.reject(rpcDown)],
    ["none", [], {}, []],
    ["several a link sent, whose events are the link's", SENT, { source: "paylink" }, []],
    ["several on another deployment, which its own scan reads", SENT, elsewhere, []],
  ])(
    "is owed a pass while the PXE has no event of its burn: of %s",
    async (_, sent, held, owed, effect) => {
      const chain = await chainWith(sent)
      Object.assign(chain, { events: [] }, effect && { effect })
      const sender = await deviceOn(chain)
      await sender.store.create(sendersRecord({ ...lost, ...held }))
      expect(await sender.rescan()).toMatchObject({ created: [], reconciled: [], owed })
    },
  )

  it("takes them once the node answers and the PXE finds them, though it first did neither", async () => {
    const chain = await chainWith(SENT)
    const { events, effect } = chain
    Object.assign(chain, { events: [], effect: () => Promise.reject(rpcDown) })
    const sender = await deviceOn(chain)
    await sender.store.create(sendersRecord({ ...lost, ...one }))
    expect(await sender.rescan()).toMatchObject({ owed: owes() })
    chain.effect = effect
    expect(await sender.rescan()).toMatchObject({ reconciled: [], owed: owes() })
    chain.events = events
    expect(await sender.rescan()).toMatchObject({ reconciled: [{ localId: "sent" }], owed: [] })
    expect((await sender.only()).messages).toEqual(boundTo(SENT))
  })

  it.each<[string, (record: WithdrawalRecord) => WithdrawalEvent, OwedBurn[]]>([
    ["a reorg took the burn back", () => ({ type: "demoted" }), owes()],
    [
      "another writer named them",
      (record) => ({ type: "bound", identities: identitiesNamed(SENT), ...burnSeen(record) }),
      [],
    ],
  ])("is owed a pass where the scan's write came too late: %s", async (_, meanwhile, owed) => {
    const sender = await deviceOn(await chainWith(SENT))
    const { store } = sender
    await store.create(sendersRecord({ ...lost, phase: "l2_mined" }))
    let moved = false
    const byHash: typeof store.byHash = async (hash) => {
      const record = await store.byHash(hash)
      if (record && !moved) {
        moved = true
        await store.apply(record.localId, meanwhile(record))
      }
      return record
    }
    expect(await sender.rescan({ ...store, byHash })).toMatchObject({ reconciled: [], owed })
    await sender.rescan()
    expect((await sender.only()).messages).toEqual(boundTo(SENT))
  })

  it("is owed a pass while the node does not hold its burn, until the burn is given up", async () => {
    const chain = await chainWith(SENT)
    chain.events = []
    chain.effect = async () => undefined
    const sender = await deviceOn(chain)
    await sender.store.create(sendersRecord(lost))
    expect(await sender.rescan()).toMatchObject({ owed: owes() })
    const failure = { code: "withdrawal.dropped" } as const
    const event = { type: "submissionFailed", failure, ...burnSeen(await sender.only()) } as const
    await sender.store.apply("sent", event)
    expect(await sender.rescan()).toMatchObject({ owed: [] })
  })
})
