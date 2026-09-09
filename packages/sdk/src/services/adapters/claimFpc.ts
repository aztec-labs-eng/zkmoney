/**
 * Per-interface call shapes for ClaimFPC. The first generation had one rail, so its entrypoints
 * and subscription reads take no `rail_id`; every later one takes it first. That generation also
 * onboarded through a name-claim-specific entrypoint this build no longer drives: an account can
 * still ride `sponsor` on a subscription it already holds there, but cannot open a new one.
 */
import type { AztecAddress } from "@aztec/aztec.js/addresses"

export interface ClaimFpcAdapter {
  /** Whether `subscribe` exists on this generation. */
  subscribes: boolean
  /** Arguments of `sponsor` / `subscribe` before the batch fields. */
  entrypointArgs(railId: number): unknown[]
  /** Arguments of `has_subscription` / `get_subscription_uses`. */
  subscriptionArgs(user: AztecAddress, railId: number): unknown[]
}

export const CLAIM_FPC_ADAPTERS: Readonly<Record<string, ClaimFpcAdapter>> = {
  "claim-fpc-v2": {
    subscribes: true,
    entrypointArgs: (railId) => [railId],
    subscriptionArgs: (user, railId) => [user, railId],
  },
  "claim-fpc-v1": {
    subscribes: false,
    entrypointArgs: () => [],
    subscriptionArgs: (user) => [user],
  },
}

export function claimFpcAdapter(interfaceId: string): ClaimFpcAdapter {
  const adapter = CLAIM_FPC_ADAPTERS[interfaceId]
  if (!adapter) throw new Error(`no ClaimFPC adapter for interface ${interfaceId}`)
  return adapter
}
