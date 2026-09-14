/** Synthetic public data only. No fixture is an invoice from the private corpus. */
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { FILE_SEED } from "../../src/prove/objects/constants"
import { fileAbsorb, NO_CARRY } from "../../src/prove/objects/state"
import { windowCommit } from "../../src/prove/inflate/claim"
import { fromPublicInputs } from "../../src/prove/tree/claim"
import {
  CLAIM_FIELDS,
  LEAF_PROOF_SIZE,
  VKEY_SIZE,
  CAND_CHAIN_SEED,
  KIND_FINAL,
} from "../../src/prove/tree/constants"
import { boundFields, type BoundBodyClaim, type BoundBodyProof } from "../../src/prove/tree/bound"
import { toField } from "../../src/prove/tree/field"
import { pdfPayload, pdfEnvelope } from "../../src/prove/tree/payload"
import { digest, packDigest, SHA256_IV } from "../../src/prove/tree/sha256"
import { zeroBackHalo, zeroFwdHalo } from "../../src/prove/page/commit"
import { MIME_TRANSPORT_PROFILE } from "../../src/prove/tree/bound"
import { mimeStateCommit } from "../../src/prove/tree/mime"
export function canonicalPdfMessage(
  pdf = new TextEncoder().encode("%PDF-1.4\nsynthetic fixture\n%%EOF"),
) {
  const boundary = "proof_boundary"
  const filename = "synthetic.pdf"
  const encoded = Buffer.from(pdf)
    .toString("base64")
    .match(/.{1,76}/g)!
    .join("\r\n")
  const bodyText = `--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n\r\n--${boundary}\r\nContent-Type: application/pdf; name="${filename}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${filename}"\r\n\r\n${encoded}\r\n--${boundary}--\r\n`
  const headers = `Content-Type: multipart/mixed; boundary="${boundary}"`
  const body = new TextEncoder().encode(bodyText)
  const payload = pdfPayload(headers, body)!
  return { headers, bodyText, body, payload }
}
export const proofFields = () => Array<string>(LEAF_PROOF_SIZE).fill(toField(9))
export const keyFixture = (n = 1) => {
  const fields = Array<string>(VKEY_SIZE).fill(toField(n))
  return { fields, hash: toField(poseidon2Hash(fields.map(BigInt))) }
}
export function boundFixture() {
  const message = canonicalPdfMessage()
  const { body, payload } = message
  const range = fromPublicInputs(Array(CLAIM_FIELDS).fill(toField(0)))
  Object.assign(range, {
    byteLen: body.length,
    chunkCount: 1,
    kind: KIND_FINAL,
    shaStateIn: Array.from(SHA256_IV),
    bodyDigest: packDigest(digest(body)).map(toField),
    candChainIn: toField(CAND_CHAIN_SEED),
    candChainOut: toField(CAND_CHAIN_SEED),
    backHaloCommit: toField(zeroBackHalo()),
    fwdHaloCommit: toField(zeroFwdHalo()),
  })
  const keys = [1, 2, 3, 4].map(keyFixture)
  const envelope = pdfEnvelope(body, payload)
  const [state, carry] = fileAbsorb(FILE_SEED, NO_CARRY, payload.bytes, payload.bytes.length)
  const claim: BoundBodyClaim = {
    range,
    payloadStart: payload.start,
    payloadEnd: payload.end,
    mimeBoundaryCommit: toField(
      windowCommit(0x6d696d6562n, Uint8Array.from(envelope.boundary), 70, envelope.boundary_len),
    ),
    decodeIn: { phase: 0, sextet: 0, padding: 0 },
    decodeOut: { phase: 0, sextet: 0, padding: 2 },
    stateIn: toField(FILE_SEED),
    carryIn: { value: toField(0), len: 0 },
    countIn: 0,
    stateOut: toField(state),
    carryOut: { value: toField(carry.value), len: carry.len },
    countOut: payload.bytes.length,
    keyHashes: keys.map((key) => key.hash),
    transportProfile: MIME_TRANSPORT_PROFILE,
    mimeStateInCommit: mimeStateCommit(envelope.initial),
    mimeStateOutCommit: mimeStateCommit(envelope.final),
  }
  const proof: BoundBodyProof = {
    root: { claim, publicInputs: boundFields(claim), proofFields: proofFields(), isNode: false },
    keys,
    leafCount: 1,
    nodeCount: 0,
  }
  return { ...message, claim, proof }
}
