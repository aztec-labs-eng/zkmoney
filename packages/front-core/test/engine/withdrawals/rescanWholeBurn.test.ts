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
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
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
import { rebuildWithdrawals } from "../../../src/core/services/bridge/withdrawalRescan"
import { createProver } from "../../../src/engine/runtime/prover"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { withdrawalMessages } from "../../../src/engine/withdrawals/withdrawalMessage"
import { burnSeen } from "../../../src/engine/withdrawals/withdrawalMessageEvents"
import { withdrawalRecord } from "../../../src/engine/withdrawals/withdrawalRecord"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  trackWithdrawalSubmission,
  withdrawalStepper,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"

const addressOf = (bytes: { toString(): string }) => getAddress(bytes.toString())
const EXECUTOR_FEE = 1n
const DECIMALS = 18
const DEPLOYMENT = { portal: addressOf(PORTAL.l1Portal), l2Token: PORTAL.l2Token.toString() }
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
/** The messages of a record that knows its burn. */
const boundTo = (sent: Sent) =>
  identitiesOf(sent).map(({ amount, ...identity }) => ({
    ...identity,
    amount: amount.toString(),
    released: false,
  }))

/** The chain once it holds the burn of `sent`. A test moves what the PXE finds and the nodes say. */
async function chainWith(sent: Sent) {
  const effect = await effectOf([...sent])
  const chain = {
    events: eventsOf([...sent]),
    effect: async (_: TxHash): Promise<unknown> => effect,
    receipt: async (_: TxHash): Promise<unknown> => ({ status: TxStatus.PROVEN, blockNumber: 3 }),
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
    readExecutor: async (address) => ({
      address,
      kind: "plain",
      portal: DEPLOYMENT.portal,
      fee: EXECUTOR_FEE,
    }),
  })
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
    rescan: () =>
      rebuildWithdrawals({
        source,
        attestedIds: async (l2TxHash) => {
          const hash = TxHash.fromString(l2TxHash)
          const ids = await fetchWithdrawalIds(wallet.node, hash, PORTAL.l2Token)
          return ids.map(({ withdrawalId }) => withdrawalId.toString())
        },
        store,
        asset: addressOf(MAINNET_DAI),
        tokenSymbol: "DAI",
        tokenDecimals: DECIMALS,
        networkId: "0xnet",
        deployment: DEPLOYMENT,
        now,
      }),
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
    expect(await fresh.rescan()).toMatchObject({ created: [{ l2TxHash: BURN }], unread: [] })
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
    expect(await reopened.rescan()).toMatchObject({ created: [], reconciled: [], unread: [] })
    expect(await reopened.only()).toMatchObject(waiting)

    for (const id of ids) chain.spent.add(id)
    await reopened.track()
    expect(await reopened.only()).toMatchObject({ phase: "done" })
  })
})

describe("a burn the scan did not find whole", () => {
  it.each<[string, (chain: Chain) => void]>([
    [
      "misses the events of one message, and says nothing",
      (chain) => {
        chain.events = eventsOf(SENT.slice(1))
      },
    ],
    [
      "is not indexed yet",
      (chain) => {
        chain.effect = async () => undefined
      },
    ],
    [
      "does not read",
      (chain) => {
        chain.effect = async () => {
          throw rpcDown
        }
      },
    ],
  ])("is left out and owed a later pass, which then takes all of it: it %s", async (_, breaks) => {
    const chain = await chainWith(SENT)
    const whole = { ...chain }
    const fresh = await deviceOn(chain)
    breaks(chain)
    expect(await fresh.rescan()).toMatchObject({ created: [], unread: [BURN] })
    expect(await fresh.store.all()).toEqual([])

    Object.assign(chain, whole)
    expect(await fresh.rescan()).toMatchObject({ created: [{ l2TxHash: BURN }], unread: [] })
    expect((await fresh.only()).messages).toEqual(boundTo(SENT))
  })

  it("is owed none where its tx attests no withdrawal", async () => {
    const chain = await chainWith(SENT)
    const empty = await effectOf([])
    chain.effect = async () => empty
    expect(await (await deviceOn(chain)).rescan()).toMatchObject({ created: [], unread: [] })
  })

  it.each<[string, (chain: Chain) => void]>([
    ["misses one's events", (chain) => (chain.events = eventsOf(SENT.slice(1)))],
    ["does not read the burn", (chain) => (chain.effect = () => Promise.reject(rpcDown))],
  ])("is owed none once its record has every message, though a scan %s", async (_, breaks) => {
    const chain = await chainWith(SENT)
    const fresh = await deviceOn(chain)
    await fresh.rescan()
    breaks(chain)
    expect(await fresh.rescan()).toMatchObject({ created: [], unread: [] })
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
const swappedPayout = stablecoinPayload({ route: StablecoinWithdrawalRoute.USDC, daiForGas: 0n })

it.each<[string, Sent]>([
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
  ["a second executor", lastSentWith({ executor: EthAddress.fromNumber(0xe1) })],
  ["a payout in another token", SENT.map((sent) => ({ ...sent, userPayload: swappedPayout }))],
])("leaves out a whole burn with %s, and owes it no pass", async (_, sent) => {
  const fresh = await deviceOn(await chainWith(sent))
  expect(await fresh.rescan()).toMatchObject({ created: [], unread: [] })
  expect(await fresh.store.all()).toEqual([])
})

/** The burned token, paid to an escrow its memo names. */
const toEscrow = (escrow: Address) =>
  encodePlainWithdrawalPayload({ recipient: EthAddress.fromString(escrow), relayerTip })
// Each pays the burned token itself, so only its memo tells it from a direct withdrawal.
it.each<[string, BurnMemo, Buffer]>([
  ["a swap", { swap: SWAP }, toEscrow(PLAN.escrow)],
  ["a Sky move", { sky: SKY }, toEscrow(SKY_ESCROW)],
  ["a bridge-out", { bridge: BRIDGE }, toEscrow(BRIDGE_ESCROW)],
  [
    "a payout with a gas share",
    { stablecoin: { nonce: SWAP.nonce } },
    stablecoinPayload({ route: StablecoinWithdrawalRoute.DAI, daiForGas: 1n }),
  ],
])(
  "leaves out a whole burn whose messages each fund %s, and owes it no pass",
  async (_, memo, userPayload) => {
    const sent = SENT.map((withdrawal) => ({ ...withdrawal, userPayload }))
    const chain = await chainWith(sent)
    chain.events = eventsOf(sent, encodeWithdrawalMemo(memo))
    const fresh = await deviceOn(chain)
    expect(await fresh.rescan()).toMatchObject({ created: [], unread: [] })
    expect(await fresh.store.all()).toEqual([])
  },
)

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
      unread: [],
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
    expect(await sender.rescan()).toMatchObject({ created: [], reconciled: [], unread: [] })
    expect(await sender.only()).toEqual(before)
  })

  /** A burn of one, which the tracker names from its tx alone. */
  const one = { messages: [{ released: false }] }
  const elsewhere = { deployment: { ...DEPLOYMENT, l2Token: BURN, executor: EXECUTOR } }
  it.each<[string, Sent, Partial<WithdrawalRecord>, string[]]>([
    ["several its tx attests", SENT, {}, [BURN]],
    ["several, where the record names one", SENT, one, [BURN]],
    ["one its tx attests", [FIRST], one, []],
    ["none", [], {}, []],
    ["several a link sent, whose events are the link's", SENT, { source: "paylink" }, []],
    ["several on another deployment, which its own scan reads", SENT, elsewhere, []],
  ])(
    "is owed a pass while the PXE has no event of its burn: of %s",
    async (_, sent, held, owed) => {
      const chain = await chainWith(sent)
      chain.events = []
      const sender = await deviceOn(chain)
      await sender.store.create(sendersRecord({ ...lost, ...held }))
      expect(await sender.rescan()).toMatchObject({ created: [], reconciled: [], unread: owed })
    },
  )

  it("is owed a pass while the node does not hold its burn, until the burn is given up", async () => {
    const chain = await chainWith(SENT)
    chain.events = []
    chain.effect = async () => undefined
    const sender = await deviceOn(chain)
    await sender.store.create(sendersRecord(lost))
    expect(await sender.rescan()).toMatchObject({ unread: [BURN] })
    const failure = { code: "withdrawal.dropped" } as const
    const event = { type: "submissionFailed", failure, ...burnSeen(await sender.only()) } as const
    await sender.store.apply("sent", event)
    expect(await sender.rescan()).toMatchObject({ unread: [] })
  })
})

it("leaves a burn sent after the rescan to its sender: it lands though a node dropped it", async () => {
  const chain = await chainWith(SENT)
  const { events, receipt } = chain
  chain.events = []
  const sender = await deviceOn(chain)
  expect(await sender.rescan()).toMatchObject({ created: [], unread: [] })

  await sender.store.create(sendersRecord())
  const sent = sender.submission()
  await sent.stamp(BURN, { withdrawals: identitiesOf(SENT) })
  const seen = burnSeen(await sender.only())
  chain.receipt = async () => ({ status: TxStatus.DROPPED })
  await sender.track()
  expect(await sender.only()).toMatchObject({ phase: "submitting" })

  Object.assign(chain, { events, receipt })
  await sender.track()
  const failure = { code: "withdrawal.dropped" } as const
  await sender.store.apply("sent", { type: "submissionFailed", failure, ...seen })
  sent.stop()
  expect(await sender.rescan()).toMatchObject({ created: [], reconciled: [], unread: [] })
  const landed = await sender.only()
  expect(landed.phase).toBe("finalizing_l1")
  expect(withdrawalMessages(landed)).toEqual(boundTo(SENT))
})
