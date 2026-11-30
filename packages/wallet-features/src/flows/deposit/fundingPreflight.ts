/**
 * The last check before a wallet is asked to fund a deposit address: a new capacity read, never a cached one, and
 * the fee the form showed. It reserves nothing; it only stops a transfer that is known not to fit right now.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  capacityAllowsFunding,
  fundingEligibility,
  type CapacityEligibility,
  type PortalCapacityState,
  type PortalCapacityStore,
  type RequiredCredit,
  type UnknownCapacityPolicy,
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
  const eligibility: CapacityEligibility = input.store
    ? await freshEligibility(input.store, input.required, policy, input.now)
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
  const state = policy === "proceed" ? await readWithin(store) : await store.refreshForSubmit()
  return fundingEligibility({
    state,
    required,
    now: now(),
    staleAfterMs: store.policy.staleAfterMs,
    unknownCapacity: policy,
  })
}

/**
 * A new read, or the store's state once `PROCEED_READ_WAIT_MS` passes first. Another read may have published a
 * current shortfall or mismatch in the meantime, and that still holds the deposit.
 */
async function readWithin(store: PortalCapacityStore): Promise<PortalCapacityState> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      store.refreshForSubmit(),
      new Promise<PortalCapacityState>((resolve) => {
        // eslint-disable-next-line local/timer-in-view -- ZKM-2312
        timer = setTimeout(() => resolve(store.getState()), PROCEED_READ_WAIT_MS)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
