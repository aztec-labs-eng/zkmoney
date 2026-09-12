/**
 * The ClaimFPC rails this wallet declares, by name.
 *
 * A rail is one sponsorship offer of the deployed FPC: a gate that admits users, a policy bounding
 * what their batches may carry, and an allowance. The deployment publishes its rails in the
 * ClaimFPC record's manifest; a flow names the one it rides and `railByName` resolves the id. A
 * name this deployment does not offer fails loudly rather than sending a batch the FPC refuses.
 */

/** One sponsored batch, ever, with no refill — what a NameClaim buys. Carries the registration
 *  SIPA broadcast today; the policy is open, so what it carries is the flow's choice. */
export const RAIL_REGISTRATION_BROADCAST = "registration-broadcast"

/** Sponsors the product's flows: sends, paylinks, deposits, withdrawals. */
export const RAIL_REGISTERED = "registered"

/**
 * Entered by gift alone: a link creator hands one use of their `sponsored` allowance to the link's
 * escrow, and whoever holds the link spends it. Same open policy, one use, never refills.
 */
export const RAIL_VOUCHER = "voucher"

/**
 * Whether a batch on this rail may carry the account's own setup call. Both gated rails hold a
 * `BY_ANY` policy leaf, so either may carry it and `accountNeedsInit` decides where it lands: the
 * registration broadcast is the account's first sponsored batch, so that is where it initializes.
 * The voucher rail is entered by gift and never subscribed, so it is outside this decision: a
 * voucher-paid claim into a fresh account supplies its own setup leg (`accountSetupPubkey`).
 *
 * The registered rail keeps the capability because the background address-pool refill rides it and
 * cannot supply a setup call of its own — the call needs the account's passkey, and a background
 * tick has no user activation to assert inside. An account left uninitialized by a broadcast that
 * never landed would strand that refill, so a user-driven flow on this rail can still initialize.
 */
export function railCarriesAccountSetup(railName: string): boolean {
  return railName === RAIL_REGISTRATION_BROADCAST || railName === RAIL_REGISTERED
}
