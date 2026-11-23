import { bestEffort } from "@obsidion/core/errors"
import type {
  After,
  Database,
  Operations,
  PaylinkRescanDeps,
  Paylinks,
  ReadonlyStore,
  Service,
  Task,
  TransferScanDeps,
  Transfers,
  checkSpentViaPaylinkService,
  createTransferEventSource,
  memoryStore,
  rebuildPaylinks,
  sweepLinks,
  task,
  within,
} from "@obsidion/front-core/headless"

const SWEEP_MS = 60_000
const RESCAN_AFTER: After = { firstBalance: true, depositsReplayed: true, movesReplayed: true }

export type SweepNeeds = Pick<TransferScanDeps, "wallet" | "account" | "token" | "contractService">
type NeedValues = {
  [K in keyof SweepNeeds]: SweepNeeds[K] extends Service<infer V> ? V : never
}

/**
 * What the sweep runs of front-core and the SDK. Each front passes its own, so this file loads
 * neither: Hermes cannot load them.
 */
export interface PaylinkEngine {
  memoryStore: typeof memoryStore
  task: typeof task
  within: typeof within
  rebuildPaylinks: typeof rebuildPaylinks
  sweepLinks: typeof sweepLinks
  checkSpentViaPaylinkService: typeof checkSpentViaPaylinkService
  createTransferEventSource: typeof createTransferEventSource
  /** The SDK's `PaylinkService` over the account's services. */
  paylinkService(
    values: NeedValues,
  ): PaylinkRescanDeps["paylinkService"] & Parameters<typeof checkSpentViaPaylinkService>[0]
}

export interface PaylinkSweep {
  task: Task
  /** Undefined before a pass ends; false while the latest pass failed or deferred a link. */
  rescanned: ReadonlyStore<boolean | undefined>
  /** A recheck asked for is in flight: an open link's recovery waits for its answer. */
  checking: ReadonlyStore<boolean>
  /** Runs a pass now, as when a sent link's detail opens; `checking` until it ends. */
  recheck(): void
}

/** A visitor's: it made no links, so nothing is rescanned or checked. */
export const noSweep = (
  engine: Pick<PaylinkEngine, "memoryStore">,
): Omit<PaylinkSweep, "task"> => ({
  rescanned: engine.memoryStore<boolean | undefined>(undefined).readonly,
  checking: engine.memoryStore(false).readonly,
  recheck() {},
})

/** One pass over the sent links: the rebuild from chain, then the claim sweep. */
export interface SweepPass {
  /** Whether the rebuild read every link the account made. */
  rescan(signal: AbortSignal): Promise<boolean>
  /** Writes nothing once `signal` aborts. */
  reconcile(signal: AbortSignal): Promise<void>
}

/**
 * Creator-side link upkeep: rebuilds the sent links this browser never had, then sweeps them
 * against the chain's nullifiers, flipping a claimed one. A failed rebuild still sweeps.
 */
export function paylinkSweep(
  engine: Pick<PaylinkEngine, "memoryStore" | "task" | "within">,
  needs: SweepNeeds,
  open: (values: NeedValues) => SweepPass,
  wake: (task: Task) => Promise<void>,
): PaylinkSweep {
  const { memoryStore, task, within } = engine
  const rescanned = memoryStore<boolean | undefined>(undefined)
  const checking = memoryStore(false)
  const sweep = task("paylinkSweep", {
    needs,
    after: RESCAN_AFTER,
    every: SWEEP_MS,
    async run({ signal, wallet, account, token, contractService }) {
      const pass = open({ wallet, account, token, contractService })
      const rescan = within(pass.rescan(signal), "paylink rescan", { signal })
      const complete = (await bestEffort("unknown", rescan)) ?? false
      if (signal.aborted) return
      rescanned.set(complete)
      await within(pass.reconcile(signal), "paylink sweep", { signal })
    },
  })
  let asked = 0
  return {
    task: sweep,
    rescanned: rescanned.readonly,
    checking: checking.readonly,
    recheck() {
      const mine = ++asked
      checking.set(true)
      void wake(sweep).finally(() => mine === asked && checking.set(false))
    },
  }
}

export interface ChainPassDeps {
  transfers: Transfers
  paylinks: Paylinks
  operations: Pick<Operations, "view">
  db: Database
  /** The cached master secret; undefined while the account is locked, which skips the rebuild. */
  secretKey(): Promise<PaylinkRescanDeps["masterSecret"] | undefined>
  /** The custom node endpoint the rebuilt rows are scoped to, if any. */
  endpointScope(): string | undefined
  /** A rebuilt link's URL: each front serves links from its own origin. */
  linkFor: PaylinkRescanDeps["linkFor"]
}

/** The pass over the account's own funding transfers and the paylink contracts. */
export const chainPass =
  (engine: PaylinkEngine, deps: ChainPassDeps) =>
  (values: NeedValues): SweepPass => {
    const { wallet, account, token, contractService } = values
    const accountAddress = account.getAddress().toString()
    const paylinkService = engine.paylinkService(values)
    return {
      async rescan(signal) {
        const masterSecret = await deps.secretKey()
        if (!masterSecret) return false
        const info = await token.fetchTokenInformation()
        const { complete } = await engine.rebuildPaylinks({
          source: engine.createTransferEventSource({
            wallet,
            tokenAddress: info.address,
            accountAddress,
            contractService,
          }),
          accountAddress,
          masterSecret,
          networkId: wallet.networkId,
          endpointScope: deps.endpointScope(),
          signal,
          paylinkService,
          linkFor: deps.linkFor,
          store: deps.transfers,
          links: deps.paylinks,
          db: deps.db,
          token: { address: info.address, symbol: info.symbol, decimals: info.decimals },
        })
        return complete
      },
      reconcile: (signal) =>
        engine.sweepLinks(
          {
            checkSpent: engine.checkSpentViaPaylinkService(paylinkService),
            links: deps.paylinks,
            operations: deps.operations,
            transfers: deps.transfers,
          },
          wallet.networkId,
          signal,
        ),
    }
  }

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    paylinkSweep: Omit<PaylinkSweep, "task">
  }
}
