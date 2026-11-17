/**
 * An account's Savings moves in the engine: after sign-in the transfer scan reads each holding's
 * share token, a move another device made is rebuilt and settled, and a pending one settles, with
 * neither reaching a send or an L1 step. The withdrawal rescan reads the Sky share tokens, and its
 * sighting of a vault move's burn rebuilds that move on a fresh device. The page refuses a
 * move's own L1 step and its send, and the activity lists a move's burn as no withdrawal of its own.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createBalanceStore,
  createCatchUp,
  createMilestones,
  createMoveStore,
  createOperations,
  createProver,
  createWithdrawals,
  executorRoutes,
  fixed,
  liveMoveRails,
  memoryBackend,
  memoryStore,
  movesPorts,
  openDatabase,
  openSessionCore,
  service,
  type BurnRequest,
  type ChainReads,
  type MovePorts,
  type MoveStore,
  type MovesAccount,
  type Service,
  type TransferScan,
} from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { getAddress, type Address, type Hex, type PublicClient } from "viem"
import { openActivity } from "../src/app/activity"
import type { OpenedAccount } from "../src/app/engine"
import { movesRescan, openSavingsTasks, pagePlatform } from "../src/app/moves"
import { openWithdrawals, type WithdrawalsDeps } from "../src/app/withdrawals"
import {
  DAI_PORTAL,
  FEED,
  SKY_HOLDING,
  VAULT_HOLDING,
  fakeEscrowRoutes,
} from "../../front-core/test/services/moves/fixtures"
import { moveWorld, runRoute, type MoveWorld } from "../../front-core/test/services/moves/moveWorld"
import { account, holding, running, SIGN_IN } from "./harness"

const ADDRESS = `0x${"1f".repeat(32)}`
const TOKEN = `0x${"2a".repeat(32)}`
const MAIN = `0x${"a1".repeat(20)}` as Address
const TARGET = `0x${"7e".repeat(20)}` as Address
const RECOVERY = `0x${"aa".repeat(20)}` as Address
const CALL = { to: `0x${"c0".repeat(20)}` as Address, data: "0x01" as Hex }
const NONE = { records: [], loaded: true, failed: false }
/** Main's deployment, as the withdrawal rescan reads it. */
const TUPLE = {
  portal: DAI_PORTAL,
  token: `0x${"da".repeat(20)}`,
  l2Token: TOKEN,
  plainWithdrawalExecutor: getAddress(`0x${"e8".repeat(20)}`),
} as OxideEnvTuple

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

/**
 * The world's ports as a Task gets them: its rails, and its account with every member refusing
 * that reaches a send-path port or an L1 step. A burn reads the move's summary, its sponsor, its
 * limit and its co-signer, and a release reads the co-signer too. `reached` keeps each refusal it
 * meets.
 */
function tasksOnly(world: MoveWorld, reached: string[]): MovePorts {
  const refuse = (what: string) => async (): Promise<never> => {
    reached.push(what)
    throw new Error(`a move's Task reached its ${what}`)
  }
  const account: MovesAccount = {
    ...world.ports.account,
    burn: refuse("burn: its summary, sponsor, limit and co-signer"),
    releaseArgs: refuse("release: its co-signer"),
    runRoute: refuse("route's run"),
    recovery: { sign: refuse("recovery's signature"), send: refuse("recovery") },
  }
  return { rails: world.ports.rails, account }
}

/**
 * The engine, signed in to an account whose moves are `world`'s, while the app listens. `holdings`:
 * the share tokens of the deployment's holdings, which `scan` reads.
 */
async function signIn(
  world: MoveWorld,
  ports: Service<MovePorts>,
  {
    catchUp = createCatchUp(),
    holdings = [] as string[],
    scan = { alsoRead: () => {}, refreshBalance: async () => {} } as Pick<
      TransferScan,
      "alsoRead" | "refreshBalance"
    >,
    withdrawalTasks = (() => []) as OpenedAccount["withdrawalTasks"],
  } = {},
) {
  const milestones = createMilestones({ catchUp, sinceLoad: () => 0 })
  const deployment = { holdings: holdings.map((l2Token) => ({ held: { l2Token } })), rejected: [] }
  const held = account({
    milestones,
    withdrawalTasks,
    savingsTasks: openSavingsTasks({
      ...world.deps,
      wallet: fixed("wallet", {} as ObsidionWallet),
      account: fixed("account", {} as ObsidionAccount),
      holdings: { read: async () => deployment } as unknown as Pick<ChainReads["holdings"], "read">,
      shareToken: async (l2Token) =>
        ({ tokenAddress: { toString: () => l2Token } } as unknown as TokenService),
      scan,
      milestones,
      ports: () => ports,
    }),
  })
  const page = running(holding(held))
  ends.push(page.stop, () => page.engine.close())
  expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
  return milestones
}

describe("the engine's moves", () => {
  it.each([
    { name: "rebuild and settle a move another device made", device: "another" },
    { name: "settle a move this device left pending", device: "this" },
  ] as const)("$name, and reach no send or L1 step", async ({ device }) => {
    const first = await moveWorld()
    const made = await first.service.add(SKY_HOLDING.id, 100n, "op-1")
    await runRoute(first, made, { assets: 97n, deposit: 90n })
    const world =
      device === "this" ? first : await moveWorld({ l1: first.l1, account: first.account })
    const reached: string[] = []

    await signIn(world, fixed("ports", tasksOnly(world, reached)))

    // A rebuilt move is a new record of the same nonce.
    const move = () => world.moves.view.get().records.find((m) => m.nonce === made.nonce)
    await vi.waitFor(() => expect(move()).toMatchObject({ phase: "claimed" }), { timeout: 5_000 })
    expect(reached).toEqual([])
  })

  it("rebuild a vault move another device made once the rescan sights its burn, with the vault unlisted, no shares held and no record here", async () => {
    const amount = 1_000n * 10n ** 18n
    const first = await moveWorld({ rail: "executor", balances: { [DAI_PORTAL]: amount } })
    const made = await first.service.add(VAULT_HOLDING.id, amount, "op-1")
    const burn = (await first.withdrawals.get(made.withdrawalLocalId ?? ""))?.l2TxHash ?? ""
    const world = await moveWorld({
      rail: "executor",
      unbound: true,
      l1: first.l1,
      account: first.account,
    })
    const rescan = movesRescan({
      chain: { holdings: { read: async () => ({ holdings: [VAULT_HOLDING], rejected: [] }) } },
    } as unknown as Parameters<typeof movesRescan>[0])
    const rails = liveMoveRails(
      [VAULT_HOLDING],
      [],
      {
        sky: () => fakeEscrowRoutes(world.l1) as never,
        executor: () => ({
          ...executorRoutes({ l1: world.l1.client, eth: { feed: FEED } }),
          commitment: async (secret, recipient) => world.l1.commitment(secret, recipient),
        }),
      },
      {
        moves: world.moves.view,
        balances: memoryStore(NONE).readonly,
        sighted: rescan.sighted,
        scope: "scope",
      },
    )
    const reached: string[] = []

    await signIn(world, fixed("ports", { ...tasksOnly(world, reached), rails }), {
      withdrawalTasks: sightingRescan(burn, rescan),
    })

    const move = () => world.moves.view.get().records.find((m) => m.nonce === made.nonce)
    await vi.waitFor(() => expect(move()).toMatchObject({ rail: "executor" }), { timeout: 5_000 })
    expect(reached).toEqual([])
  })

  it("hold the boot sync until they are replayed", async () => {
    const world = await moveWorld()
    let open!: () => void
    const opened = new Promise<void>((resolve) => (open = resolve))
    const ports = service("ports", { from: [], retry: "manual" }, async () => {
      await opened
      return tasksOnly(world, [])
    })
    const catchUp = createCatchUp()
    // A scan that rebuilds the history before the first balance opens the boot sync.
    const rebuilt = catchUp.begin()

    const milestones = await signIn(world, ports, { catchUp })
    rebuilt()
    await vi.waitFor(() => expect(milestones.reached("depositsReplayed")).toBe(true))

    expect(milestones.reached("movesReplayed")).toBe(false)
    open()
    await vi.waitFor(() => expect(milestones.reached("movesReplayed")).toBe(true))
  })
})

describe("the engine's Savings lookup", () => {
  it("has the transfer scan read each share token once, however many holdings name it", async () => {
    const world = await moveWorld()
    const share = (byte: string) => `0x${byte.repeat(32)}`
    const read: string[] = []
    const scan = {
      alsoRead: (token: string) => void read.push(token),
      refreshBalance: async () => {},
    }

    await signIn(world, fixed("ports", tasksOnly(world, [])), {
      holdings: [share("b1"), share("b2"), share("B1")],
      scan,
    })

    await vi.waitFor(() => expect(new Set(read)).toEqual(new Set([share("b1"), share("b2")])))
    expect(read).toHaveLength(2)
  })
})

/**
 * The account's withdrawal Tasks as `account.ts` opens them, with `rescan`'s share tokens and
 * sighting. Its only burn is a vault move's `burn`, which the node's source leaves out and
 * sights, as it does every burn whose memo names a vault move.
 */
function sightingRescan(burn: string, rescan: ReturnType<typeof movesRescan>) {
  const db = openDatabase(memoryBackend())
  const now = () => Date.now()
  const read = (value: unknown) => () => ({ read: async () => value })
  const withdrawals = openWithdrawals({
    db,
    now,
    wallet: { networkId: "0xnet", pxe: { sync: async () => {} } } as unknown as ObsidionWallet,
    account: { getAddress: () => ({ toString: () => ADDRESS }) } as unknown as ObsidionAccount,
    token: {
      fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: 18 }),
      getTokenContract: async () => ({}),
    } as unknown as TokenService,
    rails: async () => null,
    chain: {
      oxideTuple: read(TUPLE)(),
      tokenMetadata: read({ symbol: "DAI", decimals: 18 }),
      tokenImmutablesOf: read({ portal: TUPLE.portal }),
      portalDomain: read({}),
      withdrawalExecutorAt: read({}),
    } as unknown as WithdrawalsDeps["chain"],
    events: (source) => {
      const listWithdrawals = async () => (source.onSighted?.(burn), [])
      return {
        headBlock: async () => 100,
        listWithdrawals,
        scanWithdrawals: async () => ({ withdrawals: await listWithdrawals(), unread: [] }),
        blockTimestampMs: async () => undefined,
      }
    },
    shares: rescan.shares,
    onSighted: rescan.onSighted,
  })
  const session = openSessionCore({
    db,
    now,
    sinceLoad: () => 0,
    catchUp: createCatchUp(),
    account: true,
    slice: withdrawals.slice,
  })
  return withdrawals.tasks(session)
}

/** The account's moves ports over the page's platform, with no holding bound. */
async function pageMoves() {
  const db = openDatabase(memoryBackend())
  const now = () => 5_000
  const withdrawals = createWithdrawals({ db, now })
  const account = { getAddress: () => ADDRESS, getCompleteAddress: () => ADDRESS }
  const session = {
    wallet: fixed("wallet", {}),
    account: fixed("account", account),
    token: fixed("token", { getBalance: async () => 100n }),
    contractService: fixed("contractService", {}),
    withdrawals,
    withdrawalTracker: { name: "withdrawalTracker" },
    operations: createOperations({ db, now }),
    moves: createMoveStore(db),
    db,
    wake: () => undefined,
    balances: memoryStore(NONE).readonly,
    sighted: memoryStore(false).readonly,
    page: {
      now,
      prover: createProver({ now }),
      config: { holdings: undefined, network: "sandbox", l1ChainId: 1 },
      tokenServices: () => fixed("token", {}),
      chain: {
        holdings: { read: async () => ({ holdings: [], rejected: [] }) },
        oxideTuple: { read: async () => ({ portal: MAIN }) },
        txAmountCap: () => ({ read: async () => 1_000n }),
      },
    },
  } as unknown as Omit<Parameters<typeof movesPorts<never>>[0], "platform">
  const platform = pagePlatform({
    secret: new Fr(1n),
    l1: {} as PublicClient,
    recoveryAccount: RECOVERY,
  })
  const ports = movesPorts({ ...session, platform })
  ends.push(() => ports.close())
  return { moves: (await ports.ready()).account, withdrawals }
}

/** A burn into Savings from Main's bridge. */
const burn = {
  direction: "in",
  source: { portal: MAIN, l2Token: TOKEN, tuple: {} },
  amount: 1n,
  operationId: "op-in",
  withdrawalLocalId: "wd-in",
  holdingId: SKY_HOLDING.id,
} as unknown as BurnRequest

describe("the page's moves ports", () => {
  it.each([
    { step: "a route's run", run: (moves: MovesAccount) => moves.runRoute(CALL, TARGET) },
    { step: "a recovery", run: (moves: MovesAccount) => moves.recovery.send(CALL, TARGET) },
    { step: "a recovery's signature", run: (moves: MovesAccount) => moves.recovery.sign("0x22") },
  ])("refuse $step, which needs the person's own Ethereum wallet", async ({ run }) => {
    const { moves } = await pageMoves()
    await expect(run(moves)).rejects.toMatchObject({ code: "move.l1WalletNeeded" })
  })

  it("refuse a move's burn at its summary, before its withdrawal is recorded: the page sends no move yet", async () => {
    const { moves, withdrawals } = await pageMoves()
    await expect(moves.burn(burn)).rejects.toMatchObject({
      code: "invariant",
      detail: expect.stringContaining("summary"),
    })
    expect(await withdrawals.all()).toEqual([])
  })
})

/** The account's activity over `world`'s withdrawals and `moves`. */
function activityOf(world: MoveWorld, moves: Pick<MoveStore, "view">) {
  const now = () => world.clock.now
  const catchUp = createCatchUp()
  const core = openSessionCore({ db: world.db, now, sinceLoad: () => 0, catchUp, account: true })
  const activity = openActivity({
    db: world.db,
    now,
    transfers: core.transfers,
    links: core.paylinks,
    catchUp,
    visible: memoryStore(true).readonly,
    balance: { store: createBalanceStore({ db: world.db, now }), scope: "scope" },
    milestones: core.milestones,
    wallet: { networkId: "0xnet" } as ObsidionWallet,
    account: { getAddress: () => ({ toString: () => ADDRESS }) } as unknown as ObsidionAccount,
    token: {} as never,
    info: { address: TOKEN, symbol: "DAI", decimals: 18 },
    contracts: {} as never,
    deposits: core.sipaDeposits,
    operations: core.operations,
    withdrawals: world.withdrawals,
    moves,
    movesReplayed: memoryStore(true).readonly,
    l1ChainId: 1,
    masterSecret: new Fr(1n),
    network: Network.SANDBOX,
    nodeUrl: "http://node.test",
    resolveTag: async () => {
      throw new Error("no name resolves here")
    },
    contacts: core.contacts,
    linkFor: () => "",
  })
  ends.push(() => activity.scan.dispose())
  return activity
}

describe("the account's activity", () => {
  it.each([
    { name: "lists a move's burn as no withdrawal", moved: true, kinds: [] },
    { name: "lists a burn no move sent as a withdrawal", moved: false, kinds: ["withdrawal"] },
  ])("$name", async ({ moved, kinds }) => {
    const world = await moveWorld()
    await world.service.add(SKY_HOLDING.id, 100n, "op-1")
    const moves = moved ? world.moves : createMoveStore(openDatabase(memoryBackend()))
    const { list } = activityOf(world, moves)
    ends.push(list.subscribe(() => {}))

    await vi.waitFor(() => expect(list.get().complete).toBe(true))
    expect(list.get().items.map((item) => item.kind)).toEqual(kinds)
  })
})
