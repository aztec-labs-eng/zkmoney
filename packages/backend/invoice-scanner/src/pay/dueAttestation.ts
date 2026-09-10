/**
 * Proving that paying address `0xa` pays IBAN `X`, when the payout rail is DUE.
 *
 * Same statement as `payoutAttestation.ts`, different provider, and the difference is not cosmetic.
 * Bridge signs an opaque `external_account_id` where the account should be, so the Bridge circuit
 * has to plant `H(intent_id, iban_hash)` in `client_reference_id` and find its own hash coming back.
 * DUE signs the account itself: `data.destination.details.IBAN` is the literal IBAN, inside the
 * bytes the Ed25519 signature covers. The binding is read out of the signed body rather than put
 * there first.
 *
 * That is fortunate, because DUE has no caller reference to plant one in. `POST /v1/transfers`
 * takes `quote`, `recipient`, `sender`, `memo`, `purposeCode` and nothing else. `memo` is
 * caller-chosen and is echoed to `destination.memo`, but it is the SEPA remittance line the
 * supplier reads on their statement, so it is not somewhere to put a 32-byte hash.
 *
 * ## What replaces the reference
 *
 * Bridge's reference bound the intent as well as the account, which stopped a transfer created for
 * one invoice standing in for another to the same supplier. Here the deposit address carries that
 * weight: DUE issues it per transfer and it is valid only until that transfer executes or expires,
 * so the escrow pins its recipient to `depositAddress` and nullifies `depositAddressHash`. One
 * deposit address settles one invoice. If DUE ever reused an address the nullifier would refuse the
 * second invoice rather than pay it twice, which is the safe direction to be wrong in.
 *
 * ## Reading a field out of signed bytes
 *
 * The circuit has no JSON parser, so it scans the signed bytes for a key and requires the key to
 * occur **exactly once** in the whole body. Uniqueness is what makes the read sound: with two
 * `"IBAN":` keys the prover would choose the friendlier one, so a second occurrence is a refusal
 * rather than a choice. The key patterns include their opening quote, so `"bankAddress":` is not a
 * match for `"address":`, and each value is charset-checked, so a `\"` escape cannot smuggle a
 * quote into the middle of one.
 *
 * The deposit address takes a path rather than a key, because a crypto-funded transfer carries two
 * addresses: `data.source.details.address` is the payer's own wallet and
 * `data.transferInstructions.details.address` funds this one transfer. A rule keyed on
 * `"address":` alone finds both and can only refuse, which is what kept the crypto path unprovable.
 * The path is one literal because DUE serialises a `details` object with its keys in byte order,
 * and it cannot be forged inside a string value: a `"` written into one is `\"`, and the backslash
 * breaks the match. `"kind":"disposable_account"` beside it is what says the address is issued per
 * transfer, which is the claim `depositAddressHash` makes when the escrow nullifies it.
 *
 * The functions below scan the raw bytes for the same reason, rather than calling `JSON.parse`. A
 * parser would accept a body with two IBANs that the circuit rejects, and the two sides would
 * disagree about what is provable. `JSON.parse` is used only for the reported metadata, which is
 * parsed and not proven.
 *
 * ## What this proves, and what it does not
 *
 * It proves the **instruction**: a transfer exists, addressed to that IBAN, and this is the address
 * that funds it. It does not prove **settlement** - that DUE then does what it signed. No circuit
 * can prove that, because the euro leg happens in a banking system with no witness on chain. The
 * residual trust is DUE honouring its own signed statement, and the recourse is that the statement
 * is signed: it is evidence, not a log line.
 *
 * Unlike the Bridge path, no recipient-id-to-IBAN mapping is trusted: DUE signs the IBAN, so
 * `destination.id` is reported for triage and is never what the escrow matches on.
 *
 * `verifyDueAttestation` below is the circuit's constraint set, run in TypeScript on the witness.
 * It decides what is provable, never what is paid. The amount and the transfer status are **not**
 * in it - `"amount"` and `"id"` both occur more than once in a DUE event, so neither can be read
 * out of the body by a uniqueness rule. `checkDueTransfer` carries those as service checks.
 */

import { createPublicKey, verify as verifySignature } from "node:crypto"

import {
  domainSeparator,
  packLeBytesIntoFields,
  packStringBound,
  poseidon2,
  toFieldHex,
  type FieldHex,
} from "./fields.js"
import { ADDRESS_MAX_LEN, IBAN_MAX_LEN, depositAddressHash, ibanHash } from "./payoutAttestation.js"

/**
 * Bounds pinned to the circuit. Widening one changes the circuit's size and its verifying key.
 *
 * A delivered `transfer.status_changed` event runs to 1130 bytes on the fiat path and about 1050
 * on the crypto one, measured on the real deliveries in `test/fixtures/due/deliveredEvents.json`.
 * The headroom above that is for the free-text fields a supplier controls.
 */
export const BODY_MAX_LEN = 2048

/** Raw Ed25519 public keys are 32 bytes; the PEM is a DER wrapper around exactly those. */
export const PUBLIC_KEY_BYTES = 32
const SIGNATURE_BYTES = 64

const SEP_KEY = domainSeparator("eip/due/key")

/** The keys the circuit scans for, opening quote included so `bankAddress` is not an `address`. */
export const IBAN_KEY = '"IBAN":"'

/** Not a rule on its own: a crypto-funded transfer answers it twice. It opens the path below. */
export const ADDRESS_KEY = '"address":"'

/** The path down to the deposit address, which is the one occurrence there is. */
export const INSTRUCTION_ADDRESS_KEY = `"transferInstructions":{"details":{${ADDRESS_KEY}`

/** How far past the path key the kind may sit and still be inside the same instruction object. */
export const INSTRUCTIONS_SPAN = 160

export const DUE_SIGNATURE_HEADER = "x-webhook-signature"

/** The event type that carries a transfer, and the instruction kind that carries a deposit address. */
export const TRANSFER_EVENT = "transfer.status_changed"
export const DISPOSABLE_ACCOUNT = "disposable_account"

/** The kind, as the circuit scans for it. Under any other kind the address is one DUE keeps. */
export const DISPOSABLE_KIND = `"kind":"${DISPOSABLE_ACCOUNT}"`

/** The event as DUE delivered it: the bytes, and the hex signature over exactly those bytes. */
export interface SignedDueWebhook {
  /** Exactly the bytes received. Re-serialising a parsed body changes what was signed. */
  rawBody: string
  /** Hex-encoded Ed25519 signature from `X-Webhook-Signature`. No timestamp, no prefix. */
  signature: string
}

/** The DUE event envelope, and the transfer it carries. `data` is the whole transfer object. */
export interface DueTransferEvent {
  id?: string
  type?: string
  occurredAt?: string
  attemptedAt?: string
  data?: {
    id?: string
    ownerId?: string
    status?: string
    source?: DueTransferSide
    destination?: DueTransferSide
    transferInstructions?: {
      kind?: string
      details?: { schema?: string; address?: string }
    }
  }
}

export interface DueTransferSide {
  amount?: string
  currency?: string
  rail?: string
  /** The recipient id. Reported, never matched on - the IBAN is signed directly. */
  id?: string
  label?: string
  memo?: string
  /**
   * The account this side names. A crypto side carries `address`, the payer's own wallet, which is
   * the second `"address":` key in a body and the reason the deposit address is read by path.
   */
  details?: { schema?: string; IBAN?: string; address?: string }
}

export type DueAttestationRefusal =
  | "webhook signature did not verify"
  | "webhook is over the provable length"
  | "webhook carries no IBAN"
  | "webhook carries more than one IBAN"
  | "webhook carries no deposit address"
  | "webhook carries more than one deposit address"
  | "webhook funds no disposable account"
  | "webhook names another account"

export class DueAttestationRefused extends Error {
  constructor(readonly refusal: DueAttestationRefusal, readonly detail?: string) {
    super(detail ? `${refusal}: ${detail}` : refusal)
    this.name = "DueAttestationRefused"
  }
}

/**
 * The DUE payout circuit's public inputs, in proof order. This layout is the contract between the
 * circuit and the escrow, so it is declared once, here, and read by both.
 *
 * `PayoutPublicInputs.commitment` has no counterpart: DUE signs no caller reference, so there is
 * nothing to recompute and find. `depositAddressHash` is the replay bound in its place.
 */
export interface DuePayoutPublicInputs {
  /** Which signing key the webhook verified under. The registry decides which keys a tier admits. */
  dueKeyHash: FieldHex
  /** Read out of the signed body. Equal to the invoice proof's, which ties the two halves together. */
  ibanHash: FieldHex
  /** The escrow pins its recipient to this. */
  depositAddress: string
  /** The escrow also nullifies this, so one deposit address settles one invoice. */
  depositAddressHash: FieldHex
}

/** Parsed from the body for operator triage. None of it is proven. */
export interface DueTransferMetadata {
  eventType?: string
  transferId?: string
  status?: string
  recipientId?: string
  sourceAmount?: string
  destinationAmount?: string
}

export interface DueAttestation {
  publicInputs: DuePayoutPublicInputs
  metadata: DueTransferMetadata
  /** Carried so a reader can recheck the whole thing without the original delivery. */
  signed: SignedDueWebhook
}

export interface DueAttestationInput {
  webhook: SignedDueWebhook
  /** PEM DUE signs with, per webhook endpoint. Registered, not supplied per request. */
  duePublicKey: string
  /** The IBAN the invoice named. Compared to the one DUE signed; never taken from it. */
  iban: string
}

/** The 32 raw bytes inside an Ed25519 SPKI PEM. A key is named by its own bytes, not its wrapper. */
export function dueKeyBytes(pem: string): Uint8Array {
  const key = createPublicKey(pem)
  if (key.asymmetricKeyType !== "ed25519") {
    throw new TypeError(`expected an ed25519 public key, got ${key.asymmetricKeyType}`)
  }
  const der = key.export({ format: "der", type: "spki" })
  return new Uint8Array(der.subarray(der.length - PUBLIC_KEY_BYTES))
}

/**
 * Names the key by the 32 bytes it verifies with, so a rotated key is a different admission in the
 * registry. The circuit hashes the same bytes, which it already holds as the point it verified
 * under - it never sees the PEM.
 */
export function dueKeyHash(pem: string): FieldHex {
  return toFieldHex(
    poseidon2([SEP_KEY, ...packLeBytesIntoFields(dueKeyBytes(pem), PUBLIC_KEY_BYTES)]),
  )
}

/**
 * True only for a signature this endpoint's key made over these exact bytes.
 *
 * Ed25519 over the raw body, hex-encoded. The body does carry `occurredAt` and `attemptedAt`, and
 * neither is checked: DUE stamps a re-sent event with a fresh `attemptedAt` and signs it again, so
 * two deliveries of one status change differ in their bytes and in their signature and both verify.
 * Freshness is the escrow's problem, via the funding-address nullifier.
 */
export function verifyDueWebhook(args: {
  rawBody: string
  header: string | undefined
  publicKey: string
}): boolean {
  if (!args.header) return false
  const hex = args.header.trim()
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== SIGNATURE_BYTES * 2) return false

  try {
    const key = createPublicKey(args.publicKey)
    if (key.asymmetricKeyType !== "ed25519") return false
    return verifySignature(null, Buffer.from(args.rawBody, "utf8"), key, Buffer.from(hex, "hex"))
  } catch {
    return false
  }
}

/** Where `key` occurs, when it occurs exactly once. Two occurrences would let the prover choose. */
function soleOffset(
  body: string,
  key: string,
  absent: DueAttestationRefusal,
  repeated: DueAttestationRefusal,
): number {
  let count = 0
  let at = -1
  for (let i = body.indexOf(key); i !== -1; i = body.indexOf(key, i + 1)) {
    if (count === 0) at = i
    count += 1
  }
  if (count === 0) throw new DueAttestationRefused(absent)
  if (count > 1) throw new DueAttestationRefused(repeated, `${count} occurrences`)
  return at
}

/**
 * The value starting at `at`, ending at the closing quote, every byte of it in `charset`. The
 * charset is what stops a `\"` escape from moving the closing quote: a backslash is in no charset
 * here.
 */
function valueAt(
  body: string,
  at: number,
  charset: RegExp,
  maxLen: number,
  absent: DueAttestationRefusal,
): string {
  const end = body.indexOf('"', at)
  if (end === -1) throw new DueAttestationRefused(absent, "value is unterminated")
  const value = body.slice(at, end)
  if (value.length === 0 || value.length > maxLen || !charset.test(value)) {
    throw new DueAttestationRefused(absent, `value is not readable: ${JSON.stringify(value)}`)
  }
  return value
}

/**
 * The constraint set, on the witness. Every check here is one the circuit performs over the same
 * signed bytes; nothing is read from anywhere but the body DUE signed.
 */
export function verifyDueAttestation(input: DueAttestationInput): DueAttestation {
  const body = input.webhook.rawBody
  if (Buffer.byteLength(body, "utf8") > BODY_MAX_LEN) {
    throw new DueAttestationRefused(
      "webhook is over the provable length",
      `${Buffer.byteLength(body, "utf8")} bytes`,
    )
  }

  if (
    !verifyDueWebhook({
      rawBody: body,
      header: input.webhook.signature,
      publicKey: input.duePublicKey,
    })
  ) {
    throw new DueAttestationRefused("webhook signature did not verify")
  }

  const { iban: signedIban, address } = readDueFields(body)
  if (signedIban.toUpperCase() !== input.iban.toUpperCase()) {
    throw new DueAttestationRefused("webhook names another account", signedIban)
  }

  return {
    signed: input.webhook,
    metadata: readMetadata(body),
    publicInputs: {
      dueKeyHash: dueKeyHash(input.duePublicKey),
      ibanHash: ibanHash(signedIban),
      depositAddress: address,
      depositAddressHash: depositAddressHash(address),
    },
  }
}

/** The two values the circuit reads out of a body. Separate from the signature, so a body that was
 * never signed can still be checked against the rule. */
export function readDueFields(body: string): { iban: string; address: string } {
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
    "webhook carries no deposit address",
    "webhook carries more than one deposit address",
  )
  const address = valueAt(
    body,
    addressAt + INSTRUCTION_ADDRESS_KEY.length,
    /^0[xX][0-9a-fA-F]+$/,
    ADDRESS_MAX_LEN,
    "webhook carries no deposit address",
  )

  // The address is a replay bound only while DUE issues one per transfer. The span is the
  // instruction object's own width, so a kind belonging to some other object does not answer for
  // this one.
  const kindAt = soleOffset(
    body,
    DISPOSABLE_KIND,
    "webhook funds no disposable account",
    "webhook funds no disposable account",
  )
  if (kindAt <= addressAt || kindAt >= addressAt + INSTRUCTIONS_SPAN) {
    throw new DueAttestationRefused(
      "webhook funds no disposable account",
      `kind is ${kindAt - addressAt} bytes from the deposit address`,
    )
  }

  return { iban, address }
}

/** Parsed, not proven. Never read this to decide where money goes. */
function readMetadata(body: string): DueTransferMetadata {
  try {
    const event = JSON.parse(body) as DueTransferEvent
    return {
      eventType: event.type,
      transferId: event.data?.id,
      status: event.data?.status,
      recipientId: event.data?.destination?.id,
      sourceAmount: event.data?.source?.amount,
      destinationAmount: event.data?.destination?.amount,
    }
  } catch {
    return {}
  }
}

/**
 * The service checks the circuit cannot make. `"amount"` and `"id"` both occur more than once in a
 * DUE event, so a uniqueness scan cannot read either, and proving them would need a JSON parser in
 * circuit. The service reads them from the parsed body instead, and this is the one place that is
 * allowed to.
 */
export function checkDueTransfer(
  attestation: DueAttestation,
  expected: { transferId: string; amount: string },
): boolean {
  const { metadata } = attestation
  return (
    metadata.eventType === TRANSFER_EVENT &&
    metadata.transferId === expected.transferId &&
    (metadata.sourceAmount === expected.amount || metadata.destinationAmount === expected.amount)
  )
}

/** The packed address the circuit exposes, so a consumer can rebuild the public-input vector. */
export function packedDepositAddress(address: string): bigint[] {
  return packStringBound(address.toLowerCase(), ADDRESS_MAX_LEN, "address")
}
