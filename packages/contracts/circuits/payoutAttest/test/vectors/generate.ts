/**
 * Turn signed Bridge webhooks into Noir fixtures for `src/vectors.nr`, and into JSON the
 * invoice-scanner suite re-derives.
 *
 * The expectations are computed by the service's own `pay/payoutAttestation.ts` and the key limbs
 * by the prover's own `witness/limbs.ts`, imported rather than restated: a generator that carried
 * its own copy of either would agree with itself while the circuit and the service drifted apart.
 *
 * The keys are committed and INSECURE. They sign test vectors and nothing else.
 *
 * Run: pnpm dlx tsx test/vectors/generate.ts
 */

import { createPublicKey, createSign } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  barrettReduction,
  parseDkimPublicKey,
  signatureLimbs,
  toLimbs,
} from "../../../../../backend/invoice-prover/src/witness/limbs.js"
import { packStringBound } from "../../../../../backend/invoice-scanner/src/pay/fields.js"
import {
  ADDRESS_MAX_LEN,
  depositAddressHash,
  ibanHash,
  payoutCommitment,
} from "../../../../../backend/invoice-scanner/src/pay/payoutAttestation.js"
import { INTENT_ID_MAX_LEN } from "../../../../../backend/invoice-scanner/src/pay/claim.js"
import { webhookDigest } from "../../../../../backend/invoice-scanner/src/pay/payout.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = join(HERE, "out")
const FIXTURES = join(HERE, "../../src/vectors.nr")

/** Fixed so the fixtures never depend on the wall clock. */
const STAMP = 1_800_000_000
/** `SIGNED_MAX_LEN` in `src/main.nr`. Prover.toml pads to it. */
const SIGNED_MAX_LEN = 2048
const INTENT = "intent-nordwind"
const IBAN = "DE89370400440532013000"
const TRANSFER = "tr_1"
/** What the payee receives, in the invoice's currency: the fixed output. */
const AMOUNT = "287.85"
const CURRENCY = "eur"
/** What funds it, at Bridge's rate. In the body beside the payee's figure, and never published. */
const FUNDED = "313.76"
/** Checksummed, as a provider returns it. The service and the circuit both hash the lowercase. */
const ADDRESS = "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984"

/** `amount::minor_units`: two places, the way the leaves publish a figure. */
const minorUnits = (decimal: string): string => {
  const [whole, fraction = ""] = decimal.split(".")
  return String(BigInt(whole! + fraction.padEnd(2, "0").slice(0, 2)))
}

/** `amount::currency_code`: the ISO-4217 code packed big-endian, upper case. */
const packCurrency = (code: string): string =>
  `0x${Buffer.from(code.toUpperCase(), "ascii").toString("hex")}`

const key = (file: string) => {
  const pem = readFileSync(join(HERE, file), "utf-8")
  const spki = createPublicKey(pem).export({ type: "spki", format: "der" }) as Buffer
  return { pem, public: parseDkimPublicKey(spki.toString("base64")) }
}

const BRIDGE = key("testKey.INSECURE.pem")
const ROTATED = key("rotatedKey.INSECURE.pem")

/** The payee's side of a fixed-output transfer, as Bridge's `transfer.created` carries it. */
const destination = (over: Record<string, unknown> = {}) => ({
  external_account_id: "ext_1",
  currency: CURRENCY,
  payment_rail: "sepa",
  amount: AMOUNT,
  ...over,
})

const SOURCE_CURRENCY = "usdc"
const SOURCE_RAIL = "ethereum"
/** `SOURCE_PLACES` in `src/main.nr`: the funding token's base unit. */
const SOURCE_PLACES = 18

/** Where and what to send, as Bridge's `source_deposit_instructions` carries it. */
const deposit = (over: Record<string, unknown> = {}) => ({
  payment_rail: SOURCE_RAIL,
  to_address: ADDRESS,
  amount: FUNDED,
  currency: SOURCE_CURRENCY,
  ...over,
})

/** `amount::base_units` at `SOURCE_PLACES`. */
const baseUnits = (decimal: string): string => {
  const [whole, fraction = ""] = decimal.split(".")
  return String(BigInt(whole! + fraction.padEnd(SOURCE_PLACES, "0")))
}

/** `amount::lower_code`: lowercased, packed big-endian. */
const packCode = (code: string): string =>
  `0x${Buffer.from(code.toLowerCase(), "ascii").toString("hex")}`

/** The Bridge transfer event, in the shape `pay/payout.ts` creates and `payAttestation` asserts. */
function event(transfer: Record<string, unknown> = {}, pretty = false) {
  const body = {
    event_id: "ev_1",
    event_category: "transfer",
    event_type: "transfer.updated",
    event_object: {
      id: TRANSFER,
      state: "awaiting_funds",
      client_reference_id: payoutCommitment(INTENT, { iban: IBAN }),
      amount: FUNDED,
      source: { currency: "usdc", payment_rail: "base", amount: FUNDED },
      source_deposit_instructions: deposit(),
      destination: destination(),
      ...transfer,
    },
  }
  return JSON.stringify(body, null, pretty ? 2 : undefined)
}

interface Vector {
  name: string
  note: string
  /** Exactly the bytes delivered, which is what RSA covers unless `tampered`. */
  signed: string
  /** The circuit's `[Field; 18]`. */
  signature: string[]
  /** `X-Webhook-Signature`, so a reader needs no private key to recheck the delivery. */
  signatureHeader: string
  signer: "bridge" | "rotated"
  /** Set when the delivered bytes are not the ones the signature covers. */
  tampered?: boolean
}

/** `signed` is the whole `"{timestamp}.{body}"` preimage; Bridge signs its digest, not the string. */
const sign = (signed: string, pem: string) =>
  createSign("RSA-SHA256").update(webhookDigest(signed)).sign({ key: pem })

function vector(
  name: string,
  note: string,
  body: string,
  over: { signer?: "bridge" | "rotated"; signedBody?: string } = {},
): Vector {
  const signer = over.signer ?? "bridge"
  const pem = signer === "bridge" ? BRIDGE.pem : ROTATED.pem
  const delivered = `${STAMP}.${body}`
  const signature = sign(`${STAMP}.${over.signedBody ?? body}`, pem)
  return {
    name,
    note,
    signed: delivered,
    signature: signatureLimbs(signature),
    signatureHeader: `t=${STAMP},v0=${signature.toString("base64")}`,
    signer,
    ...(over.signedBody ? { tampered: true } : {}),
  }
}

const honest = event()

const vectors: Vector[] = [
  vector("compact", "The delivery as Bridge sends it: one transfer, compact JSON.", honest),
  vector(
    "pretty",
    "The same statement, pretty-printed. Whitespace between a key and its value is skipped.",
    event({}, true),
  ),
  vector(
    "rotated",
    "The same event under a second key. A rotated key is a different admission in the registry.",
    honest,
    { signer: "rotated" },
  ),
  vector(
    "other_invoice",
    "A reference minted for another intent. The commitment does not open it.",
    event({ client_reference_id: payoutCommitment("intent-other", { iban: IBAN }) }),
  ),
  vector(
    "two_addresses",
    "A second deposit address in the same event. Refused rather than chosen between.",
    event({ destination: destination({ to_address: "0xdecafbad" }) }),
  ),
  vector(
    "dollars",
    "A dollar payout, with the amount as Bridge writes ten: `10.0`.",
    event({ destination: destination({ currency: "usd", amount: "10.0", payment_rail: "ach" }) }),
  ),
  vector(
    "two_destinations",
    "A second destination object, under event_object_changes. Refused rather than chosen between.",
    event({ event_object_changes: { destination: destination({ amount: "1.00" }) } }),
  ),
  vector(
    "no_destination_amount",
    "A destination without an amount, the shape before fixed outputs. Refused: nothing says what the payee receives.",
    event({
      destination: { external_account_id: "ext_1", currency: CURRENCY, payment_rail: "sepa" },
    }),
  ),
  vector(
    "swapped_address",
    "The address edited after signing, which is what the signature exists to catch.",
    honest.replace(ADDRESS, "0xATTACKER000000000000000000000000000000000"),
    { signedBody: honest },
  ),
  vector(
    "six_places",
    "A source amount at USDC's six places. Read exactly at the funding token's eighteen.",
    event({ source_deposit_instructions: deposit({ amount: "313.760001" }) }),
  ),
  vector(
    "address_outside_deposit",
    "The only deposit address sits in `source`, not in the deposit instructions. Refused.",
    event({
      source: { currency: SOURCE_CURRENCY, payment_rail: "base", amount: FUNDED, to_address: ADDRESS },
      source_deposit_instructions: { payment_rail: SOURCE_RAIL, amount: FUNDED, currency: SOURCE_CURRENCY },
    }),
  ),
  vector(
    "no_deposit_amount",
    "Deposit instructions that name no amount. Refused: nothing says what to send.",
    event({
      source_deposit_instructions: { payment_rail: SOURCE_RAIL, to_address: ADDRESS, currency: SOURCE_CURRENCY },
    }),
  ),
  vector(
    "two_deposits",
    "A second set of deposit instructions, under event_object_changes. Refused rather than chosen between.",
    event({ event_object_changes: { source_deposit_instructions: { amount: "1.00" } } }),
  ),
]

const expected = {
  intentId: INTENT,
  iban: IBAN,
  address: ADDRESS,
  transferId: TRANSFER,
  amount: AMOUNT,
  currency: CURRENCY,
  funded: FUNDED,
  /** The two the circuit publishes for the payee's side, as the invoice leaves would write them. */
  destinationMinor: minorUnits(AMOUNT),
  destinationCurrency: packCurrency(CURRENCY),
  fundedMinor: minorUnits(FUNDED),
  /** The funding side the circuit publishes off `source_deposit_instructions`. */
  sourcePlaces: SOURCE_PLACES,
  sourceAmount: baseUnits(FUNDED),
  sourceCurrency: packCode(SOURCE_CURRENCY),
  sourceRail: packCode(SOURCE_RAIL),
  stamp: STAMP,
  /** The key the vectors verify under. Committed so the corpus needs no private key to read. */
  publicKeyPem: createPublicKey(BRIDGE.pem).export({ type: "spki", format: "pem" }).toString(),
  ibanHash: ibanHash(IBAN),
  commitment: payoutCommitment(INTENT, { iban: IBAN }),
  depositAddressHash: depositAddressHash(ADDRESS),
  addressLength: ADDRESS.length,
  addressPacked: packStringBound(ADDRESS.toLowerCase(), ADDRESS_MAX_LEN, "address")
    .slice(1)
    .map((f) => `0x${f.toString(16)}`),
  intentPacked: packStringBound(INTENT, INTENT_ID_MAX_LEN, "intent id")
    .slice(1)
    .map((f) => `0x${f.toString(16)}`),
  keyLimbs: {
    bridge: {
      modulus: toLimbs(BRIDGE.public.modulus),
      redc: toLimbs(barrettReduction(BRIDGE.public.modulus)),
    },
    rotated: {
      modulus: toLimbs(ROTATED.public.modulus),
      redc: toLimbs(barrettReduction(ROTATED.public.modulus)),
    },
  },
}

writeFileSync(
  join(OUT, "index.json"),
  `${JSON.stringify({ stamp: STAMP, expected, vectors }, null, 2)}\n`,
)

const bytes = (text: string) => Array.from(Buffer.from(text, "utf-8"))

const wrap = (items: string[], indent: string) => {
  const lines: string[] = []
  let line = indent
  for (const item of items) {
    const next = `${line}${item}, `
    if (next.length > 100) {
      lines.push(line.trimEnd())
      line = `${indent}${item}, `
    } else {
      line = next
    }
  }
  lines.push(line.trimEnd())
  return lines.join("\n")
}

const limbs = (values: string[]) => `[\n${wrap(values, "    ")}\n]`

const witness = (v: Vector) => `/// ${v.note}
/// ${v.signed.length} signed bytes.
pub fn ${v.name}() -> WebhookWitness {
    WebhookWitness {
        signed: BoundedVec::from_array([
${wrap(bytes(v.signed).map(String), "            ")}
        ]),
        signature: ${limbs(v.signature).replace(/\n/g, "\n    ")},
        pubkey: RSAPubkey { modulus: ${
          v.signer === "bridge" ? "MODULUS" : "ROTATED_MODULUS"
        }, redc: ${v.signer === "bridge" ? "REDC" : "ROTATED_REDC"} },
    }
}`

const source = `//! Signed Bridge webhooks, and what the service computes for them.
//!
//! Generated by \`test/vectors/generate.ts\`; edit that, never this. The keys are committed and
//! INSECURE.

use crate::INTENT_ID_MAX_LEN;
use crate::webhook::WebhookWitness;
use zkemail::dkim::RSAPubkey;

pub global MODULUS: [Field; 18] = ${limbs(expected.keyLimbs.bridge.modulus)};
pub global REDC: [Field; 18] = ${limbs(expected.keyLimbs.bridge.redc)};
pub global ROTATED_MODULUS: [Field; 18] = ${limbs(expected.keyLimbs.rotated.modulus)};
pub global ROTATED_REDC: [Field; 18] = ${limbs(expected.keyLimbs.rotated.redc)};

/// \`ibanHash("${IBAN}")\`.
pub global IBAN_HASH: Field = ${expected.ibanHash};
/// \`payoutCommitment("${INTENT}", { iban: "${IBAN}" })\`.
pub global COMMITMENT: Field = ${expected.commitment};
/// \`depositAddressHash("${ADDRESS}")\`.
pub global ADDRESS_HASH: Field = ${expected.depositAddressHash};
pub global ADDRESS_LEN: Field = ${expected.addressLength};
pub global ADDRESS_PACKED: [Field; 3] = ${limbs(expected.addressPacked)};
/// \`${AMOUNT}\` ${CURRENCY.toUpperCase()}, the payee's side.
pub global DESTINATION_MINOR: Field = ${expected.destinationMinor};
pub global DESTINATION_CURRENCY: Field = ${expected.destinationCurrency};
/// \`${FUNDED}\` USDC, the funding side. In every honest vector, never published.
pub global FUNDED_MINOR: Field = ${expected.fundedMinor};
/// \`${FUNDED}\` ${SOURCE_CURRENCY} on ${SOURCE_RAIL}, off the deposit instructions, at ${SOURCE_PLACES} places.
pub global SOURCE_AMOUNT: Field = ${expected.sourceAmount};
pub global SOURCE_CURRENCY: Field = ${expected.sourceCurrency};
pub global SOURCE_RAIL: Field = ${expected.sourceRail};

pub fn intent_id() -> BoundedVec<u8, INTENT_ID_MAX_LEN> {
    BoundedVec::from_array("${INTENT}".as_bytes())
}

${vectors.map(witness).join("\n\n")}
`

writeFileSync(FIXTURES, source)

/** `nargo execute` runs the compact vector out of the box. */
const padded = (values: number[], to: number) => [
  ...values,
  ...Array.from({ length: to - values.length }, () => 0),
]
const compact = vectors[0]!
const compactBytes = bytes(compact.signed)
const prover = [
  `iban_hash = "${expected.ibanHash}"`,
  "",
  "[intent_id]",
  `len = ${INTENT.length}`,
  `storage = [${padded(bytes(INTENT), INTENT_ID_MAX_LEN).join(", ")}]`,
  "",
  "[webhook]",
  `signature = [${compact.signature.map((l) => `"${l}"`).join(", ")}]`,
  "",
  "[webhook.pubkey]",
  `modulus = [${expected.keyLimbs.bridge.modulus.map((l) => `"${l}"`).join(", ")}]`,
  `redc = [${expected.keyLimbs.bridge.redc.map((l) => `"${l}"`).join(", ")}]`,
  "",
  "[webhook.signed]",
  `len = ${compactBytes.length}`,
  `storage = [${padded(compactBytes, SIGNED_MAX_LEN).join(", ")}]`,
  "",
].join("\n")
writeFileSync(join(HERE, "../../Prover.toml"), prover)

console.log(`wrote ${FIXTURES} and ${join(OUT, "index.json")}`)
for (const v of vectors) console.log(`  ${v.name}: ${v.signed.length} signed bytes`)
