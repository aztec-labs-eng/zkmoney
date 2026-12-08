/**
 * The last check before a wallet is asked to fund a deposit address: a new capacity read, never a cached one, and
 * the fee the form showed. It reserves nothing; it only stops a transfer that is known not to fit right now.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  authorizedEligibility,
  capacityAllowsFunding,
  fundingEligibility,
  type CapacityEligibility,
  type PortalCapacityState,
  type PortalCapacityStore,
  type RequiredCredit,
  type UnknownCapacityPolicy,
  within,
} from "@obsidion/front-core/headless"

/** Only capacity known not to take the deposit holds it: an unread bucket or an unknown conversion credit does not. */
export const UNKNOWN_CAPACITY: UnknownCapacityPolicy = "proceed"

/**
 * Under `proceed`, how long the check waits for its read before it uses the store's current state instead. It stays
 * inside the desktop helper's recheck budget, so a slow read cannot refuse a send by running out of time.
 */
export const PROCEED_READ_WAIT_MS = 8_000

/**
 * A refusal of `runFundingPreflight`. Nothing was sent: the form should show the new state and let the user decide
 * again.
 */
export const isFundingRefusal = (e: unknown): e is WalletError =>
  e instanceof WalletError &&
  (e.code === "deposit.feeChanged" || e.code === "deposit.capacityChanged")

/** The desktop helper refused the transfer before anything was sent; its code words it. */
export const isDesktopRefusal = (e: unknown): e is WalletError =>
  e instanceof WalletError &&
  (e.code === "desktop.recheckTimeout" ||
    e.code === "desktop.updateRequired" ||
    e.code === "desktop.sendOpen")

export async function runFundingPreflight(input: {
  /** Unset: the deployment's bucket is not known, so neither is its capacity. */
  store?: PortalCapacityStore
  required: RequiredCredit
  /** Defaults to `hold`. */
  unknownCapacity?: UnknownCapacityPolicy
  /** The fee the form showed and the one read for this send, compared as display strings of one token. */
  shownFee?: string
  freshFee?: string
  /**
   * A verified address's ceiling, base units: the only limit on a deposit to it, as the portal
   * leaves an authorized deposit out of shared capacity. No bucket is read.
   */
  ceiling?: bigint
  now: () => number
}): Promise<void> {
  if (
    input.shownFee !== undefined &&
    input.freshFee !== undefined &&
    input.shownFee !== input.freshFee
  ) {
    throw new WalletError("deposit.feeChanged")
  }
  const policy = input.unknownCapacity ?? "hold"
  const { required, ceiling } = input
  const eligibility: CapacityEligibility =
    ceiling !== undefined
      ? authorizedEligibility(required.status === "known" ? required.atomic : undefined, ceiling)
      : input.store
      ? await freshEligibility(input.store, required, policy, input.now)
      : { kind: "unavailable", error: new Error("capacity bucket not known") }
  if (!capacityAllowsFunding(eligibility, policy)) {
    throw new WalletError("deposit.capacityChanged", eligibility.kind)
  }
}

async function freshEligibility(
  store: PortalCapacityStore,
  required: RequiredCredit,
  policy: UnknownCapacityPolicy,
  now: () => number,
): Promise<CapacityEligibility> {
  const state = policy === "proceed" ? await readWithin(store, now) : await store.refreshForSubmit()
  return fundingEligibility({
    state,
    required,
    now: now(),
    staleAfterMs: store.policy.staleAfterMs,
    unknownCapacity: policy,
  })
}

/**
 * A new read, or the store's state once `PROCEED_READ_WAIT_MS` passes first. That state still shows a current
 * shortfall or mismatch an earlier read found, and that still holds the deposit.
 */
async function readWithin(
  store: PortalCapacityStore,
  now: () => number,
): Promise<PortalCapacityState> {
  try {
    return await within(store.refreshForSubmit(), "capacity read", { ms: PROCEED_READ_WAIT_MS })
  } catch (e) {
    if (e instanceof WalletError && e.code === "timeout") return store.state(now())
    throw e
  }
}
