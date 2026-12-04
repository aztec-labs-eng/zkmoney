/** The deposit screen's address: every caller joins the hand-out in flight or takes the held one. */
import type { OxideEnvTuple } from "@obsidion/core/types"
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
import { selectVerifiedReady } from "./verifiedReady"
import type { MainRailAddresses, VerifiedRailAddresses } from "./sipaAddresses"
import type { DepositAddress, ShownAddress } from "../../sipa/depositTarget"
import type { DepositStage } from "../../deposit/depositStart"

/** Shown, unfunded addresses still publishing above which the screen waits instead of deriving. */
export const PUBLISHING_LIMIT = 2

interface HandOut {
  address?: ShownAddress
  /** The hand-out in flight, and the most it may derive: limit 0 reads the pool only. */
  running?: { limit: number; run: Promise<boolean> }
  /** Refused while too many shown addresses still publish. */
  capped: boolean
  failed: boolean
  /** The verified rail has no address yet: the next one to be ready is handed out. */
  waiting: boolean
}

export interface HandOutInputs {
  sheetOpen: boolean
}

interface HandOutAccount {
  handle?: string
  account?: string
}

/**
 * The account a hand-out is for and its rail's address source, read when the hand-out runs.
 * `addresses` is unset while no hand-out may run. `set` is the verified SIPA set a verified
 * address is pooled under.
 */
export type HandOutSource =
  | (HandOutAccount & { rail?: "main"; addresses?: MainRailAddresses })
  | (HandOutAccount & { rail: "verified"; addresses?: VerifiedRailAddresses; set?: OxideEnvTuple })

/**
 * One deposit screen's address. On the main rail a derivation waits for the account's keys until
 * the screen goes, and a refused one waits for a counted address in `records` to land or be funded.
 * The verified rail only takes an address that is ready, and waits for the next one to be.
 */
export function openDepositHandOutFlow(
  latest: () => HandOutInputs,
  source: () => HandOutSource,
  records: ReadonlyStore<{ records: readonly SipaDeposit[] }>,
  { telemetry, errors, now }: Pick<WalletPlatform, "telemetry" | "errors" | "now">,
) {
  const state = memoryStore<HandOut>({
    capped: false,
    failed: false,
    waiting: source().rail === "verified",
  })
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

  /**
   * Asks again once a change of `records` shows an address ready, and only then: one that the pool
   * does not take would otherwise be asked for again at once, for ever.
   */
  const retry = () => {
    const target = source()
    if (
      !state.get().waiting ||
      target.rail !== "verified" ||
      selectVerifiedReady(records.get(), target.account ?? "", target.set, now()).kind !== "ready"
    )
      return
    batch(() => {
      set({ waiting: false })
      void handOut()
    })
  }

  const run = async (
    derive: () => Promise<DepositAddress | null>,
    limit: number,
    rail: "main" | "verified",
  ) => {
    // The open's pool read fails quietly and stays out of the derive funnel; the coin row reports.
    const quiet = rail === "main" && limit === 0
    const funnel = rail === "main" && !quiet
    const elapsed = lapTimer(now)
    const signal = screen
    if (funnel) telemetry.event("address_resolve_started", { fresh: false })
    try {
      const next = await derive()
      if (!next) {
        set({ waiting: true })
        return false
      }
      if (funnel)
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
        if (code && funnel)
          telemetry.event("address_resolve_failed", { duration_ms: elapsed(), code })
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
      // The limit may have freed since a refusal: check once the run has settled.
      release()
    })
    return run
  }

  const begin = (limit: number): Promise<boolean> => {
    const target = source()
    const { handle } = target
    if (!handle || !target.addresses || screen?.aborted) return Promise.resolve(false)
    const stageLap = lapTimer(now)
    const onStage = (stage: DepositStage) =>
      telemetry.event("deposit_resolve_stage", { stage, prev_stage_ms: stageLap() })
    const signal = screen
    const next =
      target.rail === "verified"
        ? run(
            () => target.addresses!.depositAddress(handle, { rail: "verified" }),
            limit,
            "verified",
          )
        : run(
            () =>
              target.addresses!.depositAddress(handle, { onStage, publishingLimit: limit, signal }),
            limit,
            "main",
          )
    return hold(limit, next, { capped: false, failed: false, waiting: false })
  }

  /**
   * The held address, else one from the pool, else, past limit 0, a fresh one. A call that may derive
   * more than the run in flight holds the hand-out from then until its own run starts.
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
      signal.addEventListener(
        "abort",
        records.subscribe(() => (source().rail === "verified" ? retry() : release())),
      )
    },
  }
}
