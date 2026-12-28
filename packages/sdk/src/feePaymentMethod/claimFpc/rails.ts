/**
 * The ClaimFPC rails this wallet asks for, by name. A flow names the rail it rides, and `railByName` finds it in the
 * config the deployment publishes. A name that the deployment does not offer fails loudly, rather than sending a
 * batch the FPC refuses.
 */

/** What a NameClaim buys: the L2 fees of a sign-up that has not paid yet, whose batch posts the
 *  recovery entries and announces the registration's deposit address. It relays nothing. */
export const RAIL_REGISTRATION = "registration"

/** What a deposit receipt buys: the one batch that requests the sweep of a sign-up's deposit. */
export const RAIL_REGISTRATION_SWEEP = "registrationSweep"

/** Sponsors the product's flows: sends, paylinks, deposits, withdrawals. */
export const RAIL_REGISTERED = "registered"

/** Entered by gift alone: a link creator pays for a voucher from the `registered` allowance, and
 *  whoever holds the link spends it on one batch. */
export const RAIL_VOUCHER = "voucher"

/** Pays for the upgrade of an account of the previous generation: the account update, the refunds
 *  and their claims. */
export const RAIL_MIGRATION = "migration"
