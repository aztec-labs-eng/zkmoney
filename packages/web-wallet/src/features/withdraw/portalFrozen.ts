/**
 * Whether this build's own portal is frozen while the account is still on its rollup. The wallet then
 * opens only the refund exit. A cached page never learns of the next version, so this reads the
 * chain, not a clock.
 */
import { useSyncExternalStore } from "react"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { createExternalState } from "../../lib/externalState"
import { FREEZE_POLL_MS, watchForFreeze } from "../migration/freezeWatch"
import { portalContract } from "../token/oxideToken"

const NONE: readonly OxideEnvTuple[] = []
const frozen = createExternalState<readonly OxideEnvTuple[]>(NONE)

/** The pinned deployments the refund exit takes: Main first, then Savings once its portal is frozen. */
export const walletFrozenTuples = frozen.get

export function useWalletFrozenTuples(): readonly OxideEnvTuple[] {
  return useSyncExternalStore(frozen.subscribe, frozen.get)
}

export function useWalletFrozen(): boolean {
  return useWalletFrozenTuples().length > 0
}

/**
 * Reads each portal now, then each poll until it freezes. A frozen Main portal freezes the wallet
 * unless `migrated` says the account's record names another rollup. A failed record read counts as
 * not migrated. Savings joins the exit once its own portal is frozen. Returns the stop function,
 * which unfreezes.
 */
export function watchWalletFrozen(
  { main, savings }: { main: OxideEnvTuple; savings?: OxideEnvTuple },
  migrated: () => Promise<boolean>,
  intervalMs = FREEZE_POLL_MS,
  isFrozen = (t: OxideEnvTuple) =>
    portalContract(l1PublicClient(getConfig()), t.portal as Address).isFrozen(),
): () => void {
  let stopped = false
  let mainFrozen = false
  let savingsFrozen = false
  const stops: (() => void)[] = []
  const publish = () => {
    if (!stopped && mainFrozen) frozen.set(savings && savingsFrozen ? [main, savings] : [main])
  }
  const watch = (tuple: OxideEnvTuple, onFrozen: () => void) =>
    void isFrozen(tuple)
      .catch(() => false)
      .then((now) => {
        if (stopped) return
        if (now) onFrozen()
        else stops.push(watchForFreeze([tuple], onFrozen, intervalMs, isFrozen))
      })
  watch(main, async () => {
    if (await migrated().catch(() => false)) return
    mainFrozen = true
    publish()
  })
  if (savings)
    watch(savings, () => {
      savingsFrozen = true
      publish()
    })
  return () => {
    stopped = true
    stops.forEach((stop) => stop())
    frozen.set(NONE)
  }
}
