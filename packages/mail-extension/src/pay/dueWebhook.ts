/**
 * Getting DUE's signed webhook into the browser, and reading the payout out of it.
 *
 * The payout circuit proves over exactly the bytes DUE signed: a transfer exists, addressed to the
 * IBAN the invoice printed, and this is the address that funds it. Those bytes arrive as an HTTP
 * POST to a URL DUE was registered with, and an extension has no URL. `packages/backend/due-sink`
 * catches the delivery and serves it back; this polls it, verifies the signature here, and reads
 * the two fields the circuit reads.
 *
 * The sink is not trusted and does not have to be. It stores blobs and hands them over; every one
 * of them is refused unless DUE's own key signs it, and the verification happens in this file,
 * against a key that ships with the extension rather than one the sink offers.
 *
 * ## Why the fields are scanned rather than parsed
 *
 * The circuit has no JSON parser. It scans the signed bytes for a key and requires exactly one
 * occurrence, which is what makes the read sound: with two `"IBAN":` keys a prover would pick the
 * friendlier one, so a second occurrence is a refusal rather than a choice. Parsing here instead
 * would accept bodies the circuit rejects, and the two sides would disagree about what is provable.
 *
 * The funding address takes a path rather than a key. A crypto-funded transfer carries two
 * addresses - `data.source.details.address` is the payer's own wallet and
 * `data.transferInstructions.details.address` funds this one transfer - so a rule keyed on
 * `"address":` finds both and can only refuse. The path is one literal because DUE serialises a
 * `details` object with its keys in byte order, and it cannot be forged inside a string value: a
 * `"` written into one is `\"`, and the backslash breaks the match.
 *
 * ## Drift
 *
 * This is the third copy of one rule. `packages/contracts/circuits/duePayoutAttest/src/main.nr`
 * proves it, `packages/backend/invoice-scanner/src/pay/dueAttestation.ts` runs it in Node, and this
 * runs it in a browser, because that one imports `node:crypto` and this package cannot. Two copies
 * that read a different value out of the same bytes produce two numbers the escrow reports as a
 * proof mismatch and nothing else, so `dueWebhook.test.ts` asserts this one against the committed
 * output of a real `nargo execute` rather than against itself.
 */

import { decodeBase64 } from "@obsidion/mail-core"

import { hashFields, packBytesToFields, packStringBound, tag } from "./fields"

/** Bounds pinned to the circuit. Widening one changes its size and its verifying key. */
export const IBAN_MAX_LEN = 34
export const ADDRESS_MAX_LEN = 66
export const BODY_MAX_LEN = 2048

/** `duePayoutAttest::DESTINATION_AMOUNT_KEY`, and the bound it reads a value under. */
export const DESTINATION_AMOUNT_KEY = '"destination":{"amount":"'
export const CURRENCY_KEY = '"currency":"'
export const AMOUNT_MAX_LEN = 20

/** `duePayoutAttest::MINOR_DECIMALS`. Two, and a currency with fewer is refused rather than paid. */
export const MINOR_DECIMALS = 2

/**
 * A decimal amount in minor units, the way the circuit reads one.
 *
 * Fewer decimals are scaled up and more are refused: truncating would publish a number the supplier
 * is not paid, and this has to agree with the circuit exactly or the page shows one figure and the
 * proof carries another.
 */
export function minorUnits(amount: string): bigint {
  const [whole, fraction = ""] = amount.split(".")
  if (fraction.length > MINOR_DECIMALS) {
    throw new DueRefused("amount carries more decimals than the currency has", amount)
  }
  return BigInt(whole! + fraction.padEnd(MINOR_DECIMALS, "0"))
}

/** Raw Ed25519 public keys are 32 bytes; a PEM is a DER wrapper around exactly those. */
const PUBLIC_KEY_BYTES = 32
const SIGNATURE_BYTES = 64

const TAG_IBAN = tag("eip/iban")
const TAG_ADDRESS = tag("eip/deposit")
const TAG_KEY = tag("eip/due/key")

/** The keys the circuit scans for, opening quote included so `bankAddress` is not an `address`. */
const IBAN_KEY = '"IBAN":"'

/** Not a rule on its own: a crypto-funded transfer answers it twice. It opens the path below. */
const ADDRESS_KEY = '"address":"'

/** The path down to the funding address, which is the one occurrence there is. */
const INSTRUCTION_ADDRESS_KEY = `"transferInstructions":{"details":{${ADDRESS_KEY}`

/** DUE issues a disposable account per transfer, which is what makes the address a replay bound. */
const DISPOSABLE_KIND = '"kind":"disposable_account"'

/** How far past the path key the kind may sit and still be inside the same instruction object. */
const INSTRUCTIONS_SPAN = 160

/** The event as DUE delivered it: the bytes, and the hex signature over exactly those bytes. */
export type SignedDueWebhook = {
  /** Exactly the bytes received. Re-serialising a parsed body changes what was signed. */
  rawBody: string
  /** Hex `X-Webhook-Signature`. No timestamp, no prefix. */
  signature: string | null
}

/** The payout circuit's public inputs, in proof order. */
export type DuePayoutPublicInputs = {
  /** Which signing key the webhook verified under. */
  dueKeyHash: bigint
  /** Read out of the signed body. Equal to the invoice proof's, which ties the two halves. */
  ibanHash: bigint
  /** The escrow pins its recipient to this. */
  depositAddress: string
  /** The escrow also nullifies this, so one funding address settles one invoice. */
  depositAddressHash: bigint
  /**
   * What the SUPPLIER receives, in minor units, and in what currency.
   *
   * The account alone is not the invoice: a transfer to the right supplier for one euro names the
   * same IBAN as one for the whole total. These are what the invoice's own amount and currency are
   * held against, so the two halves agree about the payment and not merely about the payee.
   */
  amountMinor: bigint
  currency: string
}

export type DuePayoutWitness = {
  publicInputs: DuePayoutPublicInputs
  /** Carried so the prover has the bytes, and a reader can recheck without the delivery. */
  signed: { rawBody: string; signature: string }
}

export type DueRefusal =
  | "webhook signature did not verify"
  | "webhook is over the provable length"
  | "webhook carries no IBAN"
  | "webhook carries more than one IBAN"
  | "webhook carries no funding address"
  | "webhook carries more than one funding address"
  | "webhook funds no disposable account"
  | "webhook names another account"
  | "webhook names no destination amount"
  | "webhook names more than one destination amount"
  | "webhook names no destination currency"
  | "webhook names more than one destination currency"
  | "amount carries more decimals than the currency has"

export class DueRefused extends Error {
  constructor(readonly refusal: DueRefusal, readonly detail?: string) {
    super(detail ? `${refusal}: ${detail}` : refusal)
    this.name = "DueRefused"
  }
}

/** The 32 raw bytes inside an Ed25519 SPKI PEM. A key is named by its bytes, not its wrapper. */
export function dueKeyBytes(pem: string): Uint8Array {
  const der = decodeBase64(pem.replace(/-----[^-]+-----/g, ""))
  if (der === null || der.length < PUBLIC_KEY_BYTES) throw new TypeError("not an ed25519 SPKI PEM")
  return der.subarray(der.length - PUBLIC_KEY_BYTES)
}

/** Names the key by the bytes it verifies with, so a rotated key is a different admission. */
export function dueKeyHash(pem: string): bigint {
  return hashFields([TAG_KEY, ...packBytesToFields(dueKeyBytes(pem), PUBLIC_KEY_BYTES)])
}

export function ibanHash(iban: string): bigint {
  return hashFields([TAG_IBAN, ...packStringBound(iban, IBAN_MAX_LEN)])
}

export function depositAddressHash(address: string): bigint {
  return hashFields([TAG_ADDRESS, ...packStringBound(address.toLowerCase(), ADDRESS_MAX_LEN)])
}

/**
 * True only for a signature this endpoint's key made over these exact bytes.
 *
 * `occurredAt` and `attemptedAt` are in the body and neither is checked: DUE stamps a re-sent event
 * with a fresh `attemptedAt` and signs it again, so two deliveries of one status change differ in
 * their bytes and both verify. Freshness is the escrow's problem, via the address nullifier.
 */
export async function verifyDueWebhook(args: {
  rawBody: string
  signature: string | null | undefined
  publicKeyPem: string
}): Promise<boolean> {
  const hex = args.signature?.trim()
  if (!hex || !/^[0-9a-fA-F]+$/.test(hex) || hex.length !== SIGNATURE_BYTES * 2) return false

  try {
    const key = await crypto.subtle.importKey(
      "spki",
      spki(args.publicKeyPem),
      { name: "Ed25519" },
      false,
      ["verify"],
    )
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      hexBytes(hex),
      new TextEncoder().encode(args.rawBody),
    )
  } catch (error) {
    // Chrome carried Ed25519 behind a flag until 137. A missing algorithm is not a bad signature,
    // and reporting it as one would send someone hunting for a key that is fine.
    if (error instanceof Error && error.name === "NotSupportedError") {
      throw new Error("this browser has no WebCrypto Ed25519, so no DUE webhook can be verified")
    }
    return false
  }
}

/**
 * The circuit's constraint set, on bytes DUE signed. It decides what is provable, never what is
 * The transfer id is not in it: `"id"` occurs more than once in a DUE event and no uniqueness rule
 * reads it. The AMOUNT is, under a path key rather than a bare one, for the same reason the funding
 * address is: `"destination":{"amount":"` names what the supplier receives where `"amount":"` alone
 * names the source amount just as readily, and those are different numbers in different currencies.
 */
export async function readDueWebhook(args: {
  webhook: SignedDueWebhook
  /** PEM the endpoint was registered with. Shipped, not taken from the delivery. */
  publicKeyPem: string
  /** The IBAN the invoice named. Compared to the one DUE signed; never taken from it. */
  iban: string
}): Promise<DuePayoutWitness> {
  const rawBody = args.webhook.rawBody
  const bytes = new TextEncoder().encode(rawBody).length
  if (bytes > BODY_MAX_LEN) {
    throw new DueRefused("webhook is over the provable length", `${bytes} bytes`)
  }

  const verified = await verifyDueWebhook({
    rawBody,
    signature: args.webhook.signature,
    publicKeyPem: args.publicKeyPem,
  })
  if (!verified) throw new DueRefused("webhook signature did not verify")

  const { iban, address, amountMinor, currency } = readDueFields(rawBody)
  if (iban.toUpperCase() !== args.iban.toUpperCase()) {
    throw new DueRefused("webhook names another account", iban)
  }

  return {
    publicInputs: {
      dueKeyHash: dueKeyHash(args.publicKeyPem),
      ibanHash: ibanHash(iban),
      depositAddress: address,
      depositAddressHash: depositAddressHash(address),
      amountMinor,
      currency,
    },
    signed: { rawBody, signature: args.webhook.signature! },
  }
}

/** What the circuit reads. Separate from the signature, so bytes can be checked alone. */
export function readDueFields(body: string): {
  iban: string
  address: string
  amountMinor: bigint
  currency: string
} {
  const iban = valueAt(
    body,
    soleOffset(body, IBAN_KEY, "webhook carries no IBAN", "webhook carries more than one IBAN") +
      IBAN_KEY.length,
    /^[0-9A-Za-z]+$/,
    IBAN_MAX_LEN,
    "webhook carries no IBAN",
  )

  const addressAt = soleOffset(
    body,
    INSTRUCTION_ADDRESS_KEY,
    "webhook carries no funding address",
    "webhook carries more than one funding address",
  )
  const address = valueAt(
    body,
    addressAt + INSTRUCTION_ADDRESS_KEY.length,
    /^0[xX][0-9a-fA-F]+$/,
    ADDRESS_MAX_LEN,
    "webhook carries no funding address",
  )

  // What the supplier receives. A path key for the amount, because the bare one names the source
  // amount too; the currency is read past the destination's start, because a body carries the
  // source's currency as well and scoped uniqueness is what makes the read sound.
  const amountAt = soleOffset(
    body,
    DESTINATION_AMOUNT_KEY,
    "webhook names no destination amount",
    "webhook names more than one destination amount",
  )
  const amountMinor = minorUnits(
    valueAt(
      body,
      amountAt + DESTINATION_AMOUNT_KEY.length,
      /^[0-9]+(\.[0-9]+)?$/,
      AMOUNT_MAX_LEN,
      "webhook names no destination amount",
    ),
  )
  const currency = valueAt(
    body,
    soleOffsetAfter(
      body,
      CURRENCY_KEY,
      amountAt,
      "webhook names no destination currency",
      "webhook names more than one destination currency",
    ) + CURRENCY_KEY.length,
    /^[A-Z]{3}$/,
    3,
    "webhook names no destination currency",
  )

  // The address is a replay bound only while DUE issues one per transfer. The span is the
  // instruction object's own width, so a kind belonging to another object does not answer for this.
  const kindAt = soleOffset(
    body,
    DISPOSABLE_KIND,
    "webhook funds no disposable account",
    "webhook funds no disposable account",
  )
  if (kindAt <= addressAt || kindAt >= addressAt + INSTRUCTIONS_SPAN) {
    throw new DueRefused(
      "webhook funds no disposable account",
      `kind is ${kindAt - addressAt} bytes from the funding address`,
    )
  }

  return { iban, address, amountMinor, currency }
}

export type DuePollOptions = {
  /** Where the sink listens, tunnel included. No trailing slash. */
  sinkUrl: string
  transferId: string
  publicKeyPem: string
  iban: string
  /** Give up after this long. A DUE transfer that expires emits no webhook at all. */
  timeoutMs?: number
  intervalMs?: number
  signal?: AbortSignal
  fetch?: typeof fetch
}

/**
 * The first delivery for this transfer that DUE signed and the rule accepts.
 *
 * Deliveries that verify but say something else - an earlier status, a fiat-funded transfer with no
 * address to pin - are skipped rather than thrown on, because a transfer moves through several
 * events and only some of them carry what the proof needs. A blob that fails outright is skipped
 * for the same reason: the sink takes anything, so a forgery sitting beside a real delivery must
 * not stop the real one being found.
 */
export async function pollDueWebhook(options: DuePollOptions): Promise<DuePayoutWitness> {
  const deadline = Date.now() + (options.timeoutMs ?? 120_000)
  const interval = options.intervalMs ?? 2_000
  const get = options.fetch ?? fetch

  for (;;) {
    const response = await get(
      `${options.sinkUrl}/deliveries/${encodeURIComponent(options.transferId)}`,
      { signal: options.signal },
    )
    if (response.ok) {
      const { deliveries } = (await response.json()) as { deliveries?: SignedDueWebhook[] }
      for (const webhook of deliveries ?? []) {
        const witness = await accept(webhook, options)
        if (witness) return witness
      }
    }

    if (Date.now() + interval >= deadline) {
      throw new DueRefused(
        "webhook signature did not verify",
        `no delivery for ${options.transferId} the payout circuit can prove`,
      )
    }
    await sleep(interval, options.signal)
  }
}

async function accept(
  webhook: SignedDueWebhook,
  options: DuePollOptions,
): Promise<DuePayoutWitness | null> {
  try {
    return await readDueWebhook({
      webhook,
      publicKeyPem: options.publicKeyPem,
      iban: options.iban,
    })
  } catch (error) {
    if (error instanceof DueRefused) return null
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

/** Where `key` occurs, when it occurs exactly once. Two occurrences would let a prover choose. */
function soleOffset(body: string, key: string, absent: DueRefusal, repeated: DueRefusal): number {
  let count = 0
  let at = -1
  for (let i = body.indexOf(key); i !== -1; i = body.indexOf(key, i + 1)) {
    if (count === 0) at = i
    count += 1
  }
  if (count === 0) throw new DueRefused(absent)
  if (count > 1) throw new DueRefused(repeated, `${count} occurrences`)
  return at
}

/**
 * `soleOffset`, scoped to what follows `from`.
 *
 * `"currency":"` occurs twice in a DUE event, once for each side of the transfer, so it cannot be
 * read from the whole body. Uniqueness past the destination is what makes the read sound, and a
 * further occurrence beyond that point still refuses rather than letting the prover choose.
 */
function soleOffsetAfter(
  body: string,
  key: string,
  from: number,
  absent: DueRefusal,
  repeated: DueRefusal,
): number {
  let count = 0
  let at = -1
  for (let i = body.indexOf(key, from); i !== -1; i = body.indexOf(key, i + 1)) {
    if (count === 0) at = i
    count += 1
  }
  if (count === 0) throw new DueRefused(absent)
  if (count > 1) throw new DueRefused(repeated, `${count} occurrences`)
  return at
}

/**
 * The value from `at` to the closing quote, every byte of it in `charset`. The charset is what
 * stops a `\"` escape from moving the closing quote: a backslash is in no charset here.
 */
function valueAt(
  body: string,
  at: number,
  charset: RegExp,
  maxLen: number,
  absent: DueRefusal,
): string {
  const end = body.indexOf('"', at)
  if (end === -1) throw new DueRefused(absent, "value is unterminated")
  const value = body.slice(at, end)
  if (value.length === 0 || value.length > maxLen || !charset.test(value)) {
    throw new DueRefused(absent, `value is not readable: ${JSON.stringify(value)}`)
  }
  return value
}

function spki(pem: string): Uint8Array {
  const der = decodeBase64(pem.replace(/-----[^-]+-----/g, ""))
  if (der === null) throw new TypeError("public key is not a PEM")
  return der
}

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}
