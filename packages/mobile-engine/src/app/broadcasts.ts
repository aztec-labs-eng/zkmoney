// The account's deposit-address broadcasts: front-core's broadcasts Task over the account's records,
// proven one at a time behind the page's prover.
import { WalletError } from "@obsidion/core/errors"
import {
  broadcastGate,
  createRegistrationBroadcaster,
  registrationBroadcastExecutor,
  registrationBroadcastSeen,
  sipaBroadcasts,
  type BroadcastExecutor,
  type BroadcastJob,
  type BroadcastJobOf,
  type BroadcastTxState,
  type Database,
  type Operations,
  type Prover,
  type RegistrationBroadcasterDeps,
  type RegistrationExecutorDeps,
  type Service,
  type SipaDeposits,
  type Task,
} from "@obsidion/front-core"
import type {
  ClaimSponsorContext,
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
} from "@obsidion/sdk"

/**
 * What only the app's sign-up holds, for a registration's broadcast. Without it the page publishes
 * no registration's address: the sign-up fills it once the app registers names.
 */
export interface RegistrationPorts
  extends Omit<RegistrationExecutorDeps, "now" | "broadcaster" | "broadcastSeen"> {
  /** The NameClaims the sign-up's claim writes: a broadcast caches its fresh claim there. */
  nameClaims: RegistrationBroadcasterDeps["nameClaims"]
  /** `railName`'s sponsor for `account`, with the subscribe leg its NameClaim gate takes. */
  sponsor(account: ObsidionAccount, railName: string): Promise<ClaimSponsorContext>
}

/** What a registration's broadcast reads on the page. */
export interface RegistrationChain {
  store: Pick<SipaDeposits, "get">
  page: RegistrationBroadcasterDeps["page"]
  contracts: Service<ContractService>
}

/** The sign-up's ports, with front-core's broadcaster and its seen check over the page's chain. */
export function registrationDeps(ports: RegistrationPorts, chain: RegistrationChain) {
  const { nameClaims, sponsor, ...rest } = ports
  return (wallet: ObsidionWallet): Omit<RegistrationExecutorDeps, "now"> => ({
    ...rest,
    broadcastSeen: (record, sinceBlock) =>
      registrationBroadcastSeen(chain.store, record, chain.page, wallet, sinceBlock),
    broadcaster: async (account, handle) =>
      createRegistrationBroadcaster({
        wallet,
        account,
        contractService: await chain.contracts.ready(),
        handle,
        page: chain.page,
        nameClaims,
        sponsor: (railName) => sponsor(account, railName),
      }),
  })
}

export interface AccountBroadcastsDeps {
  wallet: Service<ObsidionWallet>
  db: Pick<Database, "write">
  store: SipaDeposits
  operations: Operations
  prover: Prover
  /** What publishes the account's own deposit addresses. */
  slot(wallet: ObsidionWallet): BroadcastExecutor<BroadcastJobOf<"slot">>
  /** What sends and checks a registration's broadcast, once the sign-up passes its ports. */
  registration?(wallet: ObsidionWallet): Omit<RegistrationExecutorDeps, "now">
  /** Where a sent broadcast stands. An unreachable node reads as `pending`. */
  txState(wallet: ObsidionWallet, txHash: string): Promise<BroadcastTxState>
  /** Runs a Task of the page's now. */
  wake(task: Task): Promise<void>
  now(): number
}

export interface AccountBroadcasts {
  task: Task
  /** Runs the Task now, for a record that just came to owe a broadcast. */
  wake(): void
  /** The page sends the address's broadcast itself: the Task leaves it until the release. */
  hold(address: string): () => void
  stop(): void
}

/** An executor for broadcasts the page never owes: none of its records names the source. */
const unowed = <J extends BroadcastJob>(why: string): BroadcastExecutor<J> => ({
  landed: () => Promise.resolve(false),
  send: () => Promise.reject(new WalletError("invariant", why)),
})

/** The web wallet's broadcasts Task over the account, without its backup rotations. */
export function openAccountBroadcasts(deps: AccountBroadcastsDeps): AccountBroadcasts {
  const gate = broadcastGate(deps.prover, deps.now)
  const { registration } = deps
  const broadcasts = sipaBroadcasts<ObsidionWallet>({
    ...gate,
    executors: (wallet) => ({
      slot: deps.slot(wallet),
      registration: registration
        ? registrationBroadcastExecutor({ ...registration(wallet), now: deps.now })
        : unowed("the page's sign-up publishes no registration yet"),
      rotation: unowed("the app rotates no backup passkey"),
    }),
    wallet: deps.wallet,
    db: deps.db,
    store: deps.store,
    operations: deps.operations,
    txState: deps.txState,
    now: deps.now,
  })
  const wake = () => void deps.wake(broadcasts.task)
  // A broadcast deferred for the user's own proof runs once the prover is free.
  const stop = deps.prover.state.subscribe(() => gate.busy() || wake())
  return { task: broadcasts.task, wake, hold: broadcasts.hold, stop }
}
