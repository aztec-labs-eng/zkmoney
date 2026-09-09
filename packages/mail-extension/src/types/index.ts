/**
 * The contracts every lane in this package shares.
 *
 * One definition per concept lives here and nowhere else. The lane modules re-export what they use
 * so `src/invoice`, `src/ui` and `src/pay` stay the import path callers reach for, but
 * none of them declares a shape of its own for anything below.
 */

// The signature vocabulary lives in @obsidion/mail-core, with the one verifier that produces it.
export type {
  BodyHashStatus,
  DkimAlignment,
  DkimOutcome,
  DkimResult,
  DkimResultBase,
  DkimSignatureTags,
  DkimSummaryOutcome,
  DkimVerification,
  SenderVerification,
} from "@obsidion/mail-core"
export { isVerifiedSender } from "@obsidion/mail-core"

export type { RepairKind, RepairResult } from "./repair"
export { REPAIR_LADDER } from "./repair"

export type {
  ExtractedInvoice,
  InvoiceAnchor,
  InvoiceAnchors,
  InvoiceConfidence,
  InvoiceFieldName,
  InvoiceOrigin,
} from "./invoice"
export { isStructuredAnchor, isStructuredInvoice } from "./invoice"

export type { InvoiceRow, PayeeHistory, UnverifiedOutcome, VerificationResult } from "./digest"

export type { CurrencyCode, DecimalString, Money } from "./money"
export { decimalString, isDecimalString, isNegative, tryDecimalString } from "./money"

export type {
  Base64String,
  ByteRange,
  DkimClaimPublicInputs,
  DkimClaimWitness,
  FieldHex,
  InvoicePreimages,
  ProofCircuit,
  ProofRefusal,
  ProofRequest,
  ProofResult,
  SignedHeaderOffsets,
} from "./proof"
export { DKIM_CLAIM_PUBLIC_INPUTS } from "./proof"
