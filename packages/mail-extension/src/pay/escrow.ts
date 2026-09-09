import type { PaymentIntent } from "./types"

/** Escrow terms the payer chooses. Token units here, unlike the invoice-currency commitment. */
export type EscrowRequest = {
  /** Aztec address of the token the escrow is denominated in. */
  token: string
  /**
   * Token units to lock. Not the invoiced amount: settlement is an exact-output swap, so this is
   * the invoiced amount converted plus the payer's slippage buffer.
   */
  amount: bigint
  /** Unix seconds. Before this only the grace refund can spend. */
  fromClaimable: bigint
  /** Unix seconds. After this only the post-claim refund can spend. */
  untilClaimable: bigint
}

/**
 * Mirror of `PaylinkParams` from `@obsidion/sdk`. The real integration imports that type instead:
 * this shape exists only so callers can be written against the handle today.
 *
 * These fields, not the commitment, are what locate the escrow. An address is derived from
 * `secret` plus `taggingPublicKey`, so a claim link carrying only a commitment reaches nothing.
 */
export type EscrowHandle = {
  secret: string
  initHash: string
  txHash: string
  taggingPublicKey: string
  commitment: string
  amount: bigint
}

/**
 * STUB. Always throws.
 *
 * A real implementation calls `PaylinkService.createPaylinkContract(args, paylinkType)` from
 * `@obsidion/sdk`, passing `hash` = the invoice commitment, `vkey_hash` = the DKIM claim circuit's
 * verifying-key hash, `registry_address` = the DKIM key registry, plus `token`, `amount`,
 * `from_claimable`, `until_claimable` and the wallet's `masterSecret`. Its returned `PaylinkParams`
 * is the `EscrowHandle` above, and `PaylinkService.generatePaymentLink` turns that into the URL
 * the payee actually needs.
 *
 * `createSponsoredPaylink` is the gasless rail and the one a browser extension wants, but it
 * derives the commitment itself from an email address, so it cannot carry an invoice commitment
 * until it takes one directly.
 *
 * Four things have to exist before that call is real, none of them in this package:
 * a paylink flavor whose `claim` verifies DKIM public inputs rather than the zkJWT tuple, a DKIM
 * key registry to stand where `OidcKeyRegistry` stands, the circuit whose vkey hash the note binds,
 * and a wallet session in the extension. DESIGN.md has the detail.
 */
export async function createInvoiceEscrow(
  _intent: PaymentIntent,
  _request: EscrowRequest,
): Promise<EscrowHandle> {
  throw new Error(
    "createInvoiceEscrow is a stub: no DKIM paylink flavor, key registry or circuit exists yet",
  )
}
