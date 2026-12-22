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

export const SAVINGS_LOOKUP_RETRY_MS = 30_000

export const TRANSFER_SCAN_FULL_PASS_MS = 60_000

const REFRESH_WAIT_MS = 60_000

export interface BalanceReader {
  getBalance(): Promise<bigint>
}

export function transferScanTask<const N extends Needs>(
  needs: N,
  now: () => number,
  pass: (opts: TransferScanPass, ctx: RunCtx<N>) => Promise<TransferScanResult>,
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
      last = undefined
      const result = await pass(
        {
          signal: ctx.signal,
          idleAt: fresh ? held.head : undefined,
          holdAnchor: !ctx.reached("settled"),
        },
        ctx,
      )
      if (result.error !== undefined) throw result.error
      if (result.deferred) return
      if (!result.complete) throw new WalletError("scan.incomplete")
      last = result.atHead === undefined ? held : { head: result.atHead, at }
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
  tag(): string | undefined
  endpointScope?(): string | undefined
  visible: ReadonlyStore<boolean>
  scanner(ready: Ready, readBalances: () => Promise<WalletBalanceRead>): AccountScanner
}

export interface TransferScan {
  readonly task: Task
  alsoRead(address: string, reader: BalanceReader): void
  refresh(): Promise<void>
  refreshBalance(): Promise<void>
  dispose(): void
}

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
      const stamp = (address: string, atomic: bigint) => {
        balances[address] = atomic
        readAt[address] = deps.now()
      }
      stamp(token.metadata.address, await token.getBalance(account))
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
      if (read === undefined) void built.wake()
    },
    dispose() {
      disposed = true
    },
  }
}

type SavingsToken = { tokenService: BalanceReader & { tokenAddress: { toString(): string } } }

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

export const PREVIOUS_ACCOUNT_SCAN_MS = 5 * 60_000

const PREVIOUS_ACCOUNT_SCAN_AFTER: After = {
  firstBalance: true,
  depositsReplayed: true,
  movesReplayed: true,
  historyAtHead: true,
}

type Scanner = Pick<TransferEvents, "pass">

export type PreviousAccountScanDeps = { [K in keyof Ready]: Service<Ready[K]> } & {
  now: () => number
  previousAccount(wallet: ObsidionWallet): Promise<string | undefined>
  tag(): string | undefined
  endpointScope?(): string | undefined
  scanner(ready: Ready, previousAccount: string): Scanner
  links(ready: Ready, previousAccount: string, signal: AbortSignal): Promise<boolean>
  burns(ready: Ready, previousAccount: string): Promise<unknown>
}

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
  read(wallet: ObsidionWallet): Promise<boolean>
}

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
  find(wallet: ObsidionWallet): Promise<unknown>
}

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
