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
import type { SipaAddresses } from "./sipaAddresses"
import type { ShownAddress } from "../../sipa/depositTarget"
import type { DepositStage } from "../../deposit/depositStart"

export const PUBLISHING_LIMIT = 2

interface HandOut {
  address?: ShownAddress
  running?: { limit: number; run: Promise<boolean> }
  capped: boolean
  failed: boolean
}

export interface HandOutInputs {
  sheetOpen: boolean
}

export interface HandOutSource {
  handle?: string
  account?: string
  addresses?: Pick<SipaAddresses, "depositAddress">
}

export function openDepositHandOutFlow(
  latest: () => HandOutInputs,
  source: () => HandOutSource,
  records: ReadonlyStore<{ records: readonly SipaDeposit[] }>,
  { telemetry, errors, now }: Pick<WalletPlatform, "telemetry" | "errors" | "now">,
) {
  const state = memoryStore<HandOut>({ capped: false, failed: false })
  const set = (patch: Partial<HandOut>) => state.set({ ...state.get(), ...patch })
  let screen: AbortSignal | undefined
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

  const run = async (derive: () => ReturnType<SipaAddresses["depositAddress"]>, limit: number) => {
    const quiet = limit === 0
    const elapsed = lapTimer(now)
    const signal = screen
    if (!quiet) telemetry.event("address_resolve_started", { fresh: false })
    try {
      const next = await derive()
      if (!quiet)
        telemetry.event("address_resolve_succeeded", {
          duration_ms: elapsed(),
          cached: next.source !== "derived",
          fresh: false,
        })
      const { address, name, publish, source } = next
      set({ address: { address, name, source, publishing: !!publish } })
      const publishLap = lapTimer(now)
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

  const hold = (limit: number, run: Promise<boolean>, patch: Partial<HandOut> = {}) => {
    const running = { limit, run }
    set({ ...patch, running })
    void run.then(() => {
      if (state.get().running === running) set({ running: undefined })
      release()
    })
    return run
  }

  const begin = (limit: number): Promise<boolean> => {
    const { handle, addresses } = source()
    if (!handle || !addresses || screen?.aborted) return Promise.resolve(false)
    const stageLap = lapTimer(now)
    const onStage = (stage: DepositStage) =>
      telemetry.event("deposit_resolve_stage", { stage, prev_stage_ms: stageLap() })
    const signal = screen
    const next = run(
      () => addresses.depositAddress(handle, { onStage, publishingLimit: limit, signal }),
      limit,
    )
    return hold(limit, next, { capped: false, failed: false })
  }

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
    drop: () => set({ address: undefined }),
    start(signal: AbortSignal) {
      screen = signal
      signal.addEventListener("abort", records.subscribe(release))
    },
  }
}
