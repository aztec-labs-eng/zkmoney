/**
 * Bridge's signed webhook in the browser, and the payout the circuit reads out of it.
 *
 * `payoutAttest` proves over exactly the bytes Bridge signed: `"{timestamp}.{body}"`, where the body
 * is a transfer event carrying our own `client_reference_id` beside the deposit address that funds
 * it. Those bytes arrive as an HTTP POST, and an extension has no URL, so `packages/backend/due-sink`
 * catches the delivery and serves it back by transfer id. This polls it, verifies the signature
 * here, and reads the two values the circuit reads.
 *
 * The sink is not trusted and does not have to be. It stores blobs; every one is refused unless
 * Bridge's key signs it, against a PEM that ships with the extension rather than one the sink offers.
 *
 * ## The signature
 *
 * Bridge hashes the preimage and signs the 32-byte digest as if it were the message, so SHA-256
 * runs twice: RSASSA-PKCS1-v1_5 over SHA-256(SHA-256(preimage)). The inner digest is computed here
 * and handed to WebCrypto, which runs the outer one. A verifier that hashes once refuses every real
 * delivery. The header's timestamp is not held against a clock: that check protects an HTTP
 * endpoint from replay, and the commitment already binds a single-use intent.
 *
 * ## Why the fields are scanned rather than parsed
 *
 * The circuit has no JSON parser. It requires `"client_reference_id":`, `"to_address":` and
 * `"destination":` to occur exactly once each in the signed bytes and reads the value after each,
 * so a body naming two addresses is refused rather than half-read. The destination is a flat
 * object, `{` to the first `}` with no `{` between, and its `"amount":` and `"currency":` are the
 * first such keys inside it: both occur at the top of the event too, and only the ones under the
 * destination are the payee's. The deposit address and what to send are read the same way, out of
 * `source_deposit_instructions`. Parsing here would accept bodies the circuit rejects, and the two
 * would disagree about what is provable.
 *
 * This is the browser's copy of that rule. `packages/contracts/circuits/payoutAttest/src/main.nr`
 * proves it and `packages/backend/invoice-scanner/src/pay/payoutAttestation.ts` runs it in Node;
 * `bridgeWebhook.test.ts` holds this copy against the public inputs of a real proof.
 */

import { decodeBase64 } from "@obsidion/mail-core"

import { FIELD_MODULUS, fieldToHex, hashFields, packStringBound, tag } from "./fields"
import { packCurrency } from "./money"

/** Bounds pinned to the circuit. Widening one moves every commitment under it. */
export const IBAN_MAX_LEN = 34
export const ADDRESS_MAX_LEN = 66
export const INTENT_ID_MAX_LEN = 64
/** `payoutAttest::SIGNED_MAX_LEN`: the whole `"{timestamp}.{body}"` preimage. */
export const SIGNED_MAX_LEN = 2048
/** `payoutAttest::REFERENCE_LEN`: `0x` and 32 bytes of hex, the only reference shape accepted. */
export const REFERENCE_LEN = 66
/** `payoutAttest::AMOUNT_MAX_LEN` and `CURRENCY_LEN`: a destination amount and its code. */
export const AMOUNT_MAX_LEN = 20
export const CURRENCY_LEN = 3
/** `payoutAttest::SOURCE_PLACES`, `SOURCE_CURRENCY_MAX_LEN` and `RAIL_MAX_LEN`. */
export const SOURCE_PLACES = 18
export const SOURCE_CURRENCY_MAX_LEN = 8
export const RAIL_MAX_LEN = 24
/** `webhook::OBJECT_MAX_LEN`: widest flat object a member is read out of, `{` to `}`. */
export const OBJECT_MAX_LEN = 512

/** `invoice_destination::UK_ACCOUNT_LEN` and `UK_SORT_LEN`. */
const UK_ACCOUNT_LEN = 8
const UK_SORT_LEN = 8

/** `webhook::MAX_GAP`: whitespace the scan steps over between a key's colon and its value. */
const MAX_GAP = 8

const TAG_IBAN = tag("eip/iban")
const TAG_UK = tag("eip/uk")
const TAG_PAYOUT = tag("eip/payout")
const TAG_ADDRESS = tag("eip/deposit")

/** The keys the circuit scans for. Each must occur exactly once in the signed bytes. */
const REFERENCE_KEY = '"client_reference_id":'
const ADDRESS_KEY = '"to_address":'
const DESTINATION_KEY = '"destination":'
/** Members of the destination object, read as the first occurrence inside it. */
const AMOUNT_KEY = '"amount":'
const CURRENCY_KEY = '"currency":'
/** The funding side: a flat object whose members say where and what to send. */
const DEPOSIT_KEY = '"source_deposit_instructions":'
const RAIL_KEY = '"payment_rail":'

export type UkAccount = { accountNumber: string; sortCode: string }

/** A destination as the commitment names it. One member per rail. */
export type PayoutDestination = { iban: string } | { ukAccount: UkAccount }

/** The event as the sink hands it back: the bytes, and the `X-Webhook-Signature` header. */
export type SignedBridgeWebhook = {
  /** Exactly the bytes received. Re-serialising a parsed body changes what was signed. */
  rawBody: string
  /** `t=<ms>,v0=<base64>`, or null when the request carried none. */
  signature: string | null
}

/** What the reader establishes before proving. `bridge_key_hash` is read off the proof itself. */
export type BridgePayoutPublicInputs = {
  /** The destination hash the commitment was minted over. Equal to the invoice proof's. */
  ibanHash: bigint
  /** Lowercased, as the circuit publishes it. The escrow pins its recipient to this. */
  depositAddress: string
  depositAddressHash: bigint
  /** Recomputed from the intent and the account, and found in the signed reference. */
  commitment: bigint
  /** What the payee receives, off the `destination` object: minor units at two places. */
  destinationMinor: bigint
  /** Its ISO-4217 code, upper case. One of the three the leaves read. */
  destinationCurrency: string
  /** What to send, off `source_deposit_instructions`: base units at `SOURCE_PLACES`. */
  sourceAmount: bigint
  /** Its currency and rail, lowercased. */
  sourceCurrency: string
  sourceRail: string
}

export type BridgePayoutWitness = {
  publicInputs: BridgePayoutPublicInputs
  intentId: string
  /** What RSA covered: the preimage, and the signature bytes. */
  signed: { preimage: string; signature: Uint8Array }
  publicKeyPem: string
}

export interface VerifiedBridgeTransfer {
  id: string
  state: string
  createdAt: number
  deposit: { toAddress: string; amount: string; currency: string; chain: string }
}

/** Transfer metadata from the verified delivery; funding figures use the circuit's reading. */
export function bridgeTransfer(witness: BridgePayoutWitness): VerifiedBridgeTransfer {
  const body = witness.signed.preimage.slice(witness.signed.preimage.indexOf(".") + 1)
  const transfer = JSON.parse(body)?.event_object
  const createdAt = typeof transfer?.created_at === "string" ? Date.parse(transfer.created_at) : NaN
  if (typeof transfer?.id !== "string" || !transfer.id || typeof transfer.state !== "string")
    throw new Error("Bridge's signed delivery does not identify the transfer")
  if (!Number.isSafeInteger(createdAt) || createdAt <= 0)
    throw new Error("Bridge's signed delivery has no valid transfer creation time")
  const { depositAddress, sourceAmount, sourceCurrency, sourceRail } = witness.publicInputs
  const scale = 10n ** BigInt(SOURCE_PLACES)
  const fraction = (sourceAmount % scale).toString().padStart(SOURCE_PLACES, "0").replace(/0+$/, "")
  return {
    id: transfer.id,
    state: transfer.state,
    createdAt,
    deposit: {
      toAddress: depositAddress,
      amount: `${sourceAmount / scale}${fraction ? `.${fraction}` : ""}`,
      currency: sourceCurrency,
      chain: sourceRail,
    },
  }
}

export type BridgeRefusal =
  | "webhook signature did not verify"
  | "webhook is over the provable length"
  | "webhook carries no reference"
  | "webhook carries more than one reference"
  | "webhook carries no deposit address"
  | "webhook carries more than one deposit address"
  | "webhook value is not a JSON string"
  | "webhook reference is not a field"
  | "webhook reference does not bind this invoice to this account"
  | "webhook carries no destination"
  | "webhook carries more than one destination"
  | "webhook destination is not a flat object"
  | "webhook destination names no amount"
  | "webhook destination names no currency"
  | "webhook amount is not a decimal"
  | "webhook currency is not one the leaves read"
  | "webhook carries no deposit instructions"
  | "webhook carries more than one set of deposit instructions"
  | "webhook deposit instructions are not a flat object"
  | "webhook deposit address is not in the deposit instructions"
  | "webhook deposit instructions name no amount"
  | "webhook deposit instructions name no currency"
  | "webhook deposit instructions name no payment rail"

export class BridgeRefused extends Error {
  constructor(readonly refusal: BridgeRefusal, readonly detail?: string) {
    super(detail ? `${refusal}: ${detail}` : refusal)
    this.name = "BridgeRefused"
  }
}

export function ibanHash(iban: string): bigint {
  return hashFields([TAG_IBAN, ...packStringBound(iban, IBAN_MAX_LEN)])
}

/** Its own tag, so a UK pair can never be read as an IBAN. The lengths are hashed in regardless. */
export function ukAccountHash(account: UkAccount): bigint {
  return hashFields([
    TAG_UK,
    ...packStringBound(account.accountNumber, UK_ACCOUNT_LEN),
    ...packStringBound(account.sortCode, UK_SORT_LEN),
  ])
}

/** The one hash rule, whichever rail names the account. */
export function payoutDestinationHash(destination: PayoutDestination): bigint {
  return "iban" in destination ? ibanHash(destination.iban) : ukAccountHash(destination.ukAccount)
}

/**
 * The reference a transfer is created with, and therefore the one Bridge signs back. Binding the
 * intent as well as the account is what stops a transfer created for one invoice standing in for
 * another to the same supplier.
 */
export function payoutCommitment(intentId: string, destination: PayoutDestination): bigint {
  return hashFields([
    TAG_PAYOUT,
    ...packStringBound(intentId, INTENT_ID_MAX_LEN),
    payoutDestinationHash(destination),
  ])
}

export function depositAddressHash(address: string): bigint {
  return hashFields([TAG_ADDRESS, ...packStringBound(address.toLowerCase(), ADDRESS_MAX_LEN)])
}

/** The bytes Bridge hashes, and the circuit's `WebhookWitness.signed`. */
export const webhookPreimage = (stamp: string, rawBody: string): string => `${stamp}.${rawBody}`

/** The inner SHA-256. RSA covers the outer one, which WebCrypto runs. */
export async function webhookDigest(preimage: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(preimage)))
}

/** `t=<ms>,v0=<base64>`. Null for anything else, which is not a signature and not a forgery either. */
export function parseSignatureHeader(
  header: string | null | undefined,
): { stamp: string; signature: Uint8Array } | null {
  if (!header) return null
  const parts: Record<string, string> = {}
  for (const part of header.split(",")) {
    const at = part.indexOf("=")
    if (at > 0) parts[part.slice(0, at).trim()] = part.slice(at + 1).trim()
  }
  const stamp = parts.t
  const v0 = parts.v0
  if (!stamp || !v0 || !/^[0-9]+$/.test(stamp)) return null
  const signature = decodeBase64(v0)
  if (signature === null || signature.length === 0) return null
  return { stamp, signature }
}

/** True only for a signature this key made over these exact bytes, under the double digest. */
export async function verifyBridgeWebhook(args: {
  rawBody: string
  signature: string | null | undefined
  publicKeyPem: string
}): Promise<boolean> {
  const parsed = parseSignatureHeader(args.signature)
  if (parsed === null) return false
  const der = spki(args.publicKeyPem)
  try {
    const key = await crypto.subtle.importKey(
      "spki",
      der,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    )
    return await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      parsed.signature,
      await webhookDigest(webhookPreimage(parsed.stamp, args.rawBody)),
    )
  } catch {
    return false
  }
}

/**
 * The circuit's constraint set, on bytes Bridge signed. It decides what is provable, never what is
 * paid: the amount and currency come back as the circuit publishes them, and holding them to the
 * invoice is the join's.
 */
export async function readBridgeWebhook(args: {
  webhook: SignedBridgeWebhook
  /** PEM Bridge signs with. Shipped, not taken from the delivery. */
  publicKeyPem: string
  /** The intent this transfer was created for. Bound into the reference Bridge signed back. */
  intentId: string
  /** The account the invoice named. Compared to what the reference opens to; never taken from it. */
  destination: PayoutDestination
}): Promise<BridgePayoutWitness> {
  const parsed = parseSignatureHeader(args.webhook.signature)
  if (parsed === null) throw new BridgeRefused("webhook signature did not verify", "no t=,v0=")

  const preimage = webhookPreimage(parsed.stamp, args.webhook.rawBody)
  const bytes = utf8(preimage).length
  if (bytes > SIGNED_MAX_LEN) {
    throw new BridgeRefused("webhook is over the provable length", `${bytes} bytes`)
  }

  const verified = await verifyBridgeWebhook({
    rawBody: args.webhook.rawBody,
    signature: args.webhook.signature,
    publicKeyPem: args.publicKeyPem,
  })
  if (!verified) throw new BridgeRefused("webhook signature did not verify")

  const { reference, address, ...read } = readBridgeFields(preimage)
  const commitment = payoutCommitment(args.intentId, args.destination)
  if (reference !== commitment) {
    throw new BridgeRefused(
      "webhook reference does not bind this invoice to this account",
      fieldToHex(reference),
    )
  }

  return {
    publicInputs: {
      ibanHash: payoutDestinationHash(args.destination),
      depositAddress: address,
      depositAddressHash: depositAddressHash(address),
      commitment,
      ...read,
    },
    intentId: args.intentId,
    signed: { preimage, signature: parsed.signature },
    publicKeyPem: args.publicKeyPem,
  }
}

/**
 * What the circuit reads, off the whole signed preimage, in the circuit's order, so a body two
 * rules refuse is refused for the same reason on both sides. Separate from the signature, so
 * bytes can be checked alone. The reference comes back as the field it names, the address
 * lowercased and the amount in minor units, as the circuit publishes them.
 */
export function readBridgeFields(signed: string): {
  reference: bigint
  address: string
  destinationMinor: bigint
  destinationCurrency: string
  sourceAmount: bigint
  sourceCurrency: string
  sourceRail: string
} {
  const referenceAt = soleOffset(
    signed,
    REFERENCE_KEY,
    "webhook carries no reference",
    "webhook carries more than one reference",
  )
  const addressAt = soleOffset(
    signed,
    ADDRESS_KEY,
    "webhook carries no deposit address",
    "webhook carries more than one deposit address",
  )
  const destinationAt = soleOffset(
    signed,
    DESTINATION_KEY,
    "webhook carries no destination",
    "webhook carries more than one destination",
  )
  const reference = fieldFromHex(
    stringValue(signed, referenceAt + REFERENCE_KEY.length, REFERENCE_LEN),
  )
  const address = stringValue(signed, addressAt + ADDRESS_KEY.length, ADDRESS_MAX_LEN)
  const destination = flatObject(
    signed,
    destinationAt + DESTINATION_KEY.length,
    "webhook destination is not a flat object",
  )
  const amountAt = member(signed, destination, AMOUNT_KEY, "webhook destination names no amount")
  const currencyAt = member(
    signed,
    destination,
    CURRENCY_KEY,
    "webhook destination names no currency",
  )
  const amount = stringValue(signed, amountAt + AMOUNT_KEY.length, AMOUNT_MAX_LEN)
  const currency = stringValue(signed, currencyAt + CURRENCY_KEY.length, CURRENCY_LEN)

  // The address is unique in the event, so finding it in this object places the one read above.
  const depositAt = soleOffset(
    signed,
    DEPOSIT_KEY,
    "webhook carries no deposit instructions",
    "webhook carries more than one set of deposit instructions",
  )
  const deposit = flatObject(
    signed,
    depositAt + DEPOSIT_KEY.length,
    "webhook deposit instructions are not a flat object",
  )
  member(signed, deposit, ADDRESS_KEY, "webhook deposit address is not in the deposit instructions")
  const sourceAmountAt = member(
    signed,
    deposit,
    AMOUNT_KEY,
    "webhook deposit instructions name no amount",
  )
  const sourceCurrencyAt = member(
    signed,
    deposit,
    CURRENCY_KEY,
    "webhook deposit instructions name no currency",
  )
  const railAt = member(signed, deposit, RAIL_KEY, "webhook deposit instructions name no payment rail")
  const sourceAmount = stringValue(signed, sourceAmountAt + AMOUNT_KEY.length, AMOUNT_MAX_LEN)
  const sourceCurrency = stringValue(
    signed,
    sourceCurrencyAt + CURRENCY_KEY.length,
    SOURCE_CURRENCY_MAX_LEN,
  )
  const sourceRail = stringValue(signed, railAt + RAIL_KEY.length, RAIL_MAX_LEN)

  return {
    reference,
    address: address.toLowerCase(),
    destinationMinor: minorUnits(amount),
    destinationCurrency: currencyCode(currency),
    sourceAmount: baseUnits(sourceAmount),
    sourceCurrency: sourceCurrency.toLowerCase(),
    sourceRail: sourceRail.toLowerCase(),
  }
}

export type BridgePollOptions = {
  /** Where the sink listens, tunnel included. No trailing slash. */
  sinkUrl: string
  transferId: string
  publicKeyPem: string
  intentId: string
  destination: PayoutDestination
  /** Give up after this long. */
  timeoutMs?: number
  intervalMs?: number
  signal?: AbortSignal
  fetch?: typeof fetch
}

/**
 * The first delivery for this transfer that Bridge signed and the rule accepts.
 *
 * Deliveries that verify but say something else are skipped rather than thrown on: a transfer moves
 * through several events, and a status transition carries `event_object_changes` that can put it
 * over the provable length. A blob that fails outright is skipped for the same reason: the sink
 * takes anything, so a forgery beside a real delivery must not stop the real one being found.
 */
export async function pollBridgeWebhook(options: BridgePollOptions): Promise<BridgePayoutWitness> {
  const deadline = Date.now() + (options.timeoutMs ?? 120_000)
  const interval = options.intervalMs ?? 2_000
  const get = options.fetch ?? fetch

  for (;;) {
    const response = await get(
      `${options.sinkUrl}/deliveries/${encodeURIComponent(options.transferId)}`,
      { signal: options.signal },
    )
    if (response.ok) {
      const { deliveries } = (await response.json()) as { deliveries?: SignedBridgeWebhook[] }
      for (const webhook of deliveries ?? []) {
        const witness = await accept(webhook, options)
        if (witness) return witness
      }
    }

    if (Date.now() + interval >= deadline) {
      throw new BridgeRefused(
        "webhook signature did not verify",
        `no delivery for ${options.transferId} the payout circuit can prove`,
      )
    }
    await sleep(interval, options.signal)
  }
}

async function accept(
  webhook: SignedBridgeWebhook,
  options: BridgePollOptions,
): Promise<BridgePayoutWitness | null> {
  try {
    return await readBridgeWebhook({
      webhook,
      publicKeyPem: options.publicKeyPem,
      intentId: options.intentId,
      destination: options.destination,
    })
  } catch (error) {
    if (error instanceof BridgeRefused) return null
    throw error
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })
}

/** `webhook::count_token`: where `key` occurs, when it occurs exactly once. */
function soleOffset(
  signed: string,
  key: string,
  absent: BridgeRefusal,
  repeated: BridgeRefusal,
): number {
  let count = 0
  let at = -1
  for (let i = signed.indexOf(key); i !== -1; i = signed.indexOf(key, i + 1)) {
    if (count === 0) at = i
    count += 1
  }
  if (count === 0) throw new BridgeRefused(absent)
  if (count > 1) throw new BridgeRefused(repeated, `${count} occurrences`)
  return at
}

/**
 * `webhook::string_value`: the JSON string after a key's colon. Up to `MAX_GAP` bytes of JSON
 * whitespace may sit before the opening quote; the closing quote ends it; a backslash before that
 * is refused, and so is a value over `max`, rather than truncated into a different value.
 */
function stringValue(signed: string, keyEnd: number, max: number): string {
  let gap = 0
  while (gap < MAX_GAP && isJsonSpace(signed[keyEnd + gap])) gap += 1
  const open = keyEnd + gap
  if (gap >= MAX_GAP || signed[open] !== '"') {
    throw new BridgeRefused("webhook value is not a JSON string", `at ${keyEnd}`)
  }
  const end = signed.indexOf('"', open + 1)
  if (end === -1) throw new BridgeRefused("webhook value is not a JSON string", "unterminated")
  const value = signed.slice(open + 1, end)
  if (value.includes("\\")) {
    throw new BridgeRefused("webhook value is not a JSON string", "value carries an escape")
  }
  if (value.length === 0) throw new BridgeRefused("webhook value is not a JSON string", "empty")
  if (value.length > max) {
    throw new BridgeRefused(
      "webhook value is not a JSON string",
      `${value.length} bytes, over ${max}`,
    )
  }
  return value
}

const isJsonSpace = (c: string | undefined): boolean =>
  c === " " || c === "\t" || c === "\n" || c === "\r"

/**
 * `webhook::flat_object`: the object after a key's colon, as `[open, close]` offsets of its `{`
 * and the first `}` after it. Up to `MAX_GAP` bytes of JSON whitespace may sit before the brace; a
 * `{` before the close is refused, since a nested object would make "first key inside" read the
 * wrong object; an object over `OBJECT_MAX_LEN` is refused rather than cut.
 */
function flatObject(
  signed: string,
  keyEnd: number,
  malformed: BridgeRefusal,
): { open: number; close: number } {
  let gap = 0
  while (gap < MAX_GAP && isJsonSpace(signed[keyEnd + gap])) gap += 1
  const open = keyEnd + gap
  if (gap >= MAX_GAP || signed[open] !== "{") {
    throw new BridgeRefused(malformed, `at ${keyEnd}`)
  }
  for (let i = 0; i < OBJECT_MAX_LEN; i += 1) {
    const byte = signed[open + 1 + i]
    if (byte === "{") throw new BridgeRefused(malformed, "nested")
    if (byte === "}") return { open, close: open + 1 + i }
  }
  throw new BridgeRefused(malformed, `over ${OBJECT_MAX_LEN}`)
}

/** `webhook::member`: where `key` first occurs inside the object, wholly before its close. */
function member(
  signed: string,
  object: { open: number; close: number },
  key: string,
  absent: BridgeRefusal,
): number {
  const at = signed.indexOf(key, object.open + 1)
  if (at === -1 || at + key.length > object.close) throw new BridgeRefused(absent)
  return at
}

/**
 * `amount::minor_units`: a decimal at two places. `10`, `10.0` and `10.00` are one amount; a
 * non-zero digit past the second place is refused, since no minor unit carries it.
 */
function minorUnits(text: string): bigint {
  const found = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!found) throw new BridgeRefused("webhook amount is not a decimal", text)
  const [, whole, fraction = ""] = found
  if (/[1-9]/.test(fraction.slice(2))) {
    throw new BridgeRefused("webhook amount is not a decimal", `${text} is finer than minor units`)
  }
  return BigInt(whole! + fraction.padEnd(2, "0").slice(0, 2))
}

/** `amount::base_units` at `SOURCE_PLACES`: the funding token's base units, never rounded. */
function baseUnits(text: string): bigint {
  const found = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!found) throw new BridgeRefused("webhook amount is not a decimal", text)
  const [, whole, fraction = ""] = found
  if (/[1-9]/.test(fraction.slice(SOURCE_PLACES))) {
    throw new BridgeRefused("webhook amount is not a decimal", `${text} is finer than base units`)
  }
  return BigInt(whole! + fraction.padEnd(SOURCE_PLACES, "0").slice(0, SOURCE_PLACES))
}

/** `amount::currency_code`: three letters, upper-cased, one of the codes the leaves read. */
function currencyCode(text: string): string {
  const code = text.toUpperCase()
  if (text.length !== CURRENCY_LEN || packCurrency(code) === null) {
    throw new BridgeRefused("webhook currency is not one the leaves read", text)
  }
  return code
}

/**
 * `hash::field_from_hex`: the field a `0x`-prefixed 32-byte lowercase hex string names. Canonical
 * only, so one reference opens one commitment.
 */
function fieldFromHex(text: string): bigint {
  if (text.length !== REFERENCE_LEN || !/^0x[0-9a-f]{64}$/.test(text)) {
    throw new BridgeRefused("webhook reference is not a field", text)
  }
  const value = BigInt(text)
  if (value >= FIELD_MODULUS) throw new BridgeRefused("webhook reference is not a field", text)
  return value
}

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

/** The SPKI DER inside a PEM. */
export function spki(pem: string): Uint8Array {
  const der = decodeBase64(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""))
  if (der === null) throw new TypeError("public key is not a PEM")
  return der
}
