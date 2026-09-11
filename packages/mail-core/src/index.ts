/**
 * mail-core: DKIM verification with DMARC alignment, inbound-gateway body repair, MIME parsing and
 * the classifier that picks an invoice's payable total.
 *
 * Pure TypeScript. Everything the platform has to supply is injected — hashing and RSA through
 * `MailCoreCrypto`, DNS through `fetch` — so the same code runs in a browser extension, a service
 * worker and a Node process without branching on which one it is in.
 *
 * There is one verifier here and it is `verifyMessage`. `verdict.ts` projects it for a caller that
 * already holds the domain the mail should have come from; nothing reimplements it.
 */

export { webCrypto } from "./crypto"
export type { MailCoreCrypto, RsaVerification } from "./crypto"

export {
  binaryToBytes,
  bytesToBinary,
  decodeBase64,
  decodeBase64Url,
  encodeBase64,
  equalBytes,
} from "./bytes"

export { parseMessage, headersNamed } from "./message"
export type { ParsedMessage, RawHeader } from "./message"

export { address, domainOf, header, split, textParts } from "./mime"
export type { Message } from "./mime"

export {
  parseDkimSignature,
  parseSignedHeaderList,
  parseTagList,
  signatures,
  stripSignatureValue,
} from "./tags"
export type { Signature, SignatureParseResult, TagListResult } from "./tags"

export {
  canonicalizeBody,
  canonicalizeHeaderField,
  normaliseEol,
  parseCanonicalization,
} from "./canonicalize"
export type { Canonicalization, CanonicalizationPair } from "./canonicalize"

export { matchBody, repairCandidates } from "./repair"
export { wasRebuilt } from "./rebuilt"
export type { Repair } from "./repair"

export { CLOUDFLARE_DOH, GOOGLE_DOH, lookupKeyRecord, parseKeyRecord, publicKey } from "./dns"
export type { DkimKeyRecord, DohOptions, KeyRecordLookup } from "./dns"

export { organizationalDomain } from "./psl"
export type { PublicSuffixMatch, PublicSuffixSection } from "./psl"
export { PSL_COMMIT, PSL_VERSION } from "./pslData"

export { FREEMAIL_DOMAINS, isFreemail } from "./freemail"

export { checkAlignment, extractFromDomain, senderVerification } from "./alignment"
export type { FromDomainResult } from "./alignment"

export {
  ambiguous,
  candidates,
  classify,
  classifyCandidates,
  decimal,
  decimalScore,
  features,
  MIN_MARGIN,
  reference,
  REPEATS_CAP,
  documentCurrency,
  LABELS,
  LABEL_GAP,
  LABEL_WINDOW,
  EMPH_WINDOW,
  score,
  WEIGHTS,
} from "./classify"
export type { Candidate, Features, Pick } from "./classify"

export { verifyMessage, coversHeader } from "./verify"
export type { KeyLookup, VerifyOptions } from "./verify"

export { aligned, signedBody, verify } from "./verdict"
export type { VerifyResult } from "./verdict"

export { isVerifiedSender } from "./types"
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
  SignedPreimage,
} from "./types"

export { completePayout, formatIban, parseIban, payoutInBody, preferredDestination } from "./payout"
export type {
  Iban,
  PayoutAddress,
  PayoutDetails,
  PayoutFallback,
  PayoutHints,
  UkAccount,
} from "./payout"
