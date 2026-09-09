/**
 * Real Ed25519-signed DUE events, and what the service says about them.
 *
 * The circuit and `packages/backend/invoice-scanner/src/pay/dueAttestation.ts` have to agree about
 * which bytes are the IBAN, which are the funding address, and how both pack into fields. Two sides
 * that pack the same string into different slots produce two numbers the escrow reports as a proof
 * mismatch and nothing else, so the agreement is generated here from the service's own functions
 * and asserted by `test/dueAttestation.test.ts` rather than restated by hand.
 *
 * `pnpm tsx test/vectors/generate.ts` from the circuit directory. The keys beside this file are
 * committed on purpose: a vector is only reproducible if the key that signed it is.
 */

import { createPublicKey, sign as signBytes } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  BODY_MAX_LEN,
  dueKeyBytes,
  dueKeyHash,
  packedDepositAddress,
  verifyDueAttestation,
} from "../../../../../backend/invoice-scanner/src/pay/dueAttestation.js"
import {
  ADDRESS_MAX_LEN,
  ibanHash,
  depositAddressHash,
} from "../../../../../backend/invoice-scanner/src/pay/payoutAttestation.js"
import { toFieldHex } from "../../../../../backend/invoice-scanner/src/pay/fields.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = resolve(HERE, "out")

const KEY = readFileSync(resolve(HERE, "testKey.INSECURE.pem"), "utf-8")
const ROTATED = readFileSync(resolve(HERE, "rotatedKey.INSECURE.pem"), "utf-8")

const IBAN = "DE89370400440532013000"
const ADDRESS = "0x2Fdb8B341f6c26Ee829455A9F25c83F037beb684"
/** The payer's own wallet. Present on every crypto-funded transfer, and never what is pinned. */
const SENDER = "0x5E0A056C529b8c9bbd54728C22641b5E9b43E4Ec"
const TRANSFER_ID = "tf_01JQZ8K3M7N2P5R8T1V4X6Y9AB"
const AMOUNT = "1250.00"

/** The funding instruction on a crypto-funded transfer. Widened by the vectors that refuse. */
const INSTRUCTIONS = {
  details: { address: ADDRESS, schema: "evm" },
  kind: "disposable_account",
}

/**
 * A DUE `transfer.status_changed` body, keyed and ordered the way real deliveries are: `data` is
 * the whole transfer, and every nested `details` object carries its keys in byte order. That
 * ordering is what makes the funding address reachable by one path literal, so a vector that
 * invented its own order would prove the rule against bytes DUE never sends. The shape is checked
 * against real captures in `packages/backend/invoice-scanner/test/dueDeliveredWebhook.test.ts`.
 */
function event(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: "wh_evt_01JQZ8K3M7N2P5R8T1V4X6Y9AB",
    type: "transfer.status_changed",
    data: {
      id: TRANSFER_ID,
      ownerId: "acct_98765ABCDE",
      status: "awaiting_funds",
      source: {
        amount: AMOUNT,
        fee: "2.50",
        totalFee: "2.50",
        currency: "USDC",
        rail: "base-sepolia",
        details: { address: SENDER, schema: "evm" },
      },
      destination: {
        amount: "1247.50",
        fee: "2.50",
        totalFee: "2.50",
        currency: "EUR",
        rail: "sepa",
        id: "rcp_QWERTY98765",
        label: "Acme Supplies GmbH",
        details: {
          IBAN: IBAN,
          accountType: "business",
          companyName: "Acme Supplies GmbH",
          schema: "bank_sepa",
        },
        memo: "Invoice 2026-0417",
      },
      fxRate: 0.998,
      fxMarkup: 30,
      transferInstructions: INSTRUCTIONS,
      createdAt: "2026-09-09T12:00:00Z",
      expiresAt: "2026-09-09T14:00:00Z",
      ...over,
    },
    occurredAt: "2026-09-09T12:00:00Z",
    attemptedAt: "2026-09-09T12:00:00Z",
  })
}

const sign = (body: string, pem: string) =>
  signBytes(null, Buffer.from(body, "utf8"), pem).toString("hex")

// --- Ed25519 point decompression, so the circuit can take affine coordinates -------------------
//
// A PEM carries the compressed public key and a signature carries a compressed R. The circuit works
// in affine (x, y) over Fq, so the x recovered here is a witness the circuit re-checks with
// `assert_is_on_curve`. Getting it wrong makes a proof fail, never pass.

const P = (1n << 255n) - 19n
const modp = (a: bigint) => ((a % P) + P) % P
const powp = (b: bigint, e: bigint) => {
  let r = 1n
  let x = modp(b)
  let n = e
  while (n > 0n) {
    if (n & 1n) r = (r * x) % P
    x = (x * x) % P
    n >>= 1n
  }
  return r
}
const D = modp(-121665n * powp(121666n, P - 2n))
const SQRT_M1 = powp(2n, (P - 1n) / 4n)

function decompress(bytes: Uint8Array): { x: bigint; y: bigint } {
  const le = Buffer.from(bytes)
  const sign = (le[31]! >> 7) & 1
  le[31] = le[31]! & 0x7f
  let y = 0n
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(le[i]!)

  const y2 = modp(y * y)
  const u = modp(y2 - 1n)
  const v = modp(modp(D * y2) + 1n)
  let x = modp(modp(u * powp(v, 3n)) * powp(modp(u * powp(v, 7n)), (P - 5n) / 8n))

  const vx2 = modp(v * modp(x * x))
  if (vx2 !== modp(u)) {
    if (vx2 === modp(-u)) x = modp(x * SQRT_M1)
    else throw new Error("public key is not a curve point")
  }
  if (x === 0n && sign === 1) throw new Error("x is zero with a set sign bit")
  if (Number(x & 1n) !== sign) x = modp(P - x)
  return { x, y }
}

/** bignum takes 120-bit limbs, least significant first. */
function limbs(value: bigint): string[] {
  const mask = (1n << 120n) - 1n
  return [value & mask, (value >> 120n) & mask, (value >> 240n) & mask].map(
    (l) => `0x${l.toString(16)}`,
  )
}

const publicPem = createPublicKey(KEY).export({ format: "pem", type: "spki" }).toString()
const rotatedPem = createPublicKey(ROTATED).export({ format: "pem", type: "spki" }).toString()

const pubkey = decompress(dueKeyBytes(publicPem))

// --- The vectors -------------------------------------------------------------------------------

const happy = event()

const vectors = [
  { name: "valid", body: happy, key: KEY, note: "the statement this circuit exists to prove" },
  {
    name: "signed by a rotated key",
    body: happy,
    key: ROTATED,
    note: "verifies under its own key, so the registry admission is what refuses it",
  },
  {
    name: "two IBANs",
    body: event({
      destination: {
        details: { schema: "bank_sepa", IBAN: IBAN },
        other: { schema: "bank_sepa", IBAN: "FR1420041010050500013M02606" },
      },
    }),
    key: KEY,
    note: "a second key would let the prover choose which account it proved",
  },
  {
    name: "no funding address",
    body: event({
      transferInstructions: {
        details: { accountNumber: "000026346", schema: "bank_uk", sortCode: "040392" },
        kind: "details",
        memo: "217113",
      },
    }),
    key: KEY,
    note: "the fiat path funds a bank account, so there is no address to pin",
  },
  {
    name: "an address DUE keeps",
    body: event({
      transferInstructions: { details: { address: ADDRESS, schema: "evm" }, kind: "treasury" },
    }),
    key: KEY,
    note: "an address not issued per transfer is no replay bound, so nullifying it burns an account",
  },
].map((v) => ({ name: v.name, note: v.note, body: v.body, signature: sign(v.body, v.key) }))

const tampered = {
  ...vectors[0]!,
  name: "tampered body",
  body: happy.replace(IBAN, "FR14200410105"),
}

const attestation = verifyDueAttestation({
  webhook: { rawBody: happy, signature: vectors[0]!.signature },
  duePublicKey: publicPem,
  iban: IBAN,
})

const packed = packedDepositAddress(ADDRESS)

const expected = {
  iban: IBAN,
  address: ADDRESS,
  transferId: TRANSFER_ID,
  amount: AMOUNT,
  bodyLength: Buffer.byteLength(happy, "utf8"),
  bodyMaxLen: BODY_MAX_LEN,
  addressMaxLen: ADDRESS_MAX_LEN,
  publicKeyPem: publicPem,
  rotatedKeyPem: rotatedPem,
  dueKeyHash: dueKeyHash(publicPem),
  ibanHash: ibanHash(IBAN),
  depositAddressHash: depositAddressHash(ADDRESS),
  addressLength: packed[0]!.toString(),
  addressPacked: packed.slice(1).map((f) => toFieldHex(f)),
  publicInputs: attestation.publicInputs,
  /** The affine point the circuit takes, recovered from the compressed key in the PEM. */
  pubkey: { x: limbs(pubkey.x), y: limbs(pubkey.y) },
}

mkdirSync(OUT, { recursive: true })
writeFileSync(
  resolve(OUT, "index.json"),
  `${JSON.stringify({ expected, vectors: [...vectors, tampered] }, null, 2)}\n`,
)

// Prover.toml for the happy path, so `nargo execute` runs the real statement.
const sig = Buffer.from(vectors[0]!.signature, "hex")
const R = decompress(sig.subarray(0, 32))
let s = 0n
for (let i = 63; i >= 32; i--) s = (s << 8n) | BigInt(sig[i]!)

const bodyBytes = [...Buffer.from(happy, "utf8")]
const toml = [
  `# Generated by test/vectors/generate.ts. Do not edit.`,
  `pubkey_x = [${limbs(pubkey.x)
    .map((l) => `"${l}"`)
    .join(", ")}]`,
  `pubkey_y = [${limbs(pubkey.y)
    .map((l) => `"${l}"`)
    .join(", ")}]`,
  `sig_point_x = [${limbs(R.x)
    .map((l) => `"${l}"`)
    .join(", ")}]`,
  `sig_point_y = [${limbs(R.y)
    .map((l) => `"${l}"`)
    .join(", ")}]`,
  `sig_scalar = "0x${s.toString(16)}"`,
  ``,
  `[body]`,
  `len = ${bodyBytes.length}`,
  `storage = [${[...bodyBytes, ...Array(BODY_MAX_LEN - bodyBytes.length).fill(0)].join(", ")}]`,
  ``,
].join("\n")
writeFileSync(resolve(HERE, "../../Prover.toml"), toml)

console.log(`${vectors.length + 1} vectors, body ${expected.bodyLength} bytes`)
console.log(`iban_hash            ${expected.ibanHash}`)
console.log(`deposit_address_hash ${expected.depositAddressHash}`)
console.log(`due_key_hash         ${expected.dueKeyHash}`)
