/**
 * Build the circuit's witness from a message, after re-verifying it here.
 *
 * The client's word that a message verified is worth nothing — it is the party that benefits from a
 * proof — so the reference verifier runs again, in this process, on the bytes that arrived. That
 * verdict is the gate: no pass, no alignment, no witness.
 *
 * The prover then picks the signature to prove independently, by re-deriving the preimage and
 * checking it against the signer's published key, and asserts that the signature it landed on is
 * the one the reference verified. If those two disagree, one of them is wrong, and the service says
 * so loudly rather than proving whichever it happened to like — a disagreement is a bug to find,
 * never an input to route around.
 */

import { HttpError } from "../httpError.js"
import { deriveAnchors, type Anchors } from "./anchors.js"
import { bodyWitness, canonicalSignedBody, type BodyWitness } from "./body.js"
import { classifyWitness, type ClassifyWitness } from "./candidates.js"
import {
  parseDkimPublicKey,
  signatureLimbs,
  toLimbs,
  barrettReduction,
  type LimbHex,
} from "./limbs.js"
import {
  address,
  aligned,
  domainOf,
  header,
  ibanHash,
  payoutInBody,
  publicKey,
  signatures,
  split,
  verify,
  type Signature,
} from "./oracle.js"
import { signedPreimage, verifySignature, type Preimage } from "./preimage.js"

export interface DkimWitness {
  /** The RSA preimage. `BoundedVec<u8, HEADER_MAX_LEN>` on the circuit side. */
  header: Buffer
  signature: LimbHex[]
  pubkey: { modulus: LimbHex[]; redc: LimbHex[] }
  anchors: Anchors
}

export interface ProveWitness {
  /** Seconds. The service's own clock, never the caller's. */
  now: number
  dkim: DkimWitness
  body: BodyWitness
  classify: ClassifyWitness
  /**
   * Poseidon2 over the IBAN printed under its label in the signed body, to the layout
   * `InvoiceClaim.iban_hash` documents. Zero when the body prints none.
   *
   * The circuit takes this as a private witness and only asserts it is non-zero, so what binds it
   * to the message is this derivation and nothing else. It reads the bytes `bh=` covers, never the
   * delivered ones, so a gateway that appends an account below the signature cannot choose it.
   */
  ibanHash: bigint
}

/** How the signer's key is fetched. Injected so a test can publish a corpus key without DNS. */
export type KeyResolver = (domain: string, selector: string) => Promise<string | null>

const dnsKeyResolver: KeyResolver = (domain, selector) =>
  publicKey(domain, selector).catch(() => null)

const refuse = (reason: string, status = 422): HttpError =>
  new HttpError(status, reason, { details: { reason } })

interface Chosen {
  index: number
  sig: Signature
  preimage: Preimage
  pem: string
  modulus: bigint
  canonical: Buffer
}

/**
 * The first signature that both hashes and verifies, applying the reference's own skip rules so the
 * two land on the same one. An `l=` tag lets content be appended after signing and an expired `x=`
 * is not a live signature; neither is proved, and neither stops a later signature being tried.
 */
async function chooseSignature(
  rawBlock: string,
  body: string,
  sigs: Signature[],
  now: number,
  resolveKey: KeyResolver,
): Promise<Chosen | null> {
  for (const [index, sig] of sigs.entries()) {
    if (sig.l) continue
    if (sig.x && sig.x < now) continue

    let canonical: Buffer
    try {
      canonical = canonicalSignedBody(body, sig).canonical
    } catch {
      continue
    }

    const published = await resolveKey(sig.d, sig.s)
    if (!published) continue

    let pem: string
    let modulus: bigint
    try {
      const parsed = parseDkimPublicKey(published)
      pem = parsed.pem
      modulus = parsed.modulus
    } catch {
      continue
    }

    const preimage = signedPreimage(rawBlock, sig, index)
    if (!verifySignature(preimage.bytes, Buffer.from(sig.b, "base64"), pem)) continue

    return { index, sig, preimage, pem, modulus, canonical }
  }
  return null
}

export async function buildWitness(
  raw: Uint8Array,
  now: number,
  resolveKey: KeyResolver = dnsKeyResolver,
): Promise<ProveWitness> {
  const msg = split(raw)
  if (!msg) throw refuse("unparseable message")

  const fromDomain = domainOf(address(header(msg.headers, "From")))
  if (!fromDomain) throw refuse("message carries no From address")

  const verdict = await verify(raw, fromDomain)
  if (!verdict) throw refuse("no DKIM signature")
  if (!verdict.ok) throw refuse(verdict.reason)
  // An unaligned pass is the signing platform's word, not the payee's, and the claim names a payee.
  if (!verdict.aligned) throw refuse("signing domain is not aligned with the From domain")

  const rawBlock = Buffer.from(raw)
    .toString("latin1")
    .split(/\r?\n\r?\n/)[0]!
  const chosen = await chooseSignature(rawBlock, msg.body, signatures(msg.headers), now, resolveKey)

  // The reference verified something this prover cannot reproduce. Refusing is the only honest
  // answer: proving a different signature would bind a claim the scanner never saw.
  if (!chosen) throw refuse("prover disagrees with the reference verifier", 500)
  if (chosen.sig.d !== verdict.signingDomain || chosen.sig.s !== verdict.selector) {
    throw refuse("prover and reference verifier chose different signatures", 500)
  }

  let anchors: Anchors
  let body: BodyWitness
  let classify: ClassifyWitness
  try {
    anchors = deriveAnchors(chosen.preimage, chosen.sig)
    body = bodyWitness(chosen.canonical, chosen.sig.bh)
    classify = classifyWitness(chosen.canonical)
  } catch (err) {
    throw refuse(err instanceof Error ? err.message : "witness rejected")
  }

  // The domain the alignment was judged on must be the one the circuit will read out of `header`.
  if (anchors.fromDomainValue !== fromDomain || !aligned(chosen.sig.d, anchors.fromDomainValue)) {
    throw refuse("the signed From domain is not the one the message declares", 500)
  }
  if (anchors.expiry !== 0 && anchors.expiry < now) throw refuse("signature expired")

  const payout = payoutInBody(chosen.canonical.toString("latin1"))

  return {
    now,
    // A UK invoice prints a sort code and an account number and no IBAN, so there is nothing here
    // to bind and the proof carries zero. Such a proof says what the total is and nothing about
    // where it goes; binding that pair needs its own hash and its own circuit input.
    ibanHash: payout?.iban ? BigInt(ibanHash(payout.iban.value)) : 0n,
    dkim: {
      header: chosen.preimage.bytes,
      signature: signatureLimbs(Buffer.from(chosen.sig.b, "base64")),
      pubkey: {
        modulus: toLimbs(chosen.modulus),
        redc: toLimbs(barrettReduction(chosen.modulus)),
      },
      anchors,
    },
    body,
    classify,
  }
}
