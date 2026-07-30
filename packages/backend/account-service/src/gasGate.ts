/**
 * Gas gate — bounds what one onboarding can cost the operator during a gas war.
 *
 * Onboarding is sponsored: the bundler EOA pays the L1 transaction at whatever the base fee is, and
 * the paymaster deposit reimburses only at the op's own (floored) gasFees, so a spike lands on the
 * operator. At the measured ~825k gas per onboarding, cost scales linearly with the base fee, and a
 * war can multiply it by an order of magnitude within minutes.
 *
 * While the base fee is above the configured ceiling the service takes on no NEW sponsorship spend
 * and the driver holds its submissions. Under the async flow that is a delay, not a failure: the tag
 * simply stays pending, `drive_until` still bounds every row, and a war that outlasts a grant ends
 * in the ordinary expiry-and-re-sign path.
 *
 * Both readers fail CLOSED. An unreadable base fee is treated as over-ceiling, because a fund gate
 * that fails open is not a gate.
 */

import type { RequestHandler } from "express"
import type { PublicClient } from "viem"

import { HttpError, respondHttpError } from "./httpError.js"

export interface GasGate {
  /** Refuses a budget-consuming request with a typed, retryable 503. */
  assertUnderCeiling(): Promise<void>
  /** Non-throwing form for the driver, which must skip a tick rather than surface an error. */
  isUnderCeiling(): Promise<boolean>
}

/**
 * Concurrent onboarding requests share one read. Short enough that the gate follows a spike within
 * a block or two, long enough that a burst of requests is a single RPC call.
 */
const CACHE_TTL_MS = 2_000

export function createGasGate(opts: {
  publicClient: PublicClient
  /** Zero disables the gate entirely — no ceiling, and no RPC read. */
  ceilingWei: bigint
  retryAfterSec: number
  now?: () => number
}): GasGate {
  const now = opts.now ?? (() => Date.now())
  const enabled = opts.ceilingWei > 0n
  let cached: { at: number; baseFeeWei: bigint | null } | null = null

  /** Latest-block base fee, or null when it cannot be read. Never `pending` — that can be null on
   *  a live chain and would refuse every onboarding. */
  async function baseFee(): Promise<bigint | null> {
    if (cached && now() - cached.at < CACHE_TTL_MS) return cached.baseFeeWei
    let baseFeeWei: bigint | null = null
    try {
      const block = await opts.publicClient.getBlock({ blockTag: "latest" })
      baseFeeWei = block.baseFeePerGas ?? null
    } catch {
      baseFeeWei = null
    }
    cached = { at: now(), baseFeeWei }
    return baseFeeWei
  }

  return {
    async isUnderCeiling() {
      if (!enabled) return true
      const fee = await baseFee()
      return fee !== null && fee <= opts.ceilingWei
    },

    async assertUnderCeiling() {
      if (!enabled) return
      const fee = await baseFee()
      if (fee !== null && fee <= opts.ceilingWei) return
      const detail =
        fee === null
          ? "the L1 base fee could not be read"
          : `the L1 base fee is ${fee} wei, above the ${opts.ceilingWei} wei sponsorship ceiling`
      throw new HttpError(503, `sponsorship paused — ${detail}`, {
        details: { reason: "gas_too_high" },
        retryAfterSec: opts.retryAfterSec,
      })
    },
  }
}

/**
 * Route guard for the budget-consuming endpoints. Mounted per route rather than app-wide so a spike
 * never blocks device enrolment or session minting, which cost nothing. Placed after the credential
 * gate so only authenticated callers can probe it, and before the handler so a refusal consumes no
 * ledger attempt. `null` (a deployment with no L1 client, hence nothing to sponsor) passes through.
 */
export function requireGasUnderCeiling(gate: GasGate | null, label: string): RequestHandler {
  return (_req, res, next) => {
    if (!gate) return next()
    gate
      .assertUnderCeiling()
      .then(() => next())
      .catch((err) => respondHttpError(res, err, label))
  }
}
