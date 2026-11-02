import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  PaylinkClaimReconciler,
  bestEffort,
  checkSpentViaPaylinkService,
  createTransferEventSource,
  memoryStore,
  rebuildPaylinks,
  task,
  type Activity,
  type After,
  type Database,
  type ReadonlyStore,
  type Resource,
  type Task,
} from "@obsidion/front-core"
import {
  PaylinkService,
  encodePaylinkInline,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"

const SWEEP_MS = 60_000
const RESCAN_AFTER: After = { firstBalance: true, depositsReplayed: true, movesReplayed: true }

export interface PaylinkSweep {
  task: Task
  /** Undefined before a pass ends; false while the latest pass failed or deferred a link. */
  rescanned: ReadonlyStore<boolean | undefined>
  /** A woken pass is in flight: an open link's recovery waits for its answer. */
  checking: ReadonlyStore<boolean>
}

/** One pass over the sent links: the rebuild from chain, then the claim sweep. */
export interface SweepPass {
  /** Whether the rebuild read every link the account made. */
  rescan(signal: AbortSignal): Promise<boolean>
  reconcile(): Promise<void>
}

export type SweepNeeds = {
  wallet: Resource<ObsidionWallet>
  account: Resource<ObsidionAccount>
  token: Resource<TokenService>
  contractService: Resource<ContractService>
}
type NeedValues = { [K in keyof SweepNeeds]: SweepNeeds[K] extends Resource<infer V> ? V : never }

/**
 * Creator-side link upkeep: rebuilds the sent links this browser never had, then sweeps them
 * against the chain's nullifiers, flipping a claimed one. A failed rebuild still sweeps.
 */
export function paylinkSweep(
  needs: SweepNeeds,
  open: (values: NeedValues) => SweepPass,
): PaylinkSweep {
  const rescanned = memoryStore<boolean | undefined>(undefined)
  const checking = memoryStore(false)
  const sweep = task("paylinkSweep", {
    needs,
    after: RESCAN_AFTER,
    every: SWEEP_MS,
    async run({ signal, woken, wallet, account, token, contractService }) {
      checking.set(woken)
      try {
        const pass = open({ wallet, account, token, contractService })
        const complete = (await bestEffort("unknown", pass.rescan(signal))) ?? false
        if (signal.aborted) return
        rescanned.set(complete)
        await pass.reconcile()
      } finally {
        checking.set(false)
      }
    },
  })
  return { task: sweep, rescanned: rescanned.readonly, checking: checking.readonly }
}

export interface ChainPassDeps {
  activity: Activity
  db: Database
  /** The cached master secret; undefined while the account is locked, which skips the rebuild. */
  secretKey(): Promise<Fr | undefined>
  /** The custom node endpoint the rebuilt rows are scoped to, if any. */
  endpointScope(): string | undefined
}

/** The pass over the account's own funding transfers and the paylink contracts. */
export const chainPass =
  (deps: ChainPassDeps) =>
  ({ wallet, account, token, contractService }: NeedValues): SweepPass => {
    const accountAddress = account.getAddress().toString()
    const paylinkService = new PaylinkService(wallet, account, token, contractService)
    return {
      async rescan(signal) {
        const masterSecret = await deps.secretKey()
        if (!masterSecret) return false
        const info = await token.fetchTokenInformation()
        const { complete } = await rebuildPaylinks({
          source: createTransferEventSource({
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
          linkFor: (params) => `${location.origin}/link#${encodePaylinkInline(params)}`,
          store: deps.activity,
          db: deps.db,
          token: { address: info.address, symbol: info.symbol, decimals: info.decimals },
        })
        return complete
      },
      reconcile: () =>
        new PaylinkClaimReconciler({
          checkSpent: checkSpentViaPaylinkService(paylinkService),
          storage: deps.activity,
        }).reconcile(wallet.networkId),
    }
  }
