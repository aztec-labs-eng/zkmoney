/**
 * An account's withdrawals in the engine: a fresh sign-in's rescan rebuilds its burns once the
 * deposits are replayed, a burn a killed page left resumes to done, and a reorg reopens one.
 */
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { createPace } from "@obsidion/core/cadence"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createCatchUp,
  createProver,
  memoryBackend,
  memoryStore,
  openDatabase,
  openSessionCore,
  queries,
  type DatabaseBackend,
  type TrackerRails,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import type {
  ObsidionAccount,
  ObsidionWallet,
  OxideTokenImmutables,
  PortalDomain,
  ScannedWithdrawEvent,
  TokenService,
  WithdrawalExecutor,
  WithdrawEventSource,
} from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { getAddress, parseUnits, type Address, type Hex } from "viem"
import { createEngine, type DepositPass, type OpenedAccount } from "../src/app/engine"
import { openWithdrawals, type WithdrawalsDeps } from "../src/app/withdrawals"
import { account, activity, NOTHING_YET } from "./harness"

const ADDRESS = `0x${"0a".repeat(32)}`
const BURN = `0x${"11".repeat(32)}` as Hex
const WITHDRAWAL_ID = `0x${"ab".repeat(32)}` as Hex
const SELF_FINALIZE = `0x${"f1".repeat(32)}` as Hex
const RELEASE = `0x${"ef".repeat(32)}` as Hex
const HOUR = 3_600_000
const TUPLE = {
  portal: `0x${"70".repeat(20)}`,
  token: `0x${"da".repeat(20)}`,
  l2Token: `0x${"2a".repeat(32)}`,
  plainWithdrawalExecutor: getAddress(`0x${"e8".repeat(20)}`),
} as OxideEnvTuple
const ASSERTION = {
  credentialId: "id",
  authenticatorData: "00",
  clientDataJSON: "7b7d",
  signature: "30",
}

/** The node's answer for every transaction, and whether L1 released the burn. */
const chain = { status: TxStatus.PROVEN, spent: false }
const WALLET = {
  networkId: "0xnet",
  node: {
    getTxReceipt: async () => ({
      status: chain.status,
      ...(chain.status !== TxStatus.PENDING && { blockNumber: 100 }),
    }),
  },
  pxe: { sync: async () => {} },
} as unknown as ObsidionWallet
const ACCOUNT = { getAddress: () => ({ toString: () => ADDRESS }) } as unknown as ObsidionAccount
const TOKEN = {
  fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: 18 }),
  getTokenContract: async () => ({}),
} as unknown as TokenService
const rails = async (): Promise<TrackerRails> => ({
  deployment: { portal: TUPLE.portal as Hex, l2Token: TUPLE.l2Token },
  finalizationReader: {
    isSpent: async () => chain.spent,
    resolveL1TxHash: async () => RELEASE,
  },
})

/** A burn of the account's on chain, as its recovery events name it. */
const BURNED: ScannedWithdrawEvent = {
  txHash: `0x${"0b".repeat(32)}`,
  blockNumber: 50,
  withdrawalId: `0x${"3a".repeat(32)}`,
  executor: TUPLE.plainWithdrawalExecutor as Address,
  withdrawalFee: 0n,
  l1Recipient: getAddress(`0x${"dd".repeat(20)}`),
  amount: parseUnits("10", 18),
  proverTip: 0n,
  relayerTip: WITHDRAW_RELAYER_TIP,
}

/** The deployment's reads, and the account's recovery events, whose scans it counts. */
function chainReads() {
  const query = queries({
    pace: createPace(),
    visible: memoryStore(true).readonly,
    now: () => Date.now(),
  })
  const executor = query<[Address], WithdrawalExecutor>("withdrawalExecutor", {
    load: async (address) => ({ address, fee: 0n } as unknown as WithdrawalExecutor),
  })
  const scans: unknown[] = []
  const reads: Pick<WithdrawalsDeps, "chain" | "events"> = {
    chain: {
      oxideTuple: query<[], OxideEnvTuple>("oxideTuple", { load: async () => TUPLE })(),
      tokenMetadata: query<[Address], { symbol: string; decimals: number }>("tokenMetadata", {
        load: async () => ({ symbol: "DAI", decimals: 18 }),
      }),
      tokenImmutablesOf: query<[string], OxideTokenImmutables>("tokenImmutablesOf", {
        load: async () => ({ portal: TUPLE.portal } as unknown as OxideTokenImmutables),
      }),
      portalDomain: query<[Address], PortalDomain>("portalDomain", {
        load: async () => ({} as PortalDomain),
      }),
      withdrawalExecutorAt: (address: Address) => executor(address),
    },
    events: (source): WithdrawEventSource => {
      scans.push(source)
      return {
        headBlock: async () => 100,
        listWithdrawals: async () => [BURNED],
        scanWithdrawals: async () => ({ withdrawals: [BURNED], unread: [] }),
        blockTimestampMs: async () => 1_234_000,
      }
    },
  }
  return { reads, scans }
}

/** The account a page opens over `backend`, as `account.ts` composes it: the slice first, then the core. */
function opened(
  backend: DatabaseBackend,
  over: Partial<WithdrawalsDeps> = {},
  replayDeposits: () => Promise<DepositPass> = async () => "stored",
) {
  const db = openDatabase(backend)
  const now = () => Date.now()
  const withdrawals = openWithdrawals({
    db,
    now,
    wallet: WALLET,
    account: ACCOUNT,
    token: TOKEN,
    rails,
    ...chainReads().reads,
    ...over,
  })
  const session = openSessionCore({
    db,
    now,
    sinceLoad: () => performance.now(),
    catchUp: createCatchUp(),
    account: true,
    slice: withdrawals.slice,
  })
  const held = account({
    address: ADDRESS,
    operations: session.operations,
    milestones: session.milestones,
    withdrawals: session.withdrawals,
    withdrawalTasks: withdrawals.tasks(session),
    node: WALLET.node as OpenedAccount["node"],
    // Each scan pass reads the first balance, as its coordinator does.
    activity: activity(memoryStore(NOTHING_YET).readonly, () =>
      session.milestones.mark("firstBalance"),
    ),
    replayDeposits,
  })
  return { held, session }
}

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
  Object.assign(chain, { status: TxStatus.PROVEN, spent: false })
  vi.useRealTimers()
})

/** An engine page whose sign-in opens `held`, signed in. */
async function signIn(held: OpenedAccount) {
  const pace = createPace()
  const visible = memoryStore(true)
  const now = () => Date.now()
  const engine = createEngine({
    build: "test",
    network: "sandbox",
    threads: true,
    prover: "wasm",
    gate: createProver({ now }),
    boot: async () => ({
      store: "opfs",
      rollupAddress: `0x${"a8".repeat(20)}`,
      identity: "l1",
      blockNumber: async () => 100,
      feesAboveCap: async () => false,
      find: async () => ({ stale: false, open: async () => held }),
      stop: async () => {},
    }),
    query: queries({ pace, visible, now }),
    runtime: {
      db: openDatabase(memoryBackend()),
      visible,
      pace,
      now,
      sinceLoad: () => performance.now(),
    },
    removeData: async () => {},
    ceremony: undefined,
    createPasskey: () => Promise.reject(new Error("no passkey")),
    reload: () => {},
  })
  // The app's bridge watches the state, which reads the balance.
  const unwatch = engine.state.subscribe(() => {})
  ends.push(() => {
    unwatch()
    engine.close()
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(JSON.parse(await engine.request("signIn", JSON.stringify(ASSERTION)))).toMatchObject({
    ok: true,
  })
  await vi.advanceTimersByTimeAsync(0)
}

/** A burn mined an hour ago, then patched with `fields`. */
async function seedBurn(
  session: ReturnType<typeof opened>["session"],
  fields: Partial<WithdrawalRecord> & Pick<WithdrawalRecord, "phase">,
) {
  await session.withdrawals.ready
  await session.withdrawals.create({
    localId: "w1",
    networkId: "0xnet",
    recipient: `0x${"b0".repeat(20)}`,
    recipientProvenance: "saved-recipient",
    amount: "1",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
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

describe("an account's withdrawals in the engine", () => {
  it("rebuilds a fresh sign-in's burn once the deposits are replayed, and reads the burns once", async () => {
    vi.useFakeTimers()
    const passes: DepositPass[] = ["short"]
    const { reads, scans } = chainReads()
    const { held, session } = opened(
      memoryBackend(),
      { ...reads, rails: async () => null },
      async () => passes.shift() ?? "stored",
    )

    await signIn(held)
    // The first balance is in, and the first pass fell short.
    expect(scans).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await session.withdrawals.all()).toEqual([
      expect.objectContaining({ l2TxHash: BURNED.txHash, rebuilt: true }),
    ])
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(scans).toHaveLength(1)
  })

  it("rebuilds the burns of the tokens beside Main it is given, Main's too", async () => {
    vi.useFakeTimers()
    const getTokenContract = vi.fn(async () => ({}))
    const share = {
      tokenService: { ...TOKEN, getTokenContract } as unknown as TokenService,
      tuple: { ...TUPLE, l2Token: `0x${"5a".repeat(32)}` } as OxideEnvTuple,
    }
    const { reads, scans } = chainReads()
    const { held } = opened(memoryBackend(), { ...reads, shares: async () => [share] })

    await signIn(held)
    await vi.advanceTimersByTimeAsync(30_000)

    expect(scans).toHaveLength(2)
    expect(getTokenContract).toHaveBeenCalled()
  })

  it("hands the rescan's sighting of a burn to the onSighted it is given", async () => {
    vi.useFakeTimers()
    const onSighted = vi.fn()
    const { reads, scans } = chainReads()
    const { held } = opened(memoryBackend(), { ...reads, onSighted })

    await signIn(held)
    await vi.advanceTimersByTimeAsync(30_000)

    expect(scans).toEqual([expect.objectContaining({ onSighted })])
  })

  it("resumes to done a burn a killed page left finalizing with its own finalize sent", async () => {
    vi.useFakeTimers()
    const backend = memoryBackend()
    await seedBurn(opened(backend).session, {
      phase: "finalizing_l1",
      phaseEnteredAt: Date.now() - HOUR,
      withdrawalId: WITHDRAWAL_ID,
      finalizeTxHash: SELF_FINALIZE,
    })
    const { held, session } = opened(backend)
    chain.spent = true

    await signIn(held)
    await vi.advanceTimersByTimeAsync(20_000)

    expect(await session.withdrawals.get("w1")).toMatchObject({
      phase: "done",
      l1TxHash: RELEASE,
      finalizeTxHash: SELF_FINALIZE,
    })
  })

  it("reopens the operation and the withdrawal of a burn a reorg took back to the mempool", async () => {
    vi.useFakeTimers()
    const { held, session } = opened(memoryBackend())
    await session.operations.ready
    await session.operations.begin({ operationId: "burn", flow: "withdraw", summary: "" })
    await session.operations.apply("burn", { type: "sent", txHash: BURN })
    await session.operations.apply("burn", { type: "settled", at: Date.now() })
    await seedBurn(session, { phase: "finalizing_l1", withdrawalId: WITHDRAWAL_ID })
    chain.status = TxStatus.PENDING

    // The pass at sign-in reads the receipt.
    await signIn(held)

    expect((await session.operations.get("burn"))?.state).toBe("sent")
    expect(await session.withdrawals.get("w1")).toMatchObject({
      phase: "awaiting_proven",
      reorgEpoch: 1,
    })
  })
})

describe("a relaunch", () => {
  it.each([
    {
      killed: "before the burn's hash was saved",
      hash: undefined,
      operation: { state: "failed", cause: "interrupted" },
      withdrawal: { phase: "failed", failure: { code: "withdrawal.interrupted" } },
    },
    {
      killed: "after the burn's hash was saved",
      hash: BURN,
      operation: { state: "settled" },
      // Left for the tracker, which reads the burn's effect to mine it.
      withdrawal: { phase: "submitting", l2TxHash: BURN },
    },
  ])(
    "ends a withdrawal the page was killed on $killed",
    async ({ hash, operation, withdrawal }) => {
      vi.useFakeTimers()
      const backend = memoryBackend()
      const killed = opened(backend).session
      await Promise.all([killed.operations.ready, killed.withdrawals.ready])
      const startTime = Date.now() - HOUR
      await killed.operations.begin(
        { operationId: "burn", flow: "withdraw", summary: "" },
        startTime,
      )
      await killed.operations.apply("burn", { type: "proving", at: startTime })
      await killed.withdrawals.create({
        localId: "w1",
        operationId: "burn",
        networkId: "0xnet",
        recipient: `0x${"b0".repeat(20)}`,
        recipientProvenance: "saved-recipient",
        amount: "1",
        tokenSymbol: "DAI",
        tokenDecimals: 18,
        phase: "submitting",
        startTime,
      })
      if (hash) {
        await killed.operations.apply("burn", { type: "sent", txHash: hash })
        await killed.withdrawals.apply("w1", {
          type: "patch",
          fields: { phase: "submitting", l2TxHash: hash },
        })
      }
      const { held, session } = opened(backend)

      await signIn(held)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(await session.operations.get("burn")).toMatchObject(operation)
      expect(await session.withdrawals.get("w1")).toMatchObject(withdrawal)
    },
  )
})
