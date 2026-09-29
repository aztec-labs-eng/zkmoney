/**
 * The last check before a wallet is asked to fund a deposit address: a new capacity read, never a cached one, and
 * the fee the form showed. It reserves nothing; it only stops a transfer that is known not to fit right now.
 */
import {
  evaluateCapacityEligibility,
  isCapacityAffirmative,
  type CapacityEligibility,
  type PortalCapacityStore,
  type RequiredCredit,
} from "@obsidion/front-core"
import { SOURCE_OPERATION_CAP } from "@obsidion/sdk"

/** Nothing was sent: the form should show the new state and let the user decide again. */
export class FundingPreflightError extends Error {
  constructor(
    readonly reason: "capacity" | "quote-changed",
    message: string,
    readonly eligibility?: CapacityEligibility,
  ) {
    super(message)
    this.name = "FundingPreflightError"
  }
}

export async function runFundingPreflight(input: {
  store: PortalCapacityStore
  required: RequiredCredit
  /** The fee the form showed and the one read for this send, compared as display strings of one token. */
  shownFee?: string
  freshFee?: string
  now?: () => number
}): Promise<void> {
  if (
    input.shownFee !== undefined &&
    input.freshFee !== undefined &&
    input.shownFee !== input.freshFee
  ) {
    throw new FundingPreflightError(
      "quote-changed",
      "The deposit fee changed. Review the new amount before sending.",
    )
  }
  const state = await input.store.refreshForSubmit()
  const eligibility = evaluateCapacityEligibility({
    state,
    required: input.required,
    operationCap: SOURCE_OPERATION_CAP,
    now: (input.now ?? Date.now)(),
    staleAfterMs: input.store.policy.staleAfterMs,
  })
  if (!isCapacityAffirmative(eligibility)) {
    throw new FundingPreflightError(
      "capacity",
      "Network capacity changed. Review your deposit.",
      eligibility,
    )
  }
}
