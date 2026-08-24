/**
 * Wallet-side arm of the SIPA-intents cutover (docs/proposals/sipa-intents.md): detect that the
 * live deployment derives addresses under the intent scheme, and steer any record whose retired-
 * scheme address is still clean into a re-claim — a stale address must never be shown for new
 * deposits, because the retired counterfactual stops being relayer-served once the old rail drains.
 * Custodial records keep their address and drain (classifyRegistrationCutover).
 *
 * Liveness comes from the same source the shared lib resolves implementations from: the Registry's
 * per-intent getters, deployment constants of the new registry. A pre-intents registry has no such
 * function and the read reverts, so the probe fails closed and everything here is a no-op on the
 * deployed stack.
 */

import { useEffect, useState } from "react"
import type { Address, PublicClient } from "viem"
import {
  classifyRegistrationCutover,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { SIPA_DERIVATION_SCHEME_V2, readDepositSIPAImplementation } from "../intents/contract"

/** The scheme new records are stamped with once the intent stack derives their address. */
export const INTENT_SCHEME = SIPA_DERIVATION_SCHEME_V2

const isLiveAddress = (value: unknown): boolean =>
  typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) && BigInt(value) !== 0n

/** The registry answers the deposit intent-type getter with a live address: the stack is live. */
export async function readIntentStackLive(
  publicClient: PublicClient,
  registry: Address,
): Promise<boolean> {
  try {
    return isLiveAddress(await readDepositSIPAImplementation(publicClient, registry))
  } catch {
    return false
  }
}

/**
 * What the pending step must do about `record` under the live deployment: `"rederive"` hides the
 * retired address and leads with the re-claim; null renders normally (current scheme, custodial
 * drain, or the intent stack simply not deployed).
 */
export function cutoverActionFor(
  record: PendingRegistrationRecord,
  stackLive: boolean,
): "rederive" | null {
  if (!stackLive) return null
  const plan = classifyRegistrationCutover([record], { currentScheme: INTENT_SCHEME })
  return plan.rederive.length > 0 ? "rederive" : null
}

/** `cutoverActionFor` over the live registry; null while reads are out or on any failure. */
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
      .then((tuple) =>
        readIntentStackLive(
          l1PublicClient(config),
          requireTupleField(tuple, "registry") as Address,
        ),
      )
      .then((stackLive) => {
        if (live) setAction(cutoverActionFor(record, stackLive))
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
