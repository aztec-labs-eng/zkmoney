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

const frozen = createExternalState<OxideEnvTuple | null>(null)

/** The pinned deployment once its portal is frozen and the account has not migrated off it. */
export const walletFrozenTuple = frozen.get

export function useWalletFrozen(): boolean {
  return useSyncExternalStore(frozen.subscribe, frozen.get) !== null
}

/**
 * Reads `tuple`'s portal now, then each poll until it freezes. A frozen portal freezes the wallet
 * unless `migrated` says the account's record names another rollup. A failed record read counts as
 * not migrated. Returns the stop function, which unfreezes.
 */
export function watchWalletFrozen(
  tuple: OxideEnvTuple,
  migrated: () => Promise<boolean>,
  intervalMs = FREEZE_POLL_MS,
  isFrozen = (t: OxideEnvTuple) =>
    portalContract(l1PublicClient(getConfig()), t.portal as Address).isFrozen(),
): () => void {
  let stopped = false
  let stopWatch = () => {}
  const onFrozen = async () => {
    const moved = await migrated().catch(() => false)
    if (!stopped && !moved) frozen.set(tuple)
  }
  void isFrozen(tuple)
    .catch(() => false)
    .then((now) => {
      if (stopped) return
      if (now) void onFrozen()
      else stopWatch = watchForFreeze([tuple], () => void onFrozen(), intervalMs, isFrozen)
    })
  return () => {
    stopped = true
    stopWatch()
    frozen.set(null)
  }
}
