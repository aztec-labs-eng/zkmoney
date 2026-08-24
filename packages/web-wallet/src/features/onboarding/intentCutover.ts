/**
 * Wallet-side arm of the SIPA-intents cutover (docs/proposals/sipa-intents.md): detect that the
 * live deployment derives addresses under the intent scheme, and steer any record whose retired-
 * scheme address is still clean into a re-claim — a stale address must never be shown for new
 * deposits, because the retired counterfactual stops being relayer-served once the old rail drains.
 * Custodial records keep their address and drain (classifyRegistrationCutover). Until the intent
 * stack is deployed the probe finds no implementation and everything here is a no-op.
 */

import { useEffect, useState } from "react"
import {
  classifyRegistrationCutover,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"

/** The scheme new records are stamped with once the intent stack derives their address. */
export const INTENT_SCHEME = "sipa-intents-v2"

/**
 * Manifest fields that carry the per-intent implementation addresses. Candidate names from the
 * deploy plan (registry seeds a deposit impl + registrationSIPAImplementation); confirmed at the
 * deploy phase — arming the probe is this one list.
 */
const IMPLEMENTATION_FIELDS = ["registrationSIPAImplementation", "depositSIPAImplementation"]

const isLiveAddress = (value: unknown): boolean =>
  typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) && BigInt(value) !== 0n

/** The deployment carries at least one per-intent implementation: the new derivation is live. */
export function intentStackLive(tuple: Record<string, unknown>): boolean {
  return IMPLEMENTATION_FIELDS.some((field) => isLiveAddress(tuple[field]))
}

/**
 * What the pending step must do about `record` under the live deployment: `"rederive"` hides the
 * retired address and leads with the re-claim; null renders normally (current scheme, custodial
 * drain, or the intent stack simply not deployed).
 */
export function cutoverActionFor(
  record: PendingRegistrationRecord,
  tuple: Record<string, unknown>,
): "rederive" | null {
  if (!intentStackLive(tuple)) return null
  const plan = classifyRegistrationCutover([record], { currentScheme: INTENT_SCHEME })
  return plan.rederive.length > 0 ? "rederive" : null
}

/** `cutoverActionFor` over the fetched manifest; null while the tuple loads or on a fetch error. */
export function useIntentCutover(
  config: WebWalletConfig,
  record: PendingRegistrationRecord | null,
): "rederive" | null {
  const [action, setAction] = useState<"rederive" | null>(null)
  const account = record?.account
  const scheme = record?.derivation?.scheme
  const phase = record?.phase
  const fundedAt = record?.fundedAt
  useEffect(() => {
    if (!record) {
      setAction(null)
      return
    }
    let live = true
    getOxideTuple(config)
      .then((tuple) => {
        if (live) setAction(cutoverActionFor(record, tuple as unknown as Record<string, unknown>))
      })
      .catch(() => {
        if (live) setAction(null)
      })
    return () => {
      live = false
    }
    // Keyed on the record's identity facts, not the object: the store hands out fresh objects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, scheme, phase, fundedAt, config.network, config.l1RpcUrl])
  return action
}
