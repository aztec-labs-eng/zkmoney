/**
 * Paying a supplier's bank account instead of their wallet, through Bridge.
 *
 * The supplier never becomes a Bridge customer. We are the customer; their IBAN is an **external
 * account** filed under us, and the payout is a **transfer** to it. That is the third-party payout
 * shape, and it is the reason this can be offered to a supplier who has heard of none of this: they
 * reply to an email and money arrives in their bank.
 *
 * ## Nothing here decides who gets paid
 *
 * The account number, the holder name and the address all arrive inside the body a DKIM signature
 * covers, so the payee's own domain asserts them - the same key that releases the escrow. This
 * module never reads a payout instruction from anywhere else, and there is deliberately no endpoint
 * that takes one: an IBAN this service could be told is an IBAN this service could be tricked into.
 *
 * ## Two independent checks on the account
 *
 * The signature says the payee's domain asked for this account. It does not say the account exists
 * or belongs to them, and a domain can be wrong about its own remittance details. So Bridge's
 * holder verification has to agree: `match` proceeds, `close_match` is a human decision, anything
 * else stops. One check is the payee's word, the other is the banking system's.
 *
 * ## The deposit address is verified, not trusted
 *
 * `POST /transfers` answers with the address to send stablecoin to. That address is where the money
 * goes, so it is re-read from Bridge by transfer id before anything moves, and the re-read has to
 * agree about the amount, the currency and which external account is being paid. A response body is
 * one network hop; a confirmed read is two that agree.
 */

import { createHash, createVerify } from "node:crypto"

import { assertCurrency, assertExactDecimal } from "../store/exactDecimal.js"
import { payoutCommitment } from "./payoutAttestation.js"
import type { PayoutDetails } from "./payoutDetails.js"

/** The rail. SEPA settles the currency it is denominated in, which is what keeps a payout exact. */
export const PAYOUT_RAIL = "sepa"
export const PAYOUT_CURRENCY = "eur"

/** Bridge's cap on the remittance line this rail carries. ACH's own field stops at 10 characters. */
export const SEPA_REFERENCE_MAX_LEN = 140

/** Bridge's holder-verification verdicts. Only the first is unattended. */
export type MatchLevel = "match" | "close_match" | "no_match" | "pending" | "error"

export interface ExternalAccountRequest {
  currency: typeof PAYOUT_CURRENCY
  account_type: "iban"
  account_owner_name: string
  account_owner_type: "business"
  business_name: string
  /** `country` is alpha-3; alpha-2 is refused. Bridge wants the BIC only off the SEPA rail. */
  iban: { account_number: string; country: string; bic?: string }
  address: {
    street_line_1: string
    street_line_2?: string
    city: string
    state?: string
    postal_code: string
    country: string
  }
}

export interface ExternalAccount {
  id: string
  account_verification?: { match_level?: MatchLevel; validated_account_owner_name?: string }
}

/** The one state a transfer is fundable in. Anything else means it is not ours to pay. */
export const AWAITING_FUNDS = "awaiting_funds"

export interface Transfer {
  id: string
  state: string
  source_deposit_instructions?: {
    payment_rail?: string
    amount?: string
    currency?: string
    to_address?: string
    blockchain_memo?: string
  }
  destination?: { payment_rail?: string; currency?: string; external_account_id?: string }
}

export interface TransferRequest {
  on_behalf_of: string
  amount: string
  client_reference_id: string
  source: { payment_rail: string; currency: string }
  /**
   * The escrow chooses the funding address when it releases, so no sender can be named up front.
   * Bridge otherwise demands `source.from_address` on a crypto source rail and refuses the create.
   */
  features: { allow_any_from_address: true }
  destination: {
    payment_rail: typeof PAYOUT_RAIL
    currency: typeof PAYOUT_CURRENCY
    external_account_id: string
    /** The remittance line, under the name this rail gives it. ACH calls it `ach_reference`. */
    sepa_reference?: string
  }
}

/** Bridge, as this module needs it. The network lives behind this, so the checks above are testable. */
export interface BridgeApi {
  createExternalAccount(
    body: ExternalAccountRequest,
    idempotencyKey: string,
  ): Promise<ExternalAccount>
  createTransfer(body: TransferRequest, idempotencyKey: string): Promise<Transfer>
  /** By id, from Bridge. What confirms a deposit address rather than repeating it back. */
  transfer(id: string): Promise<Transfer>
}

/** Why a payout was refused. Reported as-is: every one of these is actionable by a human. */
export type PayoutRefusal =
  | "invoice names no bank account"
  | "invoice currency is not payable over SEPA"
  | "account holder could not be verified"
  | "account holder does not match"
  | "transfer is not awaiting funds"
  | "transfer names another account"
  | "transfer is for another amount"
  | "transfer has no deposit address"

export class PayoutRefused extends Error {
  constructor(readonly refusal: PayoutRefusal, readonly detail?: string) {
    super(detail ? `${refusal}: ${detail}` : refusal)
    this.name = "PayoutRefused"
  }
}

/** Where the escrow's funds must land for the supplier's bank to be paid. */
export interface DepositInstruction {
  transferId: string
  /** The chain Bridge expects the stablecoin on. */
  chain: string
  currency: string
  /** A decimal string, the amount Bridge converts. */
  amount: string
  /** Verified by re-reading the transfer, never taken from the create response alone. */
  toAddress: string
  memo?: string
  /** What the supplier's bank will receive. */
  payout: { externalAccountId: string; accountName: string; iban: string; matchLevel: MatchLevel }
}

export interface PayoutConfig {
  /** Our own Bridge customer id. The supplier is a third party and has none. */
  customerId: string
  /** The chain and stablecoin the escrow settles in, which is what funds the transfer. */
  source: { chain: string; currency: string }
  /** Accept `close_match` unattended. Off by default: a near miss on a payee name is a human's call. */
  acceptCloseMatch?: boolean
}

export interface PayoutRequest {
  /** The intent this settles. Bound into the reference Bridge signs back. */
  intentId: string
  /** Where the money goes: the invoice's own remittance block, completed from the supplier record. */
  details: PayoutDetails
  /** The committed invoiced total. The payout is refused unless the transfer is for exactly this. */
  amount: string
  currency: string
  /** Rides on the SEPA remittance line so the supplier can reconcile it. */
  reference: string | null
  config: PayoutConfig
  bridge: BridgeApi
}

/** Same inputs, same key, so a retried payout joins the first one instead of paying twice. */
function idempotencyKey(...parts: string[]): string {
  return createHash("sha256").update(parts.join(" "), "utf8").digest("hex")
}

function externalAccountFor(payout: PayoutDetails): ExternalAccountRequest {
  return {
    currency: PAYOUT_CURRENCY,
    account_type: "iban",
    account_owner_name: payout.accountName,
    // A domain that DKIM-signs its own invoices is a business; the gate excludes freemail, so the
    // individual shape - which needs a first and last name this service would have to guess at -
    // is unreachable from here.
    account_owner_type: "business",
    business_name: payout.accountName,
    iban: { account_number: payout.iban.value, country: payout.iban.countryAlpha3 },
    address: {
      street_line_1: payout.address.streetLine1,
      ...(payout.address.streetLine2 ? { street_line_2: payout.address.streetLine2 } : {}),
      city: payout.address.city,
      ...(payout.address.state ? { state: payout.address.state } : {}),
      postal_code: payout.address.postalCode,
      country: payout.address.country,
    },
  }
}

function assertHolderVerified(account: ExternalAccount, config: PayoutConfig): MatchLevel {
  const level = account.account_verification?.match_level ?? "pending"
  if (level === "match") return level
  if (level === "close_match" && config.acceptCloseMatch) return level
  const named = account.account_verification?.validated_account_owner_name
  throw new PayoutRefused(
    level === "close_match" || level === "no_match"
      ? "account holder does not match"
      : "account holder could not be verified",
    named ? `bank holds "${named}" (${level})` : level,
  )
}

/**
 * Turn a verified reply into an address the escrow can pay. Creates nothing on chain and moves no
 * money: the caller decides whether to fund the address this returns.
 */
export async function preparePayout(request: PayoutRequest): Promise<DepositInstruction> {
  const { bridge, config, details: payout, intentId } = request

  const amount = assertExactDecimal(request.amount, "payout amount")
  const currency = assertCurrency(request.currency, "payout currency")
  // FX would settle a different figure than the one committed, and exactness is the whole design.
  if (currency.toLowerCase() !== PAYOUT_CURRENCY) {
    throw new PayoutRefused("invoice currency is not payable over SEPA", currency)
  }

  const account = await bridge.createExternalAccount(
    externalAccountFor(payout),
    idempotencyKey("external-account", intentId, payout.iban.value),
  )
  const matchLevel = assertHolderVerified(account, config)

  const created = await bridge.createTransfer(
    {
      on_behalf_of: config.customerId,
      amount,
      // Our own binding of this intent to this account, which Bridge stores and signs back in the
      // webhook. It is what makes "paying this address pays that IBAN" provable rather than asserted.
      client_reference_id: payoutCommitment(intentId, { iban: payout.iban.value }),
      source: { payment_rail: config.source.chain, currency: config.source.currency },
      features: { allow_any_from_address: true },
      destination: {
        payment_rail: PAYOUT_RAIL,
        currency: PAYOUT_CURRENCY,
        external_account_id: account.id,
        // The remittance line the supplier reconciles against, which is their own reference.
        ...(request.reference
          ? { sepa_reference: request.reference.slice(0, SEPA_REFERENCE_MAX_LEN) }
          : {}),
      },
    },
    idempotencyKey("transfer", intentId, account.id, amount),
  )

  // The address the escrow will pay, read back from Bridge rather than believed from the response.
  const confirmed = await bridge.transfer(created.id)
  const deposit = confirmed.source_deposit_instructions ?? {}

  if (confirmed.state !== AWAITING_FUNDS) {
    throw new PayoutRefused("transfer is not awaiting funds", confirmed.state)
  }
  if (confirmed.destination?.external_account_id !== account.id) {
    throw new PayoutRefused(
      "transfer names another account",
      confirmed.destination?.external_account_id,
    )
  }
  if (deposit.amount !== amount || deposit.currency !== config.source.currency) {
    throw new PayoutRefused(
      "transfer is for another amount",
      `${deposit.amount ?? "?"} ${deposit.currency ?? "?"}`,
    )
  }
  if (!deposit.to_address) throw new PayoutRefused("transfer has no deposit address")

  return {
    transferId: confirmed.id,
    chain: deposit.payment_rail ?? config.source.chain,
    currency: config.source.currency,
    amount,
    toAddress: deposit.to_address,
    ...(deposit.blockchain_memo ? { memo: deposit.blockchain_memo } : {}),
    payout: {
      externalAccountId: account.id,
      accountName: payout.accountName,
      iban: payout.iban.value,
      matchLevel,
    },
  }
}

/** How long a webhook may sit before it is a replay rather than a delivery. */
export const WEBHOOK_MAX_AGE_SECONDS = 600

/** Bridge's signature header, `t=<ms>,v0=<base64>`. */
export const WEBHOOK_SIGNATURE_HEADER = "x-webhook-signature"

/**
 * What Bridge's signature actually covers.
 *
 * Bridge hashes `"{timestamp}.{body}"` and then signs that 32-byte digest as if it were the
 * message, so SHA-256 runs twice and this is the RSA-SHA256 preimage. Feeding the joined string
 * straight to an RSA-SHA256 verifier fails against every real delivery.
 */
export function webhookDigest(signed: string): Buffer {
  return createHash("sha256").update(signed, "utf8").digest()
}

/** The bytes Bridge hashes, and the circuit's `WebhookWitness.signed`. */
export const webhookPreimage = (stamp: string, rawBody: string): string => `${stamp}.${rawBody}`

/**
 * True only for a signature this webhook's public key made over these exact bytes, recently. The
 * raw body is required, not a re-serialised object: re-encoding JSON changes the bytes that were
 * signed and turns every webhook into a forgery.
 */
export function verifyWebhook(args: {
  rawBody: string
  header: string | undefined
  publicKey: string
  nowSeconds: number
}): boolean {
  const parts = (args.header ?? "").split(",").reduce<Record<string, string>>((acc, part) => {
    const [key, ...rest] = part.trim().split("=")
    if (key) acc[key] = rest.join("=")
    return acc
  }, {})
  const stamp = parts.t
  const signature = parts.v0
  if (!stamp || !signature || !Number.isFinite(Number(stamp))) return false
  // Bridge stamps milliseconds; the age check is in seconds either way.
  const seconds = Number(stamp) > 1e11 ? Number(stamp) / 1000 : Number(stamp)
  if (Math.abs(args.nowSeconds - seconds) > WEBHOOK_MAX_AGE_SECONDS) return false

  try {
    return createVerify("RSA-SHA256")
      .update(webhookDigest(webhookPreimage(stamp, args.rawBody)))
      .verify(args.publicKey, Buffer.from(signature, "base64"))
  } catch {
    return false
  }
}
