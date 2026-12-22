import { bestEffort } from "@obsidion/core/errors"
import {
  checkSpentViaPaylinkService,
  createTransferEventSource,
  memoryStore,
  rebuildPaylinks,
  sweepLinks,
  task,
  within,
  type After,
  type Database,
  type Operations,
  type PaylinkRescanDeps,
  type Paylinks,
  type ReadonlyStore,
  type Service,
  type Task,
  type TransferScanDeps,
  type Transfers,
} from "@obsidion/front-core/headless"
import { PaylinkService } from "@obsidion/sdk"

const SWEEP_MS = 60_000
const RESCAN_AFTER: After = { firstBalance: true, depositsReplayed: true, movesReplayed: true }

export type SweepNeeds = Pick<TransferScanDeps, "wallet" | "account" | "token" | "contractService">
type NeedValues = {
  [K in keyof SweepNeeds]: SweepNeeds[K] extends Service<infer V> ? V : never
}

export interface PaylinkSweep {
  task: Task
  rescanned: ReadonlyStore<boolean | undefined>
  checking: ReadonlyStore<boolean>
  recheck(): void
}

export const noSweep = (): Omit<PaylinkSweep, "task"> => ({
  rescanned: memoryStore<boolean | undefined>(undefined).readonly,
  checking: memoryStore(false).readonly,
  recheck() {},
})

export interface SweepPass {
  rescan(signal: AbortSignal): Promise<boolean>
  reconcile(signal: AbortSignal): Promise<void>
}

export function paylinkSweep(
  needs: SweepNeeds,
  open: (values: NeedValues) => SweepPass,
  wake: (task: Task) => Promise<void>,
): PaylinkSweep {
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
  secretKey(): Promise<PaylinkRescanDeps["masterSecret"] | undefined>
  endpointScope(): string | undefined
  linkFor: PaylinkRescanDeps["linkFor"]
  now: () => number
}

export const chainPass =
  (deps: ChainPassDeps) =>
  (values: NeedValues): SweepPass => {
    const { wallet, account, token, contractService } = values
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
          linkFor: deps.linkFor,
          store: deps.transfers,
          links: deps.paylinks,
          db: deps.db,
          now: deps.now,
          token: { address: info.address, symbol: info.symbol, decimals: info.decimals },
        })
        return complete
      },
      reconcile: (signal) =>
        sweepLinks(
          {
            checkSpent: checkSpentViaPaylinkService(paylinkService),
            links: deps.paylinks,
            operations: deps.operations,
            transfers: deps.transfers,
            now: deps.now,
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
