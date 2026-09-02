/**
 * The ClaimFPC rails this wallet declares, by name.
 *
 * A rail is one sponsorship offer of the deployed FPC: a gate that admits users, a policy bounding
 * what their batches may carry, and an allowance. The deployment publishes its rails in the
 * ClaimFPC record's manifest; a flow names the one it rides and `railByName` resolves the id. A
 * name this deployment does not offer fails loudly rather than sending a batch the FPC refuses.
 */

/** Sponsors the registration SIPA broadcast and nothing else, once, with no refill. */
export const RAIL_REGISTRATION_BROADCAST = "registration-broadcast"

/** Sponsors the product's flows: sends, paylinks, deposits, withdrawals. */
export const RAIL_SPONSORED = "sponsored"
