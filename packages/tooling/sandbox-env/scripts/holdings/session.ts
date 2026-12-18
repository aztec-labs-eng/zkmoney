/**
 * The session a `holdings` command runs in: the account's stores on its database, the moves ports,
 * and the engine's tasks under a runtime. Every move goes through the engine.
 */
import type { Pace } from "@obsidion/core/cadence"
import {
  holdingCatalog,
  type ExecutorHolding,
  type Holding,
  type SkyEscrowHolding,
} from "@obsidion/core/oxide"
import {
  balanceScope,
  bindRail,
  createBalanceStore,
  createCatchUp,
  createMilestones,
  createMoveStore,
  createWithdrawals,
  executorRoutes,
  findBlockAtTime,
  fixed,
  holdingPrices,
  memoryStore,
  moveQuotes,
  openDatabase,
  openMoves,
  queries,
  replayMoves,
  settleMoves,
  skyEscrowRoutes,
  startRuntime,
  withdrawalTracker,
  type BoundRail,
  type Database,
  type HoldingsL1,
  type MovePorts,
  type Task,
  type TrackerRails,
  type Withdrawals,
} from "@obsidion/front-core/headless"
import { L1WithdrawalFinalizationReader, registerBroadcaster } from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import { accountPaths, openAccount, type AccountEnv, type OpenedAccount } from "./account.js"
import { fileBackend } from "./fileBackend.js"
import { nodeAccount } from "./nodeAccount.js"
import type { Served } from "./served.js"

/** An L1 token's symbol and decimals. */
export interface TokenFacts {
  symbol: string
  decimals: number
}

export interface SessionParts {
  now: () => number
  pace: Pace
  db: Database
  /** The store the account's burns seed their records in. */
  withdrawals: Withdrawals
  ports: MovePorts
  /** The tasks beside the moves' own: the burn tracker, where a node mines the burns. */
  tasks: readonly Task[]
  served: Pick<Served, "main" | "holdings" | "listed">
  /** The account's key in the balance store. */
  scope: string
  /** The L1 the holdings' prices are read on. */
  l1: HoldingsL1
  token: (address: Address) => Promise<TokenFacts>
}

/** Builds the session's stores and Queries over `parts` and starts its tasks. */
export async function startSession(parts: SessionParts) {
  const { now, pace, db, withdrawals, served, scope } = parts
  const { account } = parts.ports
  const moves = createMoveStore(db)
  const balances = createBalanceStore({ db, now })
  const ports = fixed<MovePorts>("movePorts", parts.ports)

  /** Reads Main's balance and each holding's shares into the balance store. */
  const refreshBalance = async () => {
    const bridges = [served.main, ...served.holdings.holdings.map((h) => h.held)]
    const tokens = new Map(bridges.map((b) => [b.l2Token.toLowerCase(), b]))
    const at = now()
    for (const bridge of tokens.values())
      await balances.write(scope, bridge.l2Token, await account.balance(bridge), undefined, at)
  }

  const clock = { now, pace, visible: memoryStore(true).readonly }
  // The process's own age: the times the engine's log prints.
  const sinceLoad = () => performance.now()
  const milestones = createMilestones({ catchUp: createCatchUp(), sinceLoad })
  // The process is the wallet's one tab: it started no move before it began.
  const startedAt = now()
  const deps = { db, moves, withdrawals, now, activeSince: () => startedAt }
  const settle = settleMoves({ ...deps, refreshBalance, ports })
  const { task: replay } = replayMoves({ ...deps, ports, milestones, settle })
  const query = queries(clock)
  const token = query<[Address], TokenFacts>("token", { load: (address) => parts.token(address) })
  const runtime = startRuntime([...parts.tasks, settle, replay], {
    ...clock,
    db,
    milestones,
    sinceLoad,
  })
  const stop = () => {
    runtime.stop()
    milestones.stop()
  }
  let closed: Promise<void> | undefined
  // A run in flight reads the account's store and writes the database: one more pass of each
  // task, the replay first as it wakes the settle, ends them before their owners close.
  const close = () =>
    (closed ??= runtime
      .wake(replay)
      .then(() => Promise.all([...parts.tasks, settle].map((task) => runtime.wake(task))))
      .then(stop))
  try {
    await refreshBalance()
    milestones.mark("firstBalance")
    // The account takes no SIPA deposits, so none are replayed.
    milestones.mark("depositsReplayed")
    return {
      ...parts,
      moves,
      balances,
      commands: await openMoves({ ...deps, ports }).ready(),
      quote: moveQuotes(query, ports),
      price: holdingPrices(query, () => parts.l1, now),
      token: (address: Address) => token(address).read(),
      refreshBalance,
      /** One settle pass now, through the runtime. */
      settle: () => runtime.wake(settle),
      close,
    }
  } catch (error) {
    stop()
    throw error
  }
}

export type HoldingsSession = Awaited<ReturnType<typeof startSession>>

type ReaderClient = ConstructorParameters<typeof L1WithdrawalFinalizationReader>[0]

const isSky = (holding: Holding): holding is SkyEscrowHolding => holding.rail === "skyEscrow"

/** The vaults, and Sky's savings where the executor can move them. */
export const onExecutor = (holdings: readonly Holding[]): ExecutorHolding[] => [
  ...holdings.filter((h): h is ExecutorHolding => h.rail === "executor"),
  ...holdings.filter(isSky).flatMap((holding) => holding.executorView ?? []),
]

/**
 * The rails a session binds: the executor's first, so a new move uses it, then Sky's escrow rail,
 * which settles the moves made on it.
 */
export function holdingRails(
  holdings: readonly Holding[],
  listed: ReadonlySet<string>,
  routes: { executor: ReturnType<typeof executorRoutes>; sky: ReturnType<typeof skyEscrowRoutes> },
): BoundRail[] {
  return [
    bindRail({ routes: routes.executor, holdings: onExecutor(holdings), listed }),
    bindRail({ routes: routes.sky, holdings: holdings.filter(isSky), listed }),
  ]
}

/** The saved account's session on the sandbox: its file database, node account and rails. */
export async function openSession(
  env: AccountEnv,
  alias: string,
  clock: Pick<SessionParts, "now" | "pace">,
): Promise<HoldingsSession> {
  const opened = await openAccount(env, alias)
  try {
    const session = await accountSession(env, alias, clock, opened)
    return {
      ...session,
      async close() {
        await session.close()
        await opened.close()
      },
    }
  } catch (error) {
    await opened.close()
    throw error
  }
}

async function accountSession(
  { stateDir, served }: AccountEnv,
  alias: string,
  clock: Pick<SessionParts, "now" | "pace">,
  opened: OpenedAccount,
) {
  const { now } = clock
  const { wallet, account, l1 } = opened
  const { holdings } = served.holdings
  const sky = holdings.filter(isSky)
  const vaults = onExecutor(holdings)
  const { holdings: listed } = holdingCatalog(served.holdings, served.listed)
  const listedIds = new Set(listed.map((h) => h.id))
  const db = openDatabase(fileBackend(accountPaths(stateDir, alias).db))
  const withdrawals = createWithdrawals({ db, now })
  const live = memoryStore<ReadonlySet<string>>(new Set())
  const routes = skyEscrowRoutes({
    l1,
    broadcaster: (address) => registerBroadcaster(wallet, wallet.contractService, address),
  })
  const reader = (d: { portal: Hex }) =>
    new L1WithdrawalFinalizationReader(l1 as ReaderClient, { portal: d.portal })
  const deployment = { portal: served.main.portal as Hex, l2Token: served.main.l2Token }
  const rails: TrackerRails = {
    finalizationReader: reader(deployment),
    deployment,
    readerForDeployment: reader,
    l1BlockAt: async (ms) => findBlockAtTime(l1, Math.floor(ms / 1000), await l1.getBlockNumber()),
  }
  const tracker = withdrawalTracker({
    wallet: fixed("wallet", wallet),
    store: withdrawals,
    operations: { live: live.readonly },
    rails: async () => rails,
    now,
  })
  return startSession({
    ...clock,
    db,
    withdrawals,
    ports: {
      rails: memoryStore(
        holdingRails(holdings, listedIds, {
          executor: executorRoutes({ l1, eth: { chainId: BigInt(await l1.getChainId()) } }),
          sky: routes,
        }),
      ).readonly,
      account: nodeAccount({ opened, sky, vaults, withdrawals, live, now }),
    },
    tasks: [tracker],
    served,
    scope: balanceScope(wallet.networkId, account.getCompleteAddress().toString()),
    l1,
    token: routes.token,
  })
}
