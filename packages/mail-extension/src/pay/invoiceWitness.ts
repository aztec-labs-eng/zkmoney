/** Build the dedicated escrow's complete witness in the browser, including the PDF lanes. */
import {
  binaryToBytes,
  canonicalizeBody,
  parseCanonicalization,
  split,
  verifyMessage,
} from "@obsidion/mail-core"
import { attachmentOpen, attachmentProofs, planPages } from "../prove/attachment"
import { flattenCandidates } from "../prove/tree/candidates"
import { foldClaims } from "../prove/tree/claim"
import { dkimKeyHashOf, dkimWitnessFields, modulusOf } from "../prove/tree/dkim"
import { planLeaves } from "../prove/tree/plan"
import { pdfPayload, pdfEnvelope } from "../prove/tree/payload"
import { assertBoundBody, planBoundLeaves } from "../prove/tree/boundOrchestrate"
import { readBoundClaim } from "../prove/tree/bound"
import { pdfV3Capsules } from "../prove/tree/pdfCapsules"
import { assertSignedPdfMime } from "../prove/tree/mimeAnchor"
import { payeeDomainHash } from "../prove/tree/sender"
import { invoiceCapsules, invoiceExtras, type AttachmentKeys } from "../prove/tree/witness"
import type { StoredProof } from "../prove/queue/store"

export async function browserInvoiceWitness(args: {
  raw: string
  proof: StoredProof
  payeeDomain: string
  /** For cached proofs made before keys were stored alongside PDF lanes. */
  readAttachmentKeys: () => Promise<AttachmentKeys>
}) {
  const raw = Uint8Array.from(atob(args.raw.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  )
  const verification = await verifyMessage(raw)
  const winner = verification.signatures.find((s) => s.outcome === "verified-and-aligned")
  if (
    verification.outcome !== "verified-and-aligned" ||
    !verification.preimage ||
    !verification.signedBody ||
    !winner?.signingDomain
  ) {
    throw new Error(`The invoice signature does not verify: ${verification.reason}`)
  }
  if (verification.fromDomain?.toLowerCase() !== args.payeeDomain.toLowerCase()) {
    throw new Error("The invoice is from another supplier")
  }
  const mode = parseCanonicalization(winner.tags?.canonicalization ?? null)?.body ?? "simple"
  const body = binaryToBytes(canonicalizeBody(verification.signedBody, mode))
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", body)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("")
  const rootHeaders = split(raw)?.headers ?? ""
  const payload = pdfPayload(rootHeaders, body)
  const bound = args.proof.boundBody
  if (payload && (!bound || args.proof.format !== "pdf-bound-v3" || !args.proof.attachment))
    throw new Error("The PDF proof needs to be regenerated with complete file binding")
  if (!payload && (bound || args.proof.attachment || args.proof.format))
    throw new Error("The proof claims a PDF absent from the signed message")
  const whole = bound
    ? readBoundClaim(bound.root.publicInputs).range
    : foldClaims(args.proof.leaves.map((leaf) => leaf.claim))
  if (bound && payload) {
    assertSignedPdfMime(verification.preimage.header, rootHeaders)
    pdfEnvelope(body, payload)
    assertBoundBody(
      readBoundClaim(bound.root.publicInputs),
      payload,
      body.length,
      new Uint8Array(await crypto.subtle.digest("SHA-256", body)),
      args.proof.leaves.length,
    )
  }
  const provedDigest = whole.bodyDigest
    .map((half) => BigInt(half).toString(16).padStart(32, "0"))
    .join("")
  if (digest !== provedDigest || digest !== args.proof.bodyDigest)
    throw new Error("The proof covers another email body")
  const plan = bound ? planBoundLeaves(body, payload ?? undefined) : planLeaves(body)
  if (plan.chunks.length !== args.proof.leaves.length)
    throw new Error("The proof has missing email leaves")
  const now = Math.floor(Date.now() / 1000)
  const extras = bound ? {
    now,
    dkim: await dkimWitnessFields(verification.preimage),
    candidates: [] as string[],
  } : await invoiceExtras(
    verification.preimage,
    body,
    plan,
    whole,
    now,
  )
  const pdf = args.proof.attachment ? attachmentProofs(args.proof.attachment) : null
  if (args.proof.attachment && !pdf)
    throw new Error(
      `The PDF proof is incomplete. ${attachmentOpen(args.proof.attachment).join("; ")}`,
    )
  const pages = args.proof.attachment?.pages
  const expectedSender = payeeDomainHash(args.payeeDomain)
  if (
    BigInt(whole.senderCommit) !== expectedSender &&
    !(pdf && pages?.proved && BigInt(pages.proof.senderCommit) === expectedSender)
  ) {
    throw new Error("The proof does not name this supplier in the email or PDF")
  }
  const keys = pdf ? args.proof.attachmentKeys ?? (await args.readAttachmentKeys()) : undefined
  let candidates = extras.candidates
  if (pdf) {
    candidates = args.proof.attachmentCandidates ?? (await recoverPageCandidates())
  }
  return {
    ...extras,
    candidates,
    leafCount: args.proof.leaves.length,
    ...(pdf ? { pageRootCount: pdf.roots.length } : {}),
    ...(pdf ? { format: "pdf-bound-v3" as const } : {}),
    capsules:
      pdf && bound && keys
        ? pdfV3Capsules(bound, pdf, keys)
        : invoiceCapsules(args.proof.leaves, args.proof.keys),
    dkimKeyHash: dkimKeyHashOf(
      winner.signingDomain,
      await modulusOf(verification.preimage.publicKey),
    ).toString(),
  }

  async function recoverPageCandidates(): Promise<string[]> {
    if (!payload) throw new Error("The proved PDF is missing from the signed message")
    const planned = await planPages(payload.bytes, args.payeeDomain)
    return flattenCandidates(
      planned.pages.flatMap((page) => page.leaves.flatMap((leaf) => leaf.candidates)),
    )
  }
}
