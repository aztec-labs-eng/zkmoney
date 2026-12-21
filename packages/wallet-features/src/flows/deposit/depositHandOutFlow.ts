/** The deposit screen's address: every caller joins the hand-out in flight or takes the held one. */
import {
  batch,
  broadcastJobs,
  memoryStore,
  SELF_SLOTS,
  type ReadonlyStore,
  type SipaDeposit,
  WalletError,
  type WalletPlatform,
  lapTimer,
} from "@obsidion/front-core/headless"
import { failureCode } from "../../failureCode"
import { addressesPublishing } from "../../deposit/addressesPublishing"
import { unpublishedSlots } from "./sipaAddresses"
import type { MainRailAddresses, VerifiedRailAddresses } from "./sipaAddresses"
import { railWaits, type DepositRail } from "./depositRail"
import type { DepositAddress, ShownAddress } from "../../sipa/depositTarget"
import type { DepositStage } from "../../deposit/depositStart"

/** Shown, unfunded addresses still publishing above which the screen waits instead of deriving. */
export const PUBLISHING_LIMIT = 2

interface HandOut {
  address?: ShownAddress
  /**
   * The hand-out in flight, and the most it may derive: limit 0 reads the pool only. Unset while a
   * hand-out waits on the rail.
   */
  running?: { limit: number; run: Promise<boolean> }
  /** Refused while too many shown addresses still publish. */
  capped: boolean
  failed: boolean
  /**
   * The most a hand-out asked for while the rail waited may derive: it runs once the rail can hand
   * out. Unset while nothing waits.
   */
  waiting?: number
}

export interface HandOutInputs {
  sheetOpen: boolean
}

/** The account a hand-out derives for, read from its stores when the hand-out runs. */
export interface HandOutSource {
  handle?: string
  account?: string
  /** Unset while no hand-out may run. */
  addresses?: MainRailAddresses
  /** The verified rail's; unset while no verified hand-out may run. */
  verified?: VerifiedRailAddresses
  /** Prepares another verified address: `VerifiedFillRequests`. Unset with `verified`. */
  request?: () => void
}

/**
 * One deposit screen's address, on the rail `rail` names when it is handed out. A derivation waits
 * for the account's keys until the screen goes. A refused one waits for a counted address in
 * `records` to land or be funded. While the rail is unread, or its verified address is not ready,
 * a hand-out waits, runs once the rail can hand out, and only then settles, so a tap that asked for
 * an address gets it. Past limit 0, a hand-out that waits also asks the rail to prepare another
 * verified address when none is left, and fails once that does. A shown address stays whatever the
 * rail turns to.
 */
export function openDepositHandOutFlow(
  latest: () => HandOutInputs,
  source: () => HandOutSource,
  records: ReadonlyStore<{ records: readonly SipaDeposit[] }>,
  { telemetry, errors, now }: Pick<WalletPlatform, "telemetry" | "errors" | "now">,
  rail: ReadonlyStore<DepositRail> = memoryStore<DepositRail>({ kind: "plain" }).readonly,
) {
  const state = memoryStore<HandOut>({ capped: false, failed: false })
  const set = (patch: Partial<HandOut>) => state.set({ ...state.get(), ...patch })
  let screen: AbortSignal | undefined
  /** Uncaps once the limit frees, and hands out at once when the sheet waits for it. */
  const release = () => {
    const all = records.get().records
    const held =
      addressesPublishing(broadcastJobs(all)) >= PUBLISHING_LIMIT ||
      unpublishedSlots(all, source().account ?? "", now()) >= SELF_SLOTS.lookahead
    if (!state.get().capped || held) return
    batch(() => {
      set({ capped: false })
      if (latest().sheetOpen) void handOut()
    })
  }

  /** The rail a verified hand-out came back empty on: the wait ends only on another. */
  let refused: DepositRail | undefined
  /** Settles every hand-out that waited on the rail, with the run they waited for. */
  let waited: ((run: boolean | Promise<boolean>) => void) | undefined
  let waitedRun: Promise<boolean> | undefined
  const awaitRail = () =>
    (waitedRun ??= new Promise<boolean>((resolve) => {
      waited = resolve
    }))
  const settleWaited = (run: boolean | Promise<boolean>) => {
    const resolve = waited
    waited = waitedRun = undefined
    resolve?.(run)
  }
  const railAt = () => {
    const on = rail.get()
    return on.kind === "verified" ? on.ready.kind : undefined
  }
  /**
   * Runs the hand-out that waited, once the rail can hand out. One the user asked for requests an
   * address when none is left, and ends with a failure to prepare it.
   */
  const wake = () => {
    const { waiting, address, running } = state.get()
    const on = rail.get()
    if (waiting === undefined || address || running) return
    if (waiting > 0 && railAt() === "unrequested") return source().request?.()
    if (waiting > 0 && railAt() === "failed") {
      const e = new WalletError("deposit.broadcastFailed")
      errors.report(e, "deposit:resolve", { message: errors.message(e) })
      batch(() => {
        set({ waiting: undefined, failed: true })
        settleWaited(false)
      })
      return
    }
    if (railWaits(on) || on === refused) return
    batch(() => {
      set({ waiting: undefined })
      settleWaited(handOut(waiting))
    })
  }

  const run = async (derive: () => Promise<DepositAddress | null>, limit: number) => {
    // The open's pool read fails quietly and stays out of the derive funnel; the coin row reports.
    const quiet = limit === 0
    const elapsed = lapTimer(now)
    const signal = screen
    if (!quiet) telemetry.event("address_resolve_started", { fresh: false })
    try {
      const next = await derive()
      if (!next) {
        set({ waiting: limit })
        return false
      }
      if (!quiet)
        telemetry.event("address_resolve_succeeded", {
          duration_ms: elapsed(),
          cached: next.source !== "derived",
          fresh: false,
        })
      const { address, name, publish, source } = next
      set({ address: { address, name, source, publishing: !!publish } })
      const publishLap = lapTimer(now)
      // The ledger keeps it owed whatever this reports; the status row shows where it stands.
      void publish?.().then(
        () => {
          if (!quiet) telemetry.event("address_published", { duration_ms: publishLap() })
          const held = state.get().address
          if (held?.address === address) set({ address: { ...held, publishing: false } })
        },
        (e) => {
          if (e instanceof WalletError && e.code === "registration.pending")
            return telemetry.event("address_publish_deferred", { reason: e.data!.pending })
          const code = failureCode(e)
          if (code) telemetry.event("address_publish_failed", { duration_ms: publishLap(), code })
        },
      )
      return true
    } catch (e) {
      if (signal?.aborted) return false
      if (e instanceof WalletError && e.code === "deposit.addressesPublishing") {
        set({ capped: !quiet })
      } else if (!quiet) {
        const code = failureCode(e)
        if (code) telemetry.event("address_resolve_failed", { duration_ms: elapsed(), code })
        errors.report(e, "deposit:resolve", { message: errors.message(e) })
        set({ failed: true })
      }
      return false
    }
  }

  /** Holds `run` as the hand-out in flight until it settles, unless a later one took its place. */
  const hold = (limit: number, run: Promise<boolean>, patch: Partial<HandOut> = {}) => {
    const running = { limit, run }
    set({ ...patch, running })
    void run.then(() => {
      if (state.get().running === running) set({ running: undefined })
      // The limit may have freed since a refusal, or the rail moved on: check once the run settled.
      release()
      wake()
    })
    return run
  }

  const begin = (limit: number): Promise<boolean> => {
    const { handle, addresses, verified } = source()
    const on = rail.get()
    if (railWaits(on)) {
      // A hand-out chained on a settled run lets it go, so the rail's change can wake it.
      const waiting = Math.max(state.get().waiting ?? limit, limit)
      const failed = waiting === 0 && state.get().failed
      set({ running: undefined, waiting, failed })
      if (screen?.aborted) return Promise.resolve(false)
      const run = awaitRail()
      // Read after the write above, whose subscribers may have joined and requested already.
      const at = railAt()
      if (waiting > 0 && (at === "unrequested" || at === "failed")) source().request?.()
      return run
    }
    if (on.kind === "verified") {
      if (!handle || !verified || screen?.aborted) return Promise.resolve(false)
      // The address the rail named was taken first: the hand-out waits for the rail's next change.
      const offered = async () => {
        const address = await verified.depositAddress(handle, { rail: "verified" })
        if (!address) refused = on
        return address
      }
      const next = run(offered, limit)
      return hold(limit, next, { capped: false, failed: false, waiting: undefined })
    }
    if (!handle || !addresses || screen?.aborted) return Promise.resolve(false)
    const stageLap = lapTimer(now)
    const onStage = (stage: DepositStage) =>
      telemetry.event("deposit_resolve_stage", { stage, prev_stage_ms: stageLap() })
    const signal = screen
    const next = run(
      () => addresses.depositAddress(handle, { onStage, publishingLimit: limit, signal }),
      limit,
    )
    return hold(limit, next, { capped: false, failed: false, waiting: undefined })
  }

  /**
   * The held address, else one from the pool, else, past limit 0, a fresh one. A call that may derive
   * more than the run in flight holds the hand-out from then until its own run starts or it waits
   * on the rail.
   */
  const handOut = (limit = PUBLISHING_LIMIT): Promise<boolean> => {
    const { address, running } = state.get()
    if (address) return Promise.resolve(true)
    if (!running) return begin(limit)
    if (running.limit >= limit) return running.run
    return hold(
      limit,
      running.run.then((ok) => ok || begin(limit)),
    )
  }

  return {
    state: state.readonly,
    handOut,
    /** The held address was spent or may be: the next hand-out takes a fresh one. */
    drop: () => set({ address: undefined }),
    start(signal: AbortSignal) {
      screen = signal
      signal.addEventListener("abort", records.subscribe(release))
      signal.addEventListener("abort", rail.subscribe(wake))
      signal.addEventListener("abort", () => settleWaited(false))
    },
  }
}
