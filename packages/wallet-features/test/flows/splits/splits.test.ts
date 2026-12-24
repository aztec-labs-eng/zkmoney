// @vitest-environment node
/**
 * A split share's paid state has one owner, its request: a confirm writes only the request, and
 * `splitsPublish` publishes the share from it. A cancel closes the split's requests once it lands.
 * A version another device published reaches this device's requests before it publishes again. The
 * first publish tells the tagged payers of their shares, and so does a second try of it.
 */
import { afterEach, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import {
  createOperations,
  createProver,
  createRequests,
  createSplits,
  encodeSplit,
  memoryBackend,
  memoryStore,
  openDatabase,
  pageSponsors,
  splitLinkKey,
  splitShareRequestId,
  splitShareRows,
  startRuntime,
  type Split,
} from "@obsidion/front-core/headless"
import {
  bundledLinkLocator,
  bundledNoticeboard,
  getHardcodedArtifact,
  linkRecordPayloads,
  LinkKind,
  sealLinkPayload,
} from "@obsidion/sdk"
import {
  cancelSplit,
  confirmSharePaid,
  planFirstPublish,
  splitTasks,
  type SplitSession,
} from "../../../src/flows/splits/splits"
import { openSplitPageFlow } from "../../../src/flows/splits/splitPageFlow"
import { messageAccount } from "../../../../sdk/test/utils/noticeboard/fakeNoticeboard"
import { anyCall } from "../../fixtures/sponsorPolicy"
import { later, sessions } from "../../../../front-core/test/engine/taskTable"

const NET = "0xnet"
const SECRET = new Fr(7n)
const SPLIT: Split = {
  createdAt: 0,
  note: "Dinner",
  token: { address: "0x" + "aa".repeat(32), decimals: 6, symbol: "USDC" },
  requester: { tag: "joe" },
  mineAtomic: 10_000_000n,
  shares: [
    { payer: { tag: "ada" }, amountAtomic: 10_000_000n, state: "owed" },
    { payer: { name: "Sam" }, amountAtomic: 10_000_000n, state: "owed" },
  ],
  cancelled: false,
}
const KEY = splitLinkKey(SECRET, 0)
const { seed } = KEY
const requestOf = (share: number) => splitShareRequestId(seed, share)
/** SPLIT as another device left it: share 1 confirmed paid another way. */
const CONFIRMED_THERE: Split = {
  ...SPLIT,
  shares: [SPLIT.shares[0]!, { ...SPLIT.shares[1]!, state: "paidOutside" }],
}

type Node = { getPrivateLogsByTags(args: { tags: unknown[] }): Promise<unknown[][]> }
const noSplits: Node = { getPrivateLogsByTags: async ({ tags }) => tags.map(() => []) }

/** A chain holding `split` as version `version` of split `index`, sealed under its real key. */
function chainWith(split: Split, version: number, index = 0): Node {
  const key = splitLinkKey(SECRET, index)
  const logs = linkRecordPayloads({ version, bytes: encodeSplit(split) }).map((part) => ({
    logData: [Fr.ZERO, ...sealLinkPayload(LinkKind.Split, key, part)],
    txHash: "0x" + "01".repeat(32),
    blockNumber: 10,
  }))
  return { getPrivateLogsByTags: async ({ tags }) => tags.map((_, i) => (i === 0 ? logs : [])) }
}

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

/** An account session holding `split` as split 0 at version 1 and its owed share requests, over `node`. */
async function seeded(node: Node = noSplits, split: Split = SPLIT) {
  const db = openDatabase(memoryBackend())
  const payments = memoryStore({ rows: [], deposits: [], loaded: true, failed: false })
  const requests = createRequests({
    milestones: { reached: () => true },
    db,
    payments: payments.readonly,
  })
  const splits = createSplits({ db })
  const wallet = later<unknown>("wallet")
  const contractService = later<unknown>("contractService")
  const account = later<unknown>("account")
  const operations = createOperations({ db, now: () => 0 })
  const prover = {
    runUserFlow: vi.fn(() => new Promise(() => {})),
    runBackground: vi.fn(() => new Promise(() => {})),
  }
  wallet.ready({ node, networkId: NET })
  contractService.ready(bundledLinkLocator)
  account.ready({})
  const session = {
    db,
    requests,
    splits,
    auth: { getSecretKey: async () => SECRET },
    wallet: wallet.service,
    contractService: contractService.service,
    account: account.service,
    operations,
    page: {
      now: () => 0,
      platform: { passkey: { isCancelled: () => false } },
      prover,
    },
  } as unknown as SplitSession
  await Promise.all([requests.ready, splits.ready, operations.ready])
  await db.write(async (w) => {
    await splits.apply(
      { type: "saved", index: 0, version: 1, operationId: "split_0_1", ...split },
      w,
    )
    for (const row of splitShareRows(split, 0, seed, NET)) await requests.add(row, w)
  })
  ends.push(
    requests.view.subscribe(() => {}),
    splits.view.subscribe(() => {}),
  )
  return { session, requests, splits, operations, prover }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 50))

/**
 * `vi.waitFor` with a deadline that measures the Tasks, not the host. A run's first `readSplit` loads
 * the hash WASM and derives the link locator's addresses, which outlasts the 1s default when every
 * core runs a test.
 */
const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 30_000 })

it("confirms a share by its request alone, and the Task publishes it paid another way, never owed", async () => {
  const { session, requests, splits } = await seeded()
  await confirmSharePaid(session, 0, 1)
  expect((await requests.all()).find((r) => r.id === requestOf(1))).toMatchObject({
    status: "fulfilled",
    paidOutside: true,
  })
  expect(splits.view.get().records).toMatchObject([
    { version: 1, shares: [{ state: "owed" }, { state: "owed" }] },
  ])

  const saved: [number, string][] = []
  ends.push(
    splits.view.subscribe(() => {
      const record = splits.view.get().records[0]
      if (record) saved.push([record.version, record.shares[1]!.state])
    }),
  )
  const h = sessions(startRuntime)
  h.tasks.push(...splitTasks(session))
  h.start()
  ends.push(h.end)
  await eventually(() => expect(splits.view.get().records[0]?.version).toBe(2))
  await settled()
  expect(splits.view.get().records).toMatchObject([
    {
      version: 2,
      operationId: expect.stringMatching(/^split_0_2_/),
      shares: [{ state: "owed" }, { state: "paidOutside" }],
    },
  ])
  expect(saved.filter(([version]) => version > 1)).toEqual(
    saved.filter(([version, state]) => version > 1 && state === "paidOutside"),
  )
})

it("marks a tagged share, a named one and one of two open places paid, and leaves the other owed", async () => {
  const place = { payer: { open: true }, amountAtomic: 10_000_000n, state: "owed" } as const
  const { session, splits } = await seeded(noSplits, {
    ...SPLIT,
    shares: [...SPLIT.shares, place, place],
  })
  const flow = openSplitPageFlow({ session, index: 0 }, () => ({ cancelled() {} }))
  for (const share of [0, 1, 2]) {
    flow.openConfirm(share)
    await flow.confirm()
    expect(flow.state.get()).toMatchObject({ busy: false, sheet: undefined })
  }
  run(session, "splitsPublish")
  await eventually(() => expect(splits.view.get().records[0]?.version).toBe(2))
  expect(splits.view.get().records[0]!.shares.map((s) => s.state)).toEqual([
    "paidOutside",
    "paidOutside",
    "paidOutside",
    "owed",
  ])
})

it("keeps a cancelled split's owed requests open until its cancel lands, then cancels them", async () => {
  const { session, requests, splits, operations } = await seeded()
  const statuses = () =>
    Promise.all([0, 1].map(async (share) => (await requests.get(requestOf(share)))?.status))

  await cancelSplit(session, 0)
  run(session, "splitsPublish")
  await settled()
  const record = splits.view.get().records[0]
  expect(record).toMatchObject({ version: 2, cancelled: true })
  expect(await statuses()).toEqual(["pending", "pending"])

  await operations.apply(record!.operationId!, { type: "settled", at: 0 })
  await eventually(async () => expect(await statuses()).toEqual(["cancelled", "cancelled"]))
})

/** Starts `names` of the session's split Tasks. */
function run(session: SplitSession, ...names: string[]) {
  const h = sessions(startRuntime)
  h.tasks.push(...splitTasks(session).filter((t) => names.includes(t.name)))
  h.start()
  ends.push(h.end)
}

it("takes a share another device confirmed before it publishes again, so the share is never owed again", async () => {
  const { session, requests, splits } = await seeded(chainWith(CONFIRMED_THERE, 2))
  await confirmSharePaid(session, 0, 0)
  run(session, "splitsPublish")

  await eventually(() => expect(splits.view.get().records[0]?.version).toBe(3))
  await settled()
  expect(splits.view.get().records).toMatchObject([
    { version: 3, shares: [{ state: "paidOutside" }, { state: "paidOutside" }] },
  ])
  expect(await requests.get(requestOf(1))).toMatchObject({ paidOutside: true })
})

it("reads a held split again, and takes the shares and the cancel another device published", async () => {
  const { session, requests, splits } = await seeded(
    chainWith({ ...CONFIRMED_THERE, cancelled: true }, 2),
  )
  run(session, "splitsRebuild", "splitsPublish")

  await eventually(() => expect(splits.view.get().records[0]?.version).toBe(2))
  await settled()
  expect(splits.view.get().records).toMatchObject([{ version: 2, cancelled: true }])
  const rows = await requests.all()
  expect([0, 1].map((share) => rows.find((r) => r.id === requestOf(share)))).toMatchObject([
    { status: "cancelled" },
    { status: "fulfilled", paidOutside: true },
  ])
})

it("cancels with every confirm kept, this device's unpublished one and another device's published one", async () => {
  const { session, requests, splits } = await seeded(chainWith(CONFIRMED_THERE, 2))
  await confirmSharePaid(session, 0, 0)

  await cancelSplit(session, 0)
  expect(splits.view.get().records).toMatchObject([
    { version: 3, cancelled: true, shares: [{ state: "paidOutside" }, { state: "paidOutside" }] },
  ])
  const rows = await requests.all()
  expect([0, 1].map((share) => rows.find((r) => r.id === requestOf(share)))).toMatchObject([
    { status: "fulfilled", paidOutside: true },
    { status: "fulfilled", paidOutside: true },
  ])
})

/** The boot after a tab that closed before its publishes were sent: each of them fails. */
const reload = (operations: Awaited<ReturnType<typeof seeded>>["operations"]) =>
  operations.sweep(0, 0)

it("publishes a cancel again when the tab closed before its publish was sent", async () => {
  const { session, splits, operations } = await seeded()
  await cancelSplit(session, 0)
  run(session, "splitsPublish")
  await settled()
  expect(splits.view.get().records).toMatchObject([{ version: 2, cancelled: true }])

  await reload(operations)
  await eventually(() => expect(splits.view.get().records[0]?.version).toBe(3))
  expect(splits.view.get().records).toMatchObject([
    { version: 3, cancelled: true, operationId: expect.stringMatching(/^split_0_3_/) },
  ])
})

it.each([
  {
    what: "a cancel the tab closed on",
    before: async ({ session, operations }: Awaited<ReturnType<typeof seeded>>) => {
      await cancelSplit(session, 0)
      await reload(operations)
    },
    version: 3,
    userFlows: 1,
  },
  {
    what: "a share confirmed paid",
    before: ({ session }: Awaited<ReturnType<typeof seeded>>) => confirmSharePaid(session, 0, 1),
    version: 2,
    userFlows: 0,
  },
])(
  "publishes $what for the Task as a background Operation, behind the user's and out of the bell",
  async ({ before, version, userFlows }) => {
    const seededSession = await seeded()
    const { session, splits, operations, prover } = seededSession
    await before(seededSession)
    const listed = operations.ended.get().map((r) => r.operationId)
    run(session, "splitsPublish")

    await eventually(() => expect(prover.runBackground).toHaveBeenCalledOnce())
    const published = splits.view.get().records[0]
    expect(published?.version).toBe(version)
    expect(prover.runUserFlow).toHaveBeenCalledTimes(userFlows)
    expect(
      operations.view.get().records.find((r) => r.operationId === published?.operationId),
    ).toMatchObject({ background: true, state: "local" })
    expect(operations.running.get()).toEqual([])
    expect(operations.ended.get().map((r) => r.operationId)).toEqual(listed)
  },
)

it("publishes every other split when one split's publish fails again, then backs off", async () => {
  let reads = 0
  const { session, splits, operations } = await seeded({
    getPrivateLogsByTags: async (args) => {
      if (reads++ === 0) throw new Error("node down")
      return noSplits.getPrivateLogsByTags(args)
    },
  })
  await splits.apply({ type: "saved", index: 1, version: 1, operationId: "split_1_1", ...SPLIT })
  for (const operationId of ["split_0_1", "split_1_1"]) {
    await operations.begin({ operationId, flow: "split", summary: "Split" }, 0)
    await operations.apply(operationId, { type: "handedOff", at: 0 })
  }
  await reload(operations)
  run(session, "splitsPublish")

  const versions = () => splits.view.get().records.map((r) => r.version)
  await eventually(() => expect(versions().sort()).toEqual([1, 2]))
  await settled()
  expect(versions().sort()).toEqual([1, 2])
})

it("cancels again over a version another device published since the cancel's publish failed", async () => {
  let chain = noSplits
  const { session, splits, operations } = await seeded({
    getPrivateLogsByTags: (args) => chain.getPrivateLogsByTags(args),
  })
  await cancelSplit(session, 0)
  chain = chainWith(CONFIRMED_THERE, 3)
  run(session, "splitsPublish")

  await reload(operations)
  await eventually(() => expect(splits.view.get().records[0]?.version).toBe(4))
  expect(splits.view.get().records).toMatchObject([
    { version: 4, cancelled: true, shares: [{ state: "owed" }, { state: "paidOutside" }] },
  ])
})

it("reads a split another device made, past more owed splits than one pass re-reads", async () => {
  const { session, splits } = await seeded(chainWith(SPLIT, 1, 70))
  await session.db.write(async (w) => {
    for (let index = 1; index < 70; index++)
      await splits.apply(
        { type: "saved", index, version: 1, operationId: `split_${index}_1`, ...SPLIT },
        w,
      )
  })
  run(session, "splitsRebuild")

  await eventually(() => expect(splits.view.get().records.map((r) => r.index)).toContain(70))
})

it("sends the tagged shares with the split's record, and each other payer's voucher after it", () => {
  const share = (payer: Split["shares"][number]["payer"]) =>
    ({ payer, amountAtomic: 1n, state: "owed" } as const)
  const split = (tagged: number, others: number): Split => ({
    ...SPLIT,
    shares: [
      ...Array.from({ length: tagged }, (_, i) => share({ tag: `payer${i}` })),
      ...Array.from({ length: others }, () => share({ open: true })),
    ],
  })
  const indexes = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i)
  expect(planFirstPublish(split(9, 7), 3, 3)).toEqual({ posts: indexes(0, 9), after: [] })
  // Four calls of record and two of posts are past the five one tx holds.
  expect(planFirstPublish(split(9, 7), 3, 4)).toEqual({
    posts: [],
    after: [{ operationId: "split-shares_3", kind: "posts", shares: indexes(0, 9) }],
  })
  const withWays = {
    ...split(9, 7),
    payDetails: { methods: [1] } as unknown as NonNullable<Split["payDetails"]>,
  }
  expect(planFirstPublish(withWays, 3, 1)).toEqual({
    posts: indexes(0, 9),
    after: [
      { operationId: "split-vouchers_3_0", kind: "vouchers", shares: indexes(9, 5) },
      { operationId: "split-vouchers_3_1", kind: "vouchers", shares: indexes(14, 2) },
    ],
  })
})

/** Gives `session` a wallet that sends, a sponsor and a Registry; returns how many calls each tx held. */
async function sending(session: SplitSession, node: Node): Promise<number[]> {
  const sent: number[] = []
  const wallet = later<unknown>("wallet")
  const contractService = later<unknown>("contractService")
  const account = later<unknown>("account")
  wallet.ready({
    node,
    networkId: NET,
    pxe: {
      getContractArtifact: async () => ({}),
      getContractInstance: async () => ({ originalContractClassId: Fr.ONE }),
    },
    sendTx: async (
      payload: { extraHashedArgs: unknown[] },
      { onTxHash }: { onTxHash(txHash: string): Promise<void> },
    ) => {
      await onTxHash("0x" + "02".repeat(32))
      sent.push(payload.extraHashedArgs.length)
    },
  })
  const classes = (name: string) =>
    name === DEFAULT_CONTRACTS.noticeboard ? bundledNoticeboard : bundledLinkLocator
  contractService.ready({
    getConfiguredClassId: () => undefined,
    getKnownClassIds: (name: never) => classes(name).getKnownClassIds(name),
    getArtifactForClass: (id: never, name: never) => classes(name).getArtifactForClass(id, name),
  })
  account.ready(await messageAccount())
  const ada = (await messageAccount()).getAddress().toString()
  Object.assign(session, {
    wallet: wallet.service,
    contractService: contractService.service,
    account: account.service,
    transfers: { all: async () => [] },
  })
  Object.assign(session.page, {
    prover: createProver({ now: () => 0 }),
    chain: { resolveTag: async () => ({ status: "resolved", l2Address: ada }) },
    sponsors: {
      ...pageSponsors(),
      context: async () => ({
        fpcAddress: AztecAddress.fromStringUnsafe("0x" + "0a".repeat(32)),
        fpcArtifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
        railId: 0,
        gate: "nameClaim",
        policy: await anyCall(),
      }),
    },
  })
  return sent
}

it.each([
  {
    what: "its record failed and nothing is on chain",
    chain: noSplits,
    failed: "split_0_1",
    calls: 2,
  },
  {
    what: "its record landed and a later version failed",
    chain: chainWith(SPLIT, 1),
    failed: "split_0_1",
    calls: 1,
  },
  {
    what: "its record landed and the shares alone failed",
    chain: chainWith(SPLIT, 1),
    failed: "split-shares_0",
    calls: 1,
  },
])(
  "tells the payers again only when they heard nothing: $what",
  async ({ chain, failed, calls }) => {
    const { session, operations } = await seeded(chain)
    const sent = await sending(session, chain)
    await operations.begin({ operationId: failed, flow: "split", summary: "Split" }, 0)
    await operations.apply(failed, { type: "handedOff", at: 0 })
    operations.release(failed)
    await reload(operations)
    run(session, "splitsPublish")

    await eventually(() => expect(sent).toEqual([calls]))
    await settled()
    expect(sent).toEqual([calls])
  },
)
