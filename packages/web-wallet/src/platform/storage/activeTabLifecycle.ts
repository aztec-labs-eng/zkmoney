import { WalletError, bestEffort } from "@obsidion/core/errors"
import {
  clockPasses,
  memoryStore,
  within,
  type Page,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { noEventWait } from "../noEventWait"

export const ACTIVE_TAB_LOCK = "webwallet.active-tab"

export const BUSY_RETRY_MS = 100
export const STALLED_AFTER_MS = 5_000
export const CLOSE_GRACE_MS = 2_000

export interface TabLocks {
  request(
    name: string,
    options: LockOptions,
    callback: (lock: Lock | null) => unknown,
  ): Promise<unknown>
}

export interface OpenedStorage {
  close(): Promise<void>
}

export interface ActiveTabDeps<T extends OpenedStorage> {
  locks: TabLocks | undefined
  clock: Pick<Page, "now" | "seconds">
  open(): Promise<T>
  isBusy(error: unknown): boolean
  prepare(opened: T): Promise<void>
  activate(): void
  revoke(): void
  reload(): void
}

export type ActiveTabState<T> =
  | { kind: "starting" }
  | { kind: "inactive"; claiming: boolean }
  | { kind: "opening"; takeover: boolean; stalled: boolean }
  | { kind: "ready"; opened: T }
  | { kind: "displaced" }
  | { kind: "failed"; error: unknown }

interface Attempt<T> {
  live: boolean
  blocked: boolean
  overdue: boolean
  waits: AbortController
  releaseActive?: () => void
  opening?: Promise<T | undefined>
  closing?: Promise<boolean>
}

export class ActiveTabLifecycle<T extends OpenedStorage> {
  private readonly current = memoryStore<ActiveTabState<T>>({ kind: "starting" })
  readonly state: ReadonlyStore<ActiveTabState<T>> = this.current.readonly
  private started = false

  constructor(private readonly deps: ActiveTabDeps<T>) {}

  start = (): void => {
    if (this.started) return
    this.started = true
    this.claim({ steal: false })
  }

  takeOver = (): void => {
    const state = this.current.get()
    if (state.kind !== "inactive" || state.claiming) {
      throw new WalletError(
        "invariant",
        `Cannot take over while ${state.kind === "inactive" ? "claiming" : state.kind}`,
      )
    }
    this.set({ kind: "inactive", claiming: true })
    this.claim({ steal: true })
  }

  private set(state: ActiveTabState<T>): void {
    this.current.set(state)
  }

  private claim({ steal }: { steal: boolean }): void {
    const locks = this.deps.locks
    if (typeof locks?.request !== "function") {
      this.set({
        kind: "failed",
        error: new WalletError("tab.locksUnavailable", "Web Locks are unavailable in this browser"),
      })
      return
    }
    const attempt: Attempt<T> = {
      live: true,
      blocked: false,
      overdue: false,
      waits: new AbortController(),
    }
    const { now, seconds } = this.deps.clock
    let held = false
    locks
      .request(ACTIVE_TAB_LOCK, steal ? { steal: true } : { ifAvailable: true }, (lock) => {
        if (!lock) return
        held = true
        return new Promise<void>((release) => {
          attempt.releaseActive = release
          this.set({ kind: "opening", takeover: steal, stalled: false })
          void clockPasses(seconds, now() + STALLED_AFTER_MS, attempt.waits.signal).then(
            (passed) => {
              if (!passed) return
              attempt.overdue = true
              this.updateStalled(attempt)
            },
          )
          void this.boot(attempt)
        })
      })
      .then(
        () => {
          if (!held) this.set({ kind: "inactive", claiming: false })
        },
        (error: unknown) =>
          held && (error as Error | undefined)?.name === "AbortError"
            ? this.displace(attempt)
            : this.fail(attempt, error),
      )
  }

  private async boot(attempt: Attempt<T>): Promise<void> {
    try {
      const opened = await this.openWhenFree(attempt)
      if (!opened || !attempt.live) return
      this.deps.activate()
      await this.deps.prepare(opened)
      if (!attempt.live) return
      attempt.waits.abort()
      this.set({ kind: "ready", opened })
    } catch (error) {
      this.fail(attempt, error)
    }
  }

  private async openWhenFree(attempt: Attempt<T>): Promise<T | undefined> {
    while (attempt.live) {
      const opening = this.deps.open()
      attempt.opening = Promise.allSettled([opening]).then(([settled]) =>
        settled.status === "fulfilled" ? settled.value : undefined,
      )
      try {
        const opened = await opening
        attempt.blocked = false
        this.updateStalled(attempt)
        return opened
      } catch (error) {
        if (!this.deps.isBusy(error)) throw error
      }
      attempt.blocked = true
      this.updateStalled(attempt)
      await noEventWait(BUSY_RETRY_MS, attempt.waits.signal)
    }
    return undefined
  }

  private updateStalled(attempt: Attempt<T>): void {
    const stalled = attempt.overdue && attempt.blocked
    const state = this.current.get()
    if (attempt.live && state.kind === "opening" && state.stalled !== stalled) {
      this.set({ ...state, stalled })
    }
  }

  private fail(attempt: Attempt<T>, error: unknown): void {
    if (!attempt.live) return
    this.end(attempt)
    this.set({ kind: "failed", error })
    void this.close(attempt).then((closed) => {
      if (closed) attempt.releaseActive?.()
    })
  }

  private displace(attempt: Attempt<T>): void {
    this.end(attempt)
    this.set({ kind: "displaced" })
    void bestEffort(
      "timeout",
      within(this.close(attempt), "closing the databases", { ms: CLOSE_GRACE_MS }),
    ).then(() => this.deps.reload())
  }

  private end(attempt: Attempt<T>): void {
    attempt.live = false
    this.deps.revoke()
    attempt.waits.abort()
  }

  private close(attempt: Attempt<T>): Promise<boolean> {
    attempt.closing ??= bestEffort(
      "storage.unavailable",
      (attempt.opening ?? Promise.resolve(undefined)).then(async (opened) => {
        await opened?.close()
        return true
      }),
    ).then((closed) => closed ?? false)
    return attempt.closing
  }
}
