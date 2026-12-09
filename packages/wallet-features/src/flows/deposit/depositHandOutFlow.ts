/** The deposit screen's address: every caller joins the hand-out in flight. */
import { memoryStore, type WalletPlatform, lapTimer } from "@obsidion/front-core/headless"
import { failureCode } from "../../failureCode"
import type { SipaAddresses } from "./sipaAddresses"
import type { ShownAddress } from "../../sipa/depositTarget"
import type { DepositStage } from "../../deposit/depositStart"

interface HandOut {
  address?: ShownAddress
  /** The hand-out in flight. */
  running?: Promise<boolean>
  failed: boolean
}

/** The account a hand-out derives for, read from its stores when the hand-out runs. */
export interface HandOutSource {
  handle?: string
  account?: string
  /** Unset while no hand-out may run. */
  addresses?: Pick<SipaAddresses, "depositAddress">
}

/** One deposit screen's address. A derivation waits for the account's keys until the screen goes. */
export function openDepositHandOutFlow(
  source: () => HandOutSource,
  { telemetry, errors, now }: Pick<WalletPlatform, "telemetry" | "errors" | "now">,
) {
  const state = memoryStore<HandOut>({ failed: false })
  const set = (patch: Partial<HandOut>) => state.set({ ...state.get(), ...patch })
  let screen: AbortSignal | undefined

  const run = async (take: () => ReturnType<SipaAddresses["depositAddress"]>): Promise<boolean> => {
    const elapsed = lapTimer(now)
    const signal = screen
    telemetry.event("address_resolve_started", { fresh: false })
    try {
      const address = await take()
      telemetry.event("address_resolve_succeeded", {
        duration_ms: elapsed(),
        cached: false,
        fresh: false,
      })
      set({ address })
      return true
    } catch (e) {
      if (signal?.aborted) return false
      const code = failureCode(e)
      if (code) telemetry.event("address_resolve_failed", { duration_ms: elapsed(), code })
      errors.report(e, "deposit:resolve", { message: errors.message(e) })
      set({ failed: true })
      return false
    }
  }

  /** The screen's address, else a fresh one: a call joins the hand-out in flight. */
  const handOut = (): Promise<boolean> => {
    const { address, running } = state.get()
    if (address) return Promise.resolve(true)
    if (running) return running
    const { handle, addresses } = source()
    if (!handle || !addresses || screen?.aborted) return Promise.resolve(false)
    const stageLap = lapTimer(now)
    const onStage = (stage: DepositStage) =>
      telemetry.event("deposit_resolve_stage", { stage, prev_stage_ms: stageLap() })
    const signal = screen
    const next = run(() => addresses.depositAddress(handle, { onStage, signal }))
    set({ failed: false, running: next })
    void next.then(() => {
      if (state.get().running === next) set({ running: undefined })
    })
    return next
  }

  return {
    state: state.readonly,
    handOut,
    /** The address was spent or may be: the next hand-out takes a fresh one. */
    drop: () => set({ address: undefined }),
    start(signal: AbortSignal) {
      screen = signal
    },
  }
}
