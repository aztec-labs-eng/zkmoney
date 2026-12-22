import { WalletError } from "@obsidion/core/errors"
import {
  capacityAllowsFunding,
  fundingEligibility,
  type CapacityEligibility,
  type PortalCapacityState,
  type PortalCapacityStore,
  type RequiredCredit,
  type UnknownCapacityPolicy,
  within,
} from "@obsidion/front-core/headless"

export const UNKNOWN_CAPACITY: UnknownCapacityPolicy = "proceed"

export const PROCEED_READ_WAIT_MS = 8_000

export const isFundingRefusal = (e: unknown): e is WalletError =>
  e instanceof WalletError &&
  (e.code === "deposit.feeChanged" || e.code === "deposit.capacityChanged")

export const isDesktopRefusal = (e: unknown): e is WalletError =>
  e instanceof WalletError &&
  (e.code === "desktop.recheckTimeout" ||
    e.code === "desktop.updateRequired" ||
    e.code === "desktop.sendOpen")

export async function runFundingPreflight(input: {
  store?: PortalCapacityStore
  required: RequiredCredit
  unknownCapacity?: UnknownCapacityPolicy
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
  const state = policy === "proceed" ? await readWithin(store, now) : await store.refreshForSubmit()
  return fundingEligibility({
    state,
    required,
    now: now(),
    staleAfterMs: store.policy.staleAfterMs,
    unknownCapacity: policy,
  })
}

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
