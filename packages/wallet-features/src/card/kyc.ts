import type { AcceptedTerms, KycProof } from "@obsidion/card/types"

/**
 * The zkPassport hand-off. The SDK's QR and verify steps are not wired: this builds the `kycProof`
 * object the card-api takes, from the proof the SDK would return. The scope commits to the
 * application, so the proof cannot be reused for another one. `verifier: "test"` marks the stand-in
 * that the local Card System accepts; a production build never sets it.
 */
export function stubKycProof(applicationHash: string): KycProof {
  return { proof: "0x00", scope: applicationHash, verifier: "test" }
}

/** The disclosures acceptance record: which version and when. */
export function acceptance(version: string, nowMs: number): AcceptedTerms {
  return { version, at: new Date(nowMs).toISOString() }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const PHONE = /^\+[1-9]\d{6,14}$/

export type DetailsError = "email" | "phone" | "terms"

/** What is wrong with the details form, in the order the form shows it. */
export function detailsErrors(input: {
  email: string
  phone: string
  accepted: boolean
}): DetailsError[] {
  const out: DetailsError[] = []
  if (!EMAIL.test(input.email.trim())) out.push("email")
  if (!PHONE.test(input.phone.replace(/[\s-]/g, ""))) out.push("phone")
  if (!input.accepted) out.push("terms")
  return out
}

/** The phone number as the card-api takes it: country code and digits only. */
export const normalizePhone = (phone: string) => phone.replace(/[\s-]/g, "")
