import type {
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
  TokenService,
  WalletBalanceRead,
  WalletBalances,
} from "@obsidion/sdk"
import {
  TRANSFER_SCAN_POLL_INTERVAL_MS,
  TRANSFER_SCAN_SOURCE_TIMEOUT_MS,
  type AccountScanner,
  type TransferEvents,
  type TransferScanPass,
  type TransferScanResult,
} from "./transferEvents"
import { bestEffort, WalletError } from "../errors"
import { BOOT_WAIT_MS, type After } from "../runtime/milestones"
import type { Service } from "../runtime/service"
import { task, within, type Needs, type RunCtx, type Task } from "../runtime/runtime"
import type { ReadonlyStore } from "../store/store"

/** How long a failed Savings lookup waits before it tries again. */
export const SAVINGS_LOOKUP_RETRY_MS = 30_000

/**
 * Longest a static head goes without a full pass, so a reorg that rebuilt at the same height
 * lands.
 */
export const TRANSFER_SCAN_FULL_PASS_MS = 60_000

/** Longest a `refresh()` issued while no pass can run waits for one. */
const REFRESH_WAIT_MS = 60_000

export interface BalanceReader {
  /** The balance at the PXE's current anchor. The scan reads it inside its own lease. */
  getBalance(): Promise<bigint>
}

/**
 * The transfer scan, one pass per run: every 5 s while the page is visible, paused while hidden,
 * backing off to a minute while passes fail. A pass held only by events it cannot read yet keeps
 * the 5 s cadence. A pass reads no events while head stands where the last full pass left it, until
 * that pass is a minute old. A wake runs a full pass. Until `settled` a pass reads at the boot's
 * anchor: a payment that lands meanwhile shows on the first pass after it. After a pass the anchor
 * step held back, `dueMs` names when its read falls due, and the next run comes then at the latest,
 * though no wake does.
 */
export function transferScanTask<const N extends Needs>(
  needs: N,
  now: () => number,
  pass: (opts: TransferScanPass, ctx: RunCtx<N>) => Promise<TransferScanResult>,
  dueMs?: () => number | undefined,
): Task {
  let last: { head: number; at: number } | undefined
  return task("transferScan", {
    needs,
    every: TRANSFER_SCAN_POLL_INTERVAL_MS,
    backoff: { baseMs: 2 * TRANSFER_SCAN_POLL_INTERVAL_MS, maxMs: 60_000 },
    async run(ctx) {
      const at = now()
      const held = last
      const fresh = !ctx.woken && held !== undefined && at - held.at < TRANSFER_SCAN_FULL_PASS_MS
      // A pass that throws or reads short leaves no full pass behind: the next one reads again.
      last = undefined
      const result = await pass(
        {
          signal: ctx.signal,
          idleAt: fresh ? held.head : undefined,
          full: ctx.woken,
          holdAnchor: !ctx.reached("settled"),
        },
        ctx,
      )
      if (result.error !== undefined) throw result.error
      const due = dueMs?.()
      const next = due === undefined ? undefined : { dueMs: due }
      // A new sender's tag in a registry outage holds its row, not the balance: no backoff.
      if (result.deferred) return next
      if (!result.complete) throw new WalletError("scan.incomplete")
      last = result.atHead === undefined ? held : { head: result.atHead, at }
      return next
    },
  })
}

type Ready = {
  wallet: ObsidionWallet
  account: ObsidionAccount
  token: TokenService
  contractService: ContractService
}

export type TransferScanDeps = { [K in keyof Ready]: Service<Ready[K]> } & {
  now: () => number
  /** The account's display tag; a nameless account shows its address. */
  tag(): string | undefined
  endpointScope?(): string | undefined
  /** Refreshes run passes only while it holds. */
  visible: ReadonlyStore<boolean>
  /** The scanner over Main's token, reading every balance through `readBalances`. */
  scanner(ready: Ready, readBalances: () => Promise<WalletBalanceRead>): AccountScanner
}

export interface TransferScan {
  readonly task: Task
  /** Reads `reader` beside Main's balance at every synced anchor. */
  alsoRead(address: string, reader: BalanceReader): void
  /**
   * A full pass now. While none can run (the scan still building, the page hidden) it settles after
   * the next pass, or after `REFRESH_WAIT_MS`, so a caller's spinner never hangs on a pass that
   * never comes.
   */
  refresh(): Promise<void>
  /**
   * The balances alone at a fresh anchor; a full pass while the scan is not live. A failed read
   * wakes a full pass and returns without waiting for it.
   */
  refreshBalance(): Promise<void>
  dispose(): void
}

/**
 * One read in flight plus one trailing, so a burst of claims costs at most two reads. A caller
 * joins only a read that has not started, so its read always begins after the call.
 */
function coalesced(read: () => Promise<boolean>): () => Promise<boolean> {
  let running: Promise<boolean> | null = null
  let queued: Promise<boolean> | null = null
  const run = () =>
    (running = read().finally(() => {
      running = null
    }))
  return () => {
    if (queued) return queued
    if (!running) return run()
    return (queued = running.then(noop, noop).then(() => {
      queued = null
      return run()
    }))
  }
}

const noop = () => {}

/** The wallet's chain sync: a scanner per value of Main's token. */
export function transferScan(deps: TransferScanDeps): TransferScan {
  const others = new Map<string, BalanceReader>()
  let built:
    | {
        token: TokenService
        scanner: AccountScanner
        readBalance(): Promise<boolean>
        wake(): Promise<void>
      }
    | undefined
  let disposed = false
  /**
   * A `refresh()` no pass could take yet: the next pass settles it once it ends or aborts, and so
   * does its cap.
   */
  let waiting: { promise: Promise<void>; settle: () => void } | null = null
  const live = () => !disposed && deps.visible.get()

  const waitForPass = () => {
    let settle!: () => void
    const passed = new Promise<void>((resolve) => (settle = resolve))
    const capped = within(passed, "transfer refresh", { ms: REFRESH_WAIT_MS })
    const request = {
      settle,
      promise: bestEffort("timeout", capped).then(() => {
        if (waiting === request) waiting = null
      }),
    }
    return request
  }

  const build = (ready: Ready, wake: () => Promise<void>) => {
    const { account, token } = ready
    const scanner = deps.scanner(ready, async () => {
      const balances: WalletBalances = {}
      const readAt: Record<string, number> = {}
      // Each token is stamped when its read resolves: a Savings claim stored after it is missing.
      const stamp = (address: string, atomic: bigint) => {
        balances[address] = atomic
        readAt[address] = deps.now()
      }
      stamp(token.metadata.address, await token.getBalance(account))
      // Another token's failed read leaves Main's standing; the next pass reads it again.
      for (const [address, reader] of others) {
        const atomic = await bestEffort("balance.unread", reader.getBalance())
        if (atomic !== undefined) stamp(address, atomic)
      }
      return { balances, readAt }
    })
    const readBalance = coalesced(() =>
      within(scanner.readBalance(), "readBalance", { ms: TRANSFER_SCAN_SOURCE_TIMEOUT_MS }),
    )
    return (built = { token, scanner, readBalance, wake })
  }

  const { wallet, account, token, contractService } = deps
  const scan: Task = transferScanTask(
    { wallet, account, token, contractService },
    deps.now,
    async (opts, ctx) => {
      const { scanner } = built?.token === ctx.token ? built : build(ctx, () => ctx.wake(scan))
      const address = ctx.account.getAddress().toString()
      const context = {
        accountAddress: address,
        accountTag: deps.tag() ?? address,
        networkId: ctx.wallet.networkId,
        endpointScope: deps.endpointScope?.(),
      }
      const taken = waiting
      waiting = null
      const release = () => taken?.settle()
      opts.signal?.addEventListener("abort", release)
      try {
        return await scanner.pass(context, opts)
      } finally {
        opts.signal?.removeEventListener("abort", release)
        release()
      }
    },
    () => {
      const at = built?.scanner.readDueAt()
      return at === undefined ? undefined : at - deps.now()
    },
  )
  return {
    task: scan,
    alsoRead: (address, reader) => others.set(address, reader),
    refresh() {
      if (built && live()) return built.wake()
      waiting ??= waitForPass()
      return waiting.promise
    },
    async refreshBalance() {
      if (!built) return
      if (!live()) return built.wake()
      const read = await bestEffort("balance.unread", built.readBalance())
      // The full pass may queue behind the same hung read: its caller goes on without it.
      if (read === undefined) void built.wake()
    },
    dispose() {
      disposed = true
    },
  }
}

type SavingsToken = { tokenService: BalanceReader & { tokenAddress: { toString(): string } } }

/**
 * The holdings' share tokens, looked up after the first balance; from then on their shares are read
 * beside Main's. Each is read as soon as it opens, so one that is slow or cannot open never holds
 * back the others; a failed one is retried.
 */
export function savingsLookup<W, A>(deps: {
  wallet: Service<W>
  account: Service<A>
  lookup(wallet: W, account: A): Promise<readonly (() => Promise<SavingsToken>)[]>
  scan: Pick<TransferScan, "alsoRead" | "refreshBalance">
}): Task {
  return task("savingsLookup", {
    needs: { wallet: deps.wallet, account: deps.account },
    after: { firstBalance: BOOT_WAIT_MS },
    every: "once",
    backoff: { baseMs: SAVINGS_LOOKUP_RETRY_MS, maxMs: SAVINGS_LOOKUP_RETRY_MS },
    async run({ wallet, account, signal }) {
      const found = await within(deps.lookup(wallet, account), "savingsLookup", { signal })
      const opened = await within(
        Promise.allSettled(
          found.map(async (open) => {
            const { tokenService } = await open()
            signal.throwIfAborted()
            deps.scan.alsoRead(tokenService.tokenAddress.toString(), tokenService)
            await deps.scan.refreshBalance()
          }),
        ),
        "savingsLookup",
        { signal },
      )
      const failed = opened.find((r): r is PromiseRejectedResult => r.status === "rejected")
      if (failed) throw failed.reason
    },
  })
}

/**
 * How often a rotated wallet's previous account is scanned. Transfers to it are rare, and each scan
 * syncs the PXE, which queues the user's own reads behind it.
 */
export const PREVIOUS_ACCOUNT_SCAN_MS = 5 * 60_000

/** As every history reader: its PXE syncs wait for the balance, the replays and the history. */
const PREVIOUS_ACCOUNT_SCAN_AFTER: After = {
  firstBalance: true,
  depositsReplayed: true,
  movesReplayed: true,
  historyAtHead: true,
}

type Scanner = Pick<TransferEvents, "pass">

export type PreviousAccountScanDeps = { [K in keyof Ready]: Service<Ready[K]> } & {
  now: () => number
  /** The previous account once the PXE can read its events; undefined while there is none. */
  previousAccount(wallet: ObsidionWallet): Promise<string | undefined>
  /** The account's display tag; a nameless account shows its address. */
  tag(): string | undefined
  endpointScope?(): string | undefined
  scanner(ready: Ready, previousAccount: string): Scanner
  /**
   * Rebuilds the paylinks the account made, from its cursor on: a device signed in later lacks
   * them, and a refund's payout lands there. Answers whether it read every link.
   */
  links(ready: Ready, previousAccount: string, signal: AbortSignal): Promise<boolean>
  /**
   * Rebuilds the burns the account made, once a session: a device signed in later lacks them, and
   * a backup passkey's funding is one, which the add's row is priced from. Rejects when it could
   * not read them all.
   */
  burns(ready: Ready, previousAccount: string): Promise<unknown>
}

/**
 * A rotated wallet's previous account's burns, transfers and paylinks, filed into the account's
 * history like its own: a transfer sent there after the rotation keeps its sender, and a device
 * signed in later gets the history from before it. The moves between the two accounts stay out.
 * Links are rebuilt before the transfers are filed, so a link's funding and refund never show as
 * plain transfers first. A step that fails or reads short ends the pass. Showing the page wakes
 * every task, so a show sooner than the cadence after the last pass skips it.
 */
export function previousAccountScan(deps: PreviousAccountScanDeps): Task {
  let built: { previous: string; token: TokenService; scanner: Scanner } | undefined
  let passedAt: number | undefined
  const { wallet, account, token, contractService } = deps
  return task("previousAccountScan", {
    needs: { wallet, account, token, contractService },
    after: PREVIOUS_ACCOUNT_SCAN_AFTER,
    every: PREVIOUS_ACCOUNT_SCAN_MS,
    backoff: { baseMs: 60_000, maxMs: PREVIOUS_ACCOUNT_SCAN_MS },
    async run(ctx) {
      const { signal, woken } = ctx
      const fresh = passedAt !== undefined && deps.now() - passedAt < PREVIOUS_ACCOUNT_SCAN_MS
      if (woken && fresh && built?.token === ctx.token) return
      passedAt = undefined
      const previous = await within(deps.previousAccount(ctx.wallet), "previousAccount", {
        signal,
      })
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
      await within(deps.burns(ctx, previous), "previousAccountBurns", { signal })
      if (!(await within(deps.links(ctx, previous, signal), "previousAccountLinks", { signal })))
        throw new WalletError("scan.incomplete")
      const result = await built.scanner.pass(context, { signal })
      if (result.error !== undefined) throw result.error
      if (!result.complete) throw new WalletError("scan.incomplete")
      passedAt = deps.now()
    },
  })
}

export interface PreviousAccountHistoryDeps {
  wallet: Service<ObsidionWallet>
  account: Service<ObsidionAccount>
  /** One scan of the account's deposit addresses, with no claim; answers whether it read all. */
  read(wallet: ObsidionWallet): Promise<boolean>
}

/**
 * A rotated wallet's previous account's deposits, found once a session so a device signed in after
 * the rotation lists the history from before it. Funds still waiting there are left to the
 * Passkeys panel's check.
 */
export function previousAccountHistory(deps: PreviousAccountHistoryDeps): Task {
  const { wallet, account } = deps
  return task("previousAccountHistory", {
    needs: { wallet, account },
    after: PREVIOUS_ACCOUNT_SCAN_AFTER,
    every: "once",
    backoff: { baseMs: 60_000, maxMs: 60 * 60_000 },
    async run({ wallet }) {
      if (!(await deps.read(wallet))) throw new WalletError("scan.incomplete")
    },
  })
}

export interface PreviousAccountFindDeps {
  wallet: Service<ObsidionWallet>
  account: Service<ObsidionAccount>
  /** Finds the account from the session's keys and record, and saves it for the feed and bell. */
  find(wallet: ObsidionWallet): Promise<unknown>
}

/**
 * A rotated wallet's previous account, found once a session as it opens: the feed and the bell hide
 * the moves from it, which the account's own scan may file first. A local lookup, it waits on no
 * milestone.
 */
export function previousAccountFind(deps: PreviousAccountFindDeps): Task {
  const { wallet, account } = deps
  return task("previousAccountFind", {
    needs: { wallet, account },
    every: "once",
    backoff: { baseMs: 10_000, maxMs: 5 * 60_000 },
    async run({ wallet }) {
      await deps.find(wallet)
    },
  })
}
