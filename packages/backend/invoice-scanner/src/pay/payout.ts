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

import { createHash, createVerify, randomUUID } from "node:crypto"

import { assertCurrency, assertExactDecimal } from "../store/exactDecimal.js"
import { BridgeError } from "./bridgeApi.js"
import { payoutCommitment, type PayoutDestination } from "./payoutAttestation.js"
import type { PayoutDetails } from "./payoutDetails.js"

/**
 * A rail, chosen by what the invoice printed. Each settles the currency it is denominated in, which
 * is what keeps a payout exact: an FX leg would pay a different figure than the one committed.
 */
export interface PayoutRail {
  /** Bridge's name for the account object, and the key the details go under. */
  accountType: "iban" | "gb"
  currency: string
  paymentRail: string
  /** Bridge's name for the remittance line, or null on a rail that carries none. */
  referenceField: "sepa_reference" | null
  /** Bridge's cap on that line. ACH's own field stops at 10 characters. */
  referenceMaxLen: number
}

export const SEPA: PayoutRail = {
  accountType: "iban",
  currency: "eur",
  paymentRail: "sepa",
  referenceField: "sepa_reference",
  referenceMaxLen: 140,
}

/** Faster Payments carries no remittance line: Bridge's transfer has no field for one. */
export const FASTER_PAYMENTS: PayoutRail = {
  accountType: "gb",
  currency: "gbp",
  paymentRail: "faster_payments",
  referenceField: null,
  referenceMaxLen: 0,
}

/**
 * The rail the printed account belongs to. A UK invoice prints an account number and a sort code
 * and never an IBAN, so refusing the pair is refusing the ordinary British invoice.
 */
export function railFor(details: PayoutDetails): PayoutRail {
  if (details.iban) return SEPA
  if (details.ukAccount) return FASTER_PAYMENTS
  throw new PayoutRefused("invoice names no bank account")
}

/** The destination as the commitment names it, which is the same account by a different shape. */
export function destinationOf(details: PayoutDetails): PayoutDestination {
  if (details.iban) return { iban: details.iban.value }
  if (details.ukAccount) return { ukAccount: details.ukAccount }
  throw new PayoutRefused("invoice names no bank account")
}

/** What a supplier's bank statement will show, whichever rail paid it. */
export function accountLabel(details: PayoutDetails): string {
  if (details.iban) return details.iban.value
  if (details.ukAccount) return `${details.ukAccount.accountNumber}/${details.ukAccount.sortCode}`
  throw new PayoutRefused("invoice names no bank account")
}

/**
 * Bridge's holder-verification verdicts, and `unverified` for a rail it offers no check on: the
 * account then stands on the signed invoice alone, and the page says so.
 */
export type MatchLevel = "match" | "close_match" | "no_match" | "pending" | "error" | "unverified"

export interface ExternalAccountRequest {
  currency: string
  account_type: PayoutRail["accountType"]
  account_owner_name: string
  /** The bank the invoice names, where it does. */
  bank_name?: string
  account_owner_type: "business" | "individual"
  /** A company's name, or a person's two names: Bridge takes one shape or the other. */
  business_name?: string
  first_name?: string
  last_name?: string
  /** `country` is alpha-3; alpha-2 is refused. Bridge wants the BIC only off the SEPA rail. */
  iban?: { account_number: string; country: string; bic?: string }
  /** Faster Payments: eight account digits and a six-digit sort code, unhyphenated. */
  account?: { account_number: string; sort_code: string }
  address: {
    street_line_1: string
    street_line_2?: string
    city: string
    state?: string
    postal_code?: string
    country: string
  }
}

export interface ExternalAccount {
  id: string
  /** False once deactivated in the dashboard; Bridge keeps handing the account back and refuses transfers to it. */
  active?: boolean
  currency?: string
  /** ISO-8601, as Bridge stamps it. Four digits do not identify an account; the stamp orders two that share them. */
  created_at?: string
  account_owner_name?: string
  bank_name?: string
  iban?: { last_4?: string; bic?: string }
  account?: { last_4?: string; sort_code?: string }
  account_verification?: { match_level?: MatchLevel; validated_account_owner_name?: string }
}

/** The one state a transfer is fundable in. Anything else means it is not ours to pay. */
export const AWAITING_FUNDS = "awaiting_funds"

/**
 * Bridge's state for a transfer whose deposit arrived short of what the destination needs.
 *
 * It is not a failure and not a refund: the transfer waits, and Bridge names the exact shortfall in
 * `additional_funding_instructions`, payable only by a further deposit under the same customer.
 */
export const UNDERFUNDED = "underfunded"

export interface Transfer {
  id: string
  state: string
  /** ISO-8601, as Bridge stamps it. The rate the transfer quotes is fixed at this instant. */
  created_at?: string
  /** What Bridge computed it needs deposited, with its buffer, when the destination fixed the amount. */
  source?: { amount?: string; currency?: string; payment_rail?: string }
  source_deposit_instructions?: {
    payment_rail?: string
    amount?: string
    currency?: string
    to_address?: string
    blockchain_memo?: string
  }
  /** Set while `underfunded`: what is still owed, and where the rest has to be sent. */
  additional_funding_instructions?: {
    payment_rail?: string
    amount?: string
    currency?: string
    to_address?: string
    blockchain_memo?: string
  }
  destination?: {
    payment_rail?: string
    currency?: string
    external_account_id?: string
    amount?: string
  }
  receipt?: { exchange_rate?: string }
}

/**
 * A fixed output: the destination names the invoiced amount in the invoice's currency, and Bridge
 * answers with the source amount it needs deposited at its rate. Nothing here states a source
 * amount, so the payee receives the figure the invoice printed.
 */
export interface TransferRequest {
  on_behalf_of: string
  client_reference_id: string
  source: { payment_rail: string; currency: string }
  /**
   * The escrow chooses the funding address when it releases, so no sender can be named up front.
   * Bridge otherwise demands `source.from_address` on a crypto source rail and refuses the create.
   */
  features: { allow_any_from_address: true }
  destination: {
    payment_rail: string
    currency: string
    external_account_id: string
    /** The invoiced figure, in the destination's currency. */
    amount: string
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
  /** By id: the holder check runs after filing, so a fresh account is read again. */
  externalAccount(id: string): Promise<ExternalAccount>
  /** Every account filed under our customer, for the one Bridge says it already holds. */
  externalAccounts(): Promise<ExternalAccount[]>
  /** Brings a deactivated account back; Bridge dedupes on its details, so nothing else files it. */
  reactivateExternalAccount(id: string, idempotencyKey: string): Promise<ExternalAccount>
}

/** Why a payout was refused. Reported as-is: every one of these is actionable by a human. */
export type PayoutRefusal =
  | "invoice names no bank account"
  | "account holder is a person with one name"
  | "invoice currency is not payable on its rail"
  | "account holder could not be verified"
  | "account holder does not match"
  | "transfer is not awaiting funds"
  | "transfer names another account"
  | "transfer is for another amount"
  | "transfer has no deposit address"
  | "transfer was created too long ago to fund"
  | "payout provider has not enabled this rail for the account"
  | "payout provider already holds this account and will not file it twice"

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
  /** A decimal string: the source amount Bridge needs deposited to pay the invoiced figure. */
  amount: string
  /** The figure the payee receives, in the invoice's currency. */
  invoiced: { amount: string; currency: string }
  /** Bridge's rate between the two, where it reported one. */
  exchangeRate?: string
  /** Verified by re-reading the transfer, never taken from the create response alone. */
  toAddress: string
  memo?: string
  /** What the supplier's bank will receive. `account` is an IBAN, or `number/sort code`. */
  payout: {
    externalAccountId: string
    accountName: string
    account: string
    matchLevel: MatchLevel
  }
}

export interface PayoutConfig {
  /** Our own Bridge customer id. The supplier is a third party and has none. */
  customerId: string
  /** The chain and stablecoin the escrow settles in, which is what funds the transfer. */
  source: { chain: string; currency: string }
  /** Accept `close_match` unattended. Off by default: a near miss on a payee name is a human's call. */
  acceptCloseMatch?: boolean
  /** How long to wait for Bridge's holder check to leave `pending` before refusing. */
  holderVerificationWaitMs?: number
  /** Pay while the holder check is still `pending`. Off by default: the name is then unchecked. */
  acceptPending?: boolean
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
  /** The stale transfer this one replaces. Makes the create deliberate rather than a retry. */
  replaces?: string
  config: PayoutConfig
  bridge: BridgeApi
}

/** Same inputs, same key, so a retried payout joins the first one instead of paying twice. */
function idempotencyKey(...parts: string[]): string {
  return createHash("sha256").update(parts.join(" "), "utf8").digest("hex")
}

/**
 * A fresh key for every create. Bridge keeps an idempotency key for 24h and then refuses it
 * outright — "Idempotency Key Retry Deadline Exceeded", a 422 carrying no code — so a key derived
 * from the payout's own inputs is permanently unusable the day after. Nothing downstream reads
 * that error: `onRail` translates `duplicate_external_account` and an unenabled rail, so a dead
 * key is rethrown and the payout ends there.
 *
 * A repeat costs nothing that matters. A transfer is instructions awaiting funds, not money
 * leaving, and paying one invoice twice is what `InvoiceNullifiers` refuses. Bridge dedupes an
 * account by its own data, so a second filing answers `duplicate_external_account` and
 * `heldAccount` adopts the one it holds.
 */
function freshKey(): string {
  return randomUUID()
}

/**
 * How old Bridge says a transfer is, or null when it stamped no creation time.
 *
 * Null is not "fresh": a caller that cannot read the age has to fall back to when this service first
 * recorded the transfer, which is never earlier than Bridge created it.
 */
export function transferAgeSeconds(transfer: Transfer, nowSeconds: number): number | null {
  if (!transfer.created_at) return null
  const created = Date.parse(transfer.created_at)
  if (Number.isNaN(created)) return null
  return nowSeconds - Math.floor(created / 1000)
}

/** A person is filed by first and last name, as the reader named them; a company by its name. */
function ownerShape(
  payout: PayoutDetails,
): Pick<
  ExternalAccountRequest,
  "account_owner_type" | "business_name" | "first_name" | "last_name"
> {
  if (payout.accountOwnerType !== "individual") {
    return { account_owner_type: "business", business_name: payout.accountName }
  }
  const words = payout.accountName.trim().split(/\s+/)
  if (words.length < 2) throw new PayoutRefused("account holder is a person with one name")
  return {
    account_owner_type: "individual",
    first_name: words.slice(0, -1).join(" "),
    last_name: words[words.length - 1]!,
  }
}

function externalAccountFor(payout: PayoutDetails, rail: PayoutRail): ExternalAccountRequest {
  return {
    currency: rail.currency,
    account_type: rail.accountType,
    account_owner_name: payout.accountName,
    ...(payout.bankName ? { bank_name: payout.bankName } : {}),
    ...ownerShape(payout),
    ...(payout.iban
      ? {
          iban: {
            account_number: payout.iban.value,
            country: payout.iban.countryAlpha3,
            ...(payout.bic ? { bic: payout.bic } : {}),
          },
        }
      : {
          account: {
            account_number: payout.ukAccount!.accountNumber,
            // Bridge takes six digits; the invoice prints it hyphenated and the hash keeps that form.
            sort_code: payout.ukAccount!.sortCode.replace(/-/g, ""),
          },
        }),
    address: {
      street_line_1: payout.address.streetLine1,
      ...(payout.address.streetLine2 ? { street_line_2: payout.address.streetLine2 } : {}),
      city: payout.address.city,
      ...(payout.address.state ? { state: payout.address.state } : {}),
      ...(payout.address.postalCode ? { postal_code: payout.address.postalCode } : {}),
      country: payout.address.country,
    },
  }
}

/**
 * Bridge refusing our standing rather than this payment: a rail it has not endorsed the customer
 * for, or an account type it has not switched on. The invoice is fine; the fix is with the provider.
 */
function railNotEnabled(err: unknown): err is BridgeError {
  if (!(err instanceof BridgeError) || err.status < 400 || err.status >= 500) return false
  if (err.code === "endorsement_requirements_not_met") return true
  return Object.values(err.parameters).some((why) => /not enabled/i.test(why))
}

async function onRail<T>(rail: PayoutRail, call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (err) {
    // Bridge dedupes by account data; a later intent for the same supplier carries a new
    // idempotency key and lands here. The account exists; this run holds no id for it.
    if (err instanceof BridgeError && err.code === "duplicate_external_account") {
      throw new PayoutRefused(HELD_ALREADY, `${rail.currency} on ${rail.paymentRail}`)
    }
    if (!railNotEnabled(err)) throw err
    const detail = [`${rail.currency} on ${rail.paymentRail}`]
    const owed = Object.keys(err.requirements)
    if (owed.length) detail.push(`requires ${owed.join(", ")}`)
    for (const [key, why] of Object.entries(err.parameters)) detail.push(`${key}: ${why}`)
    throw new PayoutRefused(
      "payout provider has not enabled this rail for the account",
      detail.join("; "),
    )
  }
}

/** `5.0` and `5.00` are one amount; Bridge writes back fewer decimals than it was sent. */
function sameAmount(a: string | undefined, b: string): boolean {
  if (a === undefined) return false
  const [ai, af = ""] = a.split(".")
  const [bi, bf = ""] = b.split(".")
  const width = Math.max(af.length, bf.length)
  if (!/^\d+$/.test(ai!) || !/^\d+$/.test(bi!)) return false
  return BigInt(ai! + af.padEnd(width, "0")) === BigInt(bi! + bf.padEnd(width, "0"))
}

const levelOf = (account: ExternalAccount): MatchLevel =>
  account.account_verification
    ? account.account_verification.match_level ?? "pending"
    : "unverified"

function assertHolderVerified(
  account: ExternalAccount,
  config: PayoutConfig,
  filed: string,
): MatchLevel {
  const level = levelOf(account)
  if (level === "match") return level
  if (level === "unverified") {
    console.warn(
      `[pay] the provider offers no holder check on this rail; "${filed}" stands on the invoice`,
    )
    return level
  }
  if (level === "close_match" && config.acceptCloseMatch) return level
  if (level === "pending" && config.acceptPending) {
    console.warn(`[pay] paying "${filed}" on a holder check still pending`)
    return level
  }
  const named = account.account_verification?.validated_account_owner_name
  throw new PayoutRefused(
    level === "close_match" || level === "no_match"
      ? "account holder does not match"
      : "account holder could not be verified",
    `${named ? `bank holds "${named}" (${level})` : level}, filed as "${filed}"`,
  )
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The account on file for this payee, verified. Each attempt files under a fresh key, so Bridge
 * answers a repeat with `duplicate_external_account` and the account it already holds is found by
 * searching the list for what the invoice names. The holder check runs after filing, so a fresh
 * account is read again until it leaves `pending` or the wait is up.
 */
async function verifiedAccount(
  request: PayoutRequest,
  rail: PayoutRail,
  filing: ExternalAccountRequest,
): Promise<ExternalAccount> {
  const { bridge, config, details: payout } = request
  let account: ExternalAccount
  // The account the create names may be one Bridge has held since an earlier filing and the
  // dashboard has since deleted, so it is read back once; an id Bridge cannot read is filed again.
  for (let refiled = 0; ; refiled++) {
    try {
      account = await onRail(rail, () => bridge.createExternalAccount(filing, freshKey()))
    } catch (err) {
      if (!(err instanceof PayoutRefused) || err.refusal !== HELD_ALREADY) throw err
      const { account: held, listed, matched } = await heldAccount(bridge, rail, payout, filing)
      // The refusal counts what the search saw and never says whose account it was. Two matches
      // the list describes identically are the one case this cannot settle: it will not pick a
      // bank account on four digits alone.
      if (!held) {
        const tied = matched > 1 ? ", and the list carries nothing to tell them apart" : ""
        throw new PayoutRefused(
          HELD_ALREADY,
          `${err.detail ?? rail.currency}; searched ${listed}, matched ${matched}${tied}`,
        )
      }
      account = held
    }
    try {
      account = await bridge.externalAccount(account.id)
      if (account.active === false) account = await reactivated(bridge, account.id)
      break
    } catch (err) {
      if (!(err instanceof BridgeError) || err.status !== 404) throw err
      if (refiled === 0) continue
      // Bridge answered a fresh filing with an id it cannot read back. The transfer is the
      // arbiter: it refuses a dead account in its own words, so the account the create named is
      // carried forward rather than refused here on a read.
      console.warn(
        `[pay] provider cannot read back the account it filed (${account.id}); carrying on`,
      )
      break
    }
  }
  const waitMs = config.holderVerificationWaitMs ?? 0
  const deadline = Date.now() + waitMs
  while (levelOf(account) === "pending" && Date.now() < deadline) {
    await sleep(Math.min(HOLDER_POLL_MS, waitMs))
    account = await bridge.externalAccount(account.id)
  }
  return account
}

/** A deactivated account is the one Bridge will keep answering for these details, so it is revived. */
async function reactivated(bridge: BridgeApi, id: string): Promise<ExternalAccount> {
  console.warn(`[pay] the provider holds the account deactivated (${id}); reactivating`)
  return bridge.reactivateExternalAccount(id, idempotencyKey("reactivate", id, String(Date.now())))
}

const HOLDER_POLL_MS = 2_000
const HELD_ALREADY = "payout provider already holds this account and will not file it twice"

/** The one account in the list that is this payee's, by the last four the list shows. */
async function heldAccount(
  bridge: BridgeApi,
  rail: PayoutRail,
  payout: PayoutDetails,
  filing: ExternalAccountRequest,
): Promise<{ account: ExternalAccount | null; listed: number; matched: number }> {
  const last4 = (payout.iban?.value ?? payout.ukAccount?.accountNumber ?? "").slice(-4)
  const all = await bridge.externalAccounts()
  const held = all.filter(
    (a) =>
      (a.currency ?? rail.currency).toLowerCase() === rail.currency &&
      (payout.iban ? a.iban?.last_4 === last4 : a.account?.last_4 === last4),
  )
  // A deactivated account is not payable, so it never wins a tie.
  const live = held.filter((a) => a.active !== false)
  let candidates = live.length ? live : held

  // Four digits are not an account. Each field Bridge echoes back narrows them further; a field it
  // omits proves nothing, and one no candidate agrees on is its formatting rather than a payee.
  let separated = false
  for (const { filed, listed } of SEPARATORS) {
    const want = filed(filing)
    if (want === undefined || !candidates.some((a) => listed(a) !== undefined)) continue
    separated = true
    const agree = candidates.filter((a) => sameText(listed(a), want))
    if (agree.length) candidates = agree
  }

  // Same payee, same bank, same digits: one account as far as the invoice can say, and the newest
  // is the filing Bridge has just refused to take again.
  if (candidates.length > 1 && separated) candidates = [newestOf(candidates)]

  return {
    account: candidates.length === 1 ? candidates[0]! : null,
    listed: all.length,
    matched: held.length,
  }
}

/** What Bridge echoes back that can tell two accounts sharing a currency and four digits apart. */
const SEPARATORS: {
  filed: (f: ExternalAccountRequest) => string | undefined
  listed: (a: ExternalAccount) => string | undefined
}[] = [
  { filed: (f) => f.account_owner_name, listed: (a) => a.account_owner_name },
  { filed: (f) => f.bank_name, listed: (a) => a.bank_name },
  { filed: (f) => f.iban?.bic, listed: (a) => a.iban?.bic },
  { filed: (f) => f.account?.sort_code, listed: (a) => a.account?.sort_code },
]

const sameText = (a: string | undefined, b: string): boolean =>
  a !== undefined && a.trim().toLowerCase() === b.trim().toLowerCase()

/** An unstamped account never displaces a stamped one. */
const newestOf = (accounts: ExternalAccount[]): ExternalAccount =>
  accounts.reduce((newest, a) => ((a.created_at ?? "") > (newest.created_at ?? "") ? a : newest))

/**
 * Turn a verified reply into an address the escrow can pay. Creates nothing on chain and moves no
 * money: the caller decides whether to fund the address this returns.
 */
export async function preparePayout(request: PayoutRequest): Promise<DepositInstruction> {
  const { bridge, config, details: payout, intentId } = request

  const rail = railFor(payout)
  const destination = destinationOf(payout)
  const account_label = accountLabel(payout)

  const amount = assertExactDecimal(request.amount, "payout amount")
  const currency = assertCurrency(request.currency, "payout currency")
  // FX would settle a different figure than the one committed, and exactness is the whole design.
  if (currency.toLowerCase() !== rail.currency) {
    throw new PayoutRefused(
      "invoice currency is not payable on its rail",
      `${currency} on ${rail.paymentRail}`,
    )
  }

  const account = await verifiedAccount(request, rail, externalAccountFor(payout, rail))
  const matchLevel = assertHolderVerified(account, config, payout.accountName)

  const transferBody = (): TransferRequest => ({
    on_behalf_of: config.customerId,
    // Our own binding of this intent to this account, which Bridge stores and signs back in the
    // webhook. It is what makes "paying this address pays that IBAN" provable rather than asserted.
    client_reference_id: payoutCommitment(intentId, destination),
    source: { payment_rail: config.source.chain, currency: config.source.currency },
    features: { allow_any_from_address: true },
    destination: {
      payment_rail: rail.paymentRail,
      currency: rail.currency,
      external_account_id: account.id,
      amount,
      // The remittance line the supplier reconciles against, which is their own reference.
      ...(request.reference && rail.referenceField
        ? { [rail.referenceField]: request.reference.slice(0, rail.referenceMaxLen) }
        : {}),
    },
  })
  const key = freshKey()
  let created: Transfer
  try {
    created = await onRail(rail, () => bridge.createTransfer(transferBody(), key))
  } catch (err) {
    // The read-back said active, the transfer says otherwise: revive it and ask once more.
    if (!(err instanceof BridgeError) || err.code !== "deactivated_external_account") throw err
    await reactivated(bridge, account.id)
    created = await onRail(rail, () => bridge.createTransfer(transferBody(), freshKey()))
  }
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
  // The payee's side is what the invoice fixed; the source side is Bridge's to compute.
  const paid = confirmed.destination
  if (
    (paid?.amount !== undefined && !sameAmount(paid.amount, amount)) ||
    (paid?.currency ?? rail.currency).toLowerCase() !== rail.currency
  ) {
    throw new PayoutRefused(
      "transfer is for another amount",
      `${paid?.amount ?? "?"} ${paid?.currency ?? "?"}`,
    )
  }
  const fund = deposit.amount ?? confirmed.source?.amount
  const fundCurrency = deposit.currency ?? confirmed.source?.currency
  if (!fund || fundCurrency !== config.source.currency) {
    throw new PayoutRefused(
      "transfer is for another amount",
      `funded with ${fund ?? "?"} ${fundCurrency ?? "?"}`,
    )
  }
  if (!deposit.to_address) throw new PayoutRefused("transfer has no deposit address")

  return {
    transferId: confirmed.id,
    chain: deposit.payment_rail ?? config.source.chain,
    currency: config.source.currency,
    amount: fund,
    invoiced: { amount, currency: rail.currency.toUpperCase() },
    ...(confirmed.receipt?.exchange_rate ? { exchangeRate: confirmed.receipt.exchange_rate } : {}),
    toAddress: deposit.to_address,
    ...(deposit.blockchain_memo ? { memo: deposit.blockchain_memo } : {}),
    payout: {
      externalAccountId: account.id,
      accountName: payout.accountName,
      account: account_label,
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
  return webhookRefusal(args) === null
}

/** Why a delivery does not verify, or null when it does. Said to the log, never to the sender. */
export function webhookRefusal(args: {
  rawBody: string
  header: string | undefined
  publicKey: string
  nowSeconds: number
}): string | null {
  if (!args.header) return "no signature header"
  const parts = (args.header ?? "").split(",").reduce<Record<string, string>>((acc, part) => {
    const [key, ...rest] = part.trim().split("=")
    if (key) acc[key] = rest.join("=")
    return acc
  }, {})
  const stamp = parts.t
  const signature = parts.v0
  if (!stamp || !signature || !Number.isFinite(Number(stamp))) return "malformed signature header"
  // Bridge stamps milliseconds; the age check is in seconds either way.
  const seconds = Number(stamp) > 1e11 ? Number(stamp) / 1000 : Number(stamp)
  const skew = Math.round(args.nowSeconds - seconds)
  if (Math.abs(skew) > WEBHOOK_MAX_AGE_SECONDS) {
    return `stamped ${Math.abs(skew)}s ${
      skew > 0 ? "ago" : "ahead"
    }, outside the ${WEBHOOK_MAX_AGE_SECONDS}s window`
  }

  const mismatch = "signature does not verify under the configured key"
  try {
    const ok = createVerify("RSA-SHA256")
      .update(webhookDigest(webhookPreimage(stamp, args.rawBody)))
      .verify(args.publicKey, Buffer.from(signature, "base64"))
    return ok ? null : mismatch
  } catch {
    return mismatch
  }
}
