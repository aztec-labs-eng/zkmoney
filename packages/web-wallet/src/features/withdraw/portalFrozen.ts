/**
 * Whether this build's own portal is frozen while the account is still on its rollup. The wallet then
 * opens only the refund exit. A cached page never learns of the next version, so this reads the
 * chain, not a clock: once at boot, and again before every send.
 */
import { useSyncExternalStore } from "react"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { createExternalState } from "../../lib/externalState"
import { portalContract } from "../token/oxideToken"
import { PortalFrozenError } from "./portalFrozenError"

const NONE: readonly OxideEnvTuple[] = []
const frozen = createExternalState<readonly OxideEnvTuple[]>(NONE)
// The signed-in account's check, which also publishes the frozen state.
let check: (() => Promise<boolean>) | undefined

const portalFrozen = (t: OxideEnvTuple) =>
  portalContract(l1PublicClient(getConfig()), t.portal as Address).isFrozen()

/** The pinned deployments the refund exit takes: Main first, then Savings once its portal is frozen. */
export const walletFrozenTuples = frozen.get

export function useWalletFrozenTuples(): readonly OxideEnvTuple[] {
  return useSyncExternalStore(frozen.subscribe, frozen.get)
}

export function useWalletFrozen(): boolean {
  return useWalletFrozenTuples().length > 0
}

/**
 * Reads the account's pinned portals now and on each {@link assertPortalLive}. A frozen Main portal
 * freezes the wallet unless `migrated` says the account's record names another rollup. A failed
 * record read counts as not migrated. Savings joins the exit once its own portal is frozen. Returns
 * the stop function, which unfreezes.
 */
export function watchWalletFrozen(
  { main, savings }: { main: OxideEnvTuple; savings?: OxideEnvTuple },
  migrated: () => Promise<boolean>,
  isFrozen = portalFrozen,
): () => void {
  let stopped = false
  const read = async () => {
    const [mainFrozen, savingsFrozen] = await Promise.all([
      isFrozen(main),
      savings ? isFrozen(savings).catch(() => false) : false,
    ])
    if (!mainFrozen) return false
    if (!(await migrated().catch(() => false)) && !stopped)
      frozen.set(savings && savingsFrozen ? [main, savings] : [main])
    return true
  }
  check = read
  void read().catch((error) => console.warn("[frozen] the portal read failed:", error))
  return () => {
    stopped = true
    if (check === read) check = undefined
    frozen.set(NONE)
  }
}

/**
 * Throws {@link PortalFrozenError} when the pinned portal reads frozen, whether or not the account
 * migrated. A failed read lets the send through, so an L1 RPC outage does not block sends.
 */
export async function assertPortalLive(
  read = async () => check?.() ?? portalFrozen(await getOxideTuple(getConfig())),
): Promise<void> {
  let isFrozen: boolean
  try {
    isFrozen = await read()
  } catch (error) {
    console.warn("[frozen] the portal read before a send failed:", error)
    return
  }
  if (isFrozen) throw new PortalFrozenError()
}
