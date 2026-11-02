import type {
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
  TokenService,
  WalletBalanceRead,
  WalletBalances,
} from "@obsidion/sdk"
import type { WalletSyncCoordinator } from "../core/services/transactions/WalletSyncCoordinator"
import {
  TRANSFER_SCAN_POLL_INTERVAL_MS,
  type TransferEventScanner,
  type TransferScanPass,
} from "../core/services/transactions/TransferEventScanner"
import { bestEffort, WalletError } from "./errors"
import { BOOT_WAIT_MS, type After } from "./milestones"
import type { Resource } from "./resource"
import { task, within, type Needs, type RunCtx, type Task } from "./runtime"
import type { ReadonlyStore } from "./store"

/** How long a failed Savings lookup waits before it tries again. */
export const SAVINGS_LOOKUP_RETRY_MS = 30_000

export interface BalanceReader {
  readBalanceAssumingSynced(): Promise<bigint>
}

/**
 * The transfer scan, one pass per run: every 5 s while the page is visible, paused while hidden,
 * backing off to a minute while passes fail. A wake runs a full pass.
 */
export function transferScanTask<const N extends Needs>(
  needs: N,
  pass: (opts: TransferScanPass, ctx: RunCtx<N>) => Promise<boolean>,
): Task {
  return task("transferScan", {
    needs,
    every: TRANSFER_SCAN_POLL_INTERVAL_MS,
    backoff: { baseMs: 2 * TRANSFER_SCAN_POLL_INTERVAL_MS, maxMs: 60_000 },
    async run(ctx) {
      if (!(await pass({ full: ctx.woken, signal: ctx.signal }, ctx)))
        throw new WalletError("scan.incomplete")
    },
  })
}

type SyncCoordinator = Pick<WalletSyncCoordinator, "pass" | "attach" | "readBalanceCoalesced">

type Ready = {
  wallet: ObsidionWallet
  account: ObsidionAccount
  token: TokenService
  contractService: ContractService
}

export type TransferScanDeps = { [K in keyof Ready]: Resource<Ready[K]> } & {
  /** The account's display tag; a nameless account shows its address. */
  tag(): string | undefined
  endpointScope?(): string | undefined
  /** The coordinator's refreshes run passes only while it holds. */
  visible: ReadonlyStore<boolean>
  /** The coordinator over Main's token, reading every balance through `readBalances`. */
  coordinator(ready: Ready, readBalances: () => Promise<WalletBalanceRead>): SyncCoordinator
}

export interface TransferScan {
  readonly task: Task
  /** Reads `reader` beside Main's balance at every synced anchor. */
  alsoRead(address: string, reader: BalanceReader): void
  /** The balances alone at a fresh anchor; a full pass while the coordinator is not live. */
  refreshBalance(): Promise<void>
  dispose(): void
}

/** The wallet's chain sync: a coordinator per value of Main's token. */
export function transferScan(deps: TransferScanDeps): TransferScan {
  const others = new Map<string, BalanceReader>()
  let built:
    | { token: TokenService; coordinator: SyncCoordinator; wake(): Promise<void> }
    | undefined
  let detach: (() => void) | undefined
  let disposed = false
  const live = () => !disposed && deps.visible.get()

  const build = (ready: Ready, wake: () => Promise<void>) => {
    const { account, token } = ready
    const coordinator = deps.coordinator(ready, async () => {
      const balances: WalletBalances = {}
      const readAt: Record<string, number> = {}
      // Each token is stamped when its read resolves: a Savings claim stored after it is missing.
      const stamp = (address: string, atomic: bigint) => {
        balances[address] = atomic
        readAt[address] = Date.now()
      }
      stamp(token.metadata.address, await token.readBalanceAssumingSynced(account))
      // Another token's failed read leaves Main's standing; the next pass reads it again.
      for (const [address, reader] of others) {
        const atomic = await bestEffort("balance.unread", reader.readBalanceAssumingSynced())
        if (atomic !== undefined) stamp(address, atomic)
      }
      return { balances, readAt }
    })
    detach?.()
    detach = disposed ? undefined : coordinator.attach({ wake, live })
    return (built = { token, coordinator, wake })
  }

  const { wallet, account, token, contractService } = deps
  const scan: Task = transferScanTask({ wallet, account, token, contractService }, (opts, ctx) => {
    const { coordinator } = built?.token === ctx.token ? built : build(ctx, () => ctx.wake(scan))
    const address = ctx.account.getAddress().toString()
    const context = {
      accountAddress: address,
      accountTag: deps.tag() ?? address,
      networkId: ctx.wallet.networkId,
      endpointScope: deps.endpointScope?.(),
    }
    return coordinator.pass(context, opts)
  })
  return {
    task: scan,
    alsoRead: (address, reader) => others.set(address, reader),
    async refreshBalance() {
      if (!built) return
      if (!live()) return built.wake()
      await built.coordinator.readBalanceCoalesced().catch(built.wake)
    },
    dispose() {
      disposed = true
      detach?.()
    },
  }
}

type SavingsToken = { tokenService: BalanceReader & { tokenAddress: { toString(): string } } }

/** Savings' token, looked up after the first balance; from then on its shares are read beside Main's. */
export function savingsLookup<W, A>(deps: {
  wallet: Resource<W>
  account: Resource<A>
  lookup(wallet: W, account: A): Promise<SavingsToken | undefined>
  scan: Pick<TransferScan, "alsoRead" | "refreshBalance">
}): Task {
  return task("savingsLookup", {
    needs: { wallet: deps.wallet, account: deps.account },
    after: { firstBalance: BOOT_WAIT_MS },
    every: "once",
    backoff: { baseMs: SAVINGS_LOOKUP_RETRY_MS, maxMs: SAVINGS_LOOKUP_RETRY_MS },
    async run({ wallet, account, signal }) {
      const found = await within(deps.lookup(wallet, account), "savingsLookup", { signal })
      if (!found) return
      deps.scan.alsoRead(found.tokenService.tokenAddress.toString(), found.tokenService)
      await within(deps.scan.refreshBalance(), "refreshBalance", { signal })
    },
  })
}

/**
 * How often a rotated wallet's previous account is scanned. Transfers to it are rare, and each scan
 * syncs the PXE, which queues the user's own reads behind it.
 */
export const PREVIOUS_ACCOUNT_SCAN_MS = 5 * 60_000

/** As every history reader: its PXE syncs wait for the balance, the replays and the history. */
const PREVIOUS_ACCOUNT_AFTER: After = {
  firstBalance: true,
  depositsReplayed: true,
  movesReplayed: true,
  historyAtHead: true,
}

type Scanner = Pick<TransferEventScanner, "pass">

export type PreviousAccountScanDeps = { [K in keyof Ready]: Resource<Ready[K]> } & {
  /** The previous account once the PXE can read its events; undefined while there is none. */
  previousAccount(): Promise<string | undefined>
  /** The account's display tag; a nameless account shows its address. */
  tag(): string | undefined
  endpointScope?(): string | undefined
  scanner(ready: Ready, previousAccount: string): Scanner
}

/**
 * A rotated wallet's previous account's transfers, filed into the account's history like its own:
 * a transfer sent there after the rotation keeps its sender, and a device signed in later gets the
 * history from before it. The moves between the two accounts stay out. Showing the page wakes every
 * task, so a show sooner than the cadence after the last pass skips it.
 */
export function previousAccountScan(deps: PreviousAccountScanDeps): Task {
  let built: { previous: string; token: TokenService; scanner: Scanner } | undefined
  let passedAt: number | undefined
  const { wallet, account, token, contractService } = deps
  return task("previousAccountScan", {
    needs: { wallet, account, token, contractService },
    after: PREVIOUS_ACCOUNT_AFTER,
    every: PREVIOUS_ACCOUNT_SCAN_MS,
    backoff: { baseMs: 60_000, maxMs: PREVIOUS_ACCOUNT_SCAN_MS },
    async run(ctx) {
      const { signal, woken } = ctx
      const fresh = passedAt !== undefined && Date.now() - passedAt < PREVIOUS_ACCOUNT_SCAN_MS
      if (woken && fresh && built?.token === ctx.token) return
      passedAt = undefined
      const previous = await within(deps.previousAccount(), "previousAccount", { signal })
      if (!previous) return
      const key = previous.toLowerCase()
      if (built?.previous !== key || built.token !== ctx.token)
        built = { previous: key, token: ctx.token, scanner: deps.scanner(ctx, previous) }
      const address = ctx.account.getAddress().toString()
      const context = {
        accountAddress: previous,
        accountTag: deps.tag() ?? address,
        networkId: ctx.wallet.networkId,
        endpointScope: deps.endpointScope?.(),
        ownAccount: address,
      }
      if (!(await built.scanner.pass(context, { full: woken, signal })))
        throw new WalletError("scan.incomplete")
      passedAt = Date.now()
    },
  })
}

/**
 * How often a rotated wallet's previous account is checked. Only payments from outside the app
 * still reach it: an old deposit address someone saved, or its raw address.
 */
export const PREVIOUS_ACCOUNT_CHECK_MS = 24 * 60 * 60_000

export interface PreviousAccountCheckDeps {
  wallet: Resource<ObsidionWallet>
  account: Resource<ObsidionAccount>
  /** The claims pass for its deposit addresses, then its balance; answers whether both read all. */
  check(wallet: ObsidionWallet, signal: AbortSignal): Promise<boolean>
}

export interface PreviousAccountCheck {
  readonly task: Task
  /** The next run checks whenever the last one did; a wake runs it. */
  due(): void
}

/**
 * A rotated wallet's previous account, checked once a day for funds Home offers to move. Showing
 * the page wakes every task, so a show within a day of the account's last complete check skips it.
 */
export function previousAccountCheck(deps: PreviousAccountCheckDeps): PreviousAccountCheck {
  let checked: { at: number; account: ObsidionAccount } | undefined
  const { wallet, account } = deps
  return {
    task: task("previousAccountCheck", {
      needs: { wallet, account },
      after: PREVIOUS_ACCOUNT_AFTER,
      every: PREVIOUS_ACCOUNT_CHECK_MS,
      backoff: { baseMs: 60_000, maxMs: 60 * 60_000 },
      async run(ctx) {
        const fresh =
          checked?.account === ctx.account && Date.now() - checked.at < PREVIOUS_ACCOUNT_CHECK_MS
        if (ctx.woken && fresh) return
        checked = undefined
        if (!(await deps.check(ctx.wallet, ctx.signal))) throw new WalletError("scan.incomplete")
        checked = { at: Date.now(), account: ctx.account }
      },
    }),
    due: () => {
      checked = undefined
    },
  }
}
