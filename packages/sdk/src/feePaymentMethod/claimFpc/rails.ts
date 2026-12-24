/**
 * The ClaimFPC rails this wallet asks for, by name. A flow names the rail it rides, and `railByName` finds it in the
 * config the deployment publishes. A name that the deployment does not offer fails loudly, rather than sending a
 * batch the FPC refuses.
 */

/** What a NameClaim buys: the sign-up's batches, which post the recovery entries, announce the
 *  registration's deposit address and request its sweep. */
export const RAIL_REGISTRATION = "registration"

/** Sponsors the product's flows: sends, paylinks, deposits, withdrawals. */
export const RAIL_REGISTERED = "registered"

/** Entered by gift alone: a link creator pays for a voucher from the `registered` allowance, and
 *  whoever holds the link spends it on one batch. */
export const RAIL_VOUCHER = "voucher"

/** Pays for the upgrade of an account of the previous generation: the account update, the refunds
 *  and their claims. */
export const RAIL_MIGRATION = "migration"
