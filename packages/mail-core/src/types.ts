/**
 * The signature verdict, and the only definition of it in this package.
 *
 * A DKIM pass attests to the `d=` domain. For invoice mail that is usually an ESP — amazonses.com,
 * sendgrid.net, mailgun.org — so a pass alone says a customer of that platform sent the mail, not
 * which one. Alignment between `d=` and the From domain is what makes the claim about a payee
 * sound, and it is checked organizationally against the Public Suffix List. An unaligned signature
 * is never a verified payee, and `verified-and-aligned` is the only outcome that may be shown as
 * one.
 *
 * Gmail's own `Authentication-Results` header is not an input to any of this. It is a claim by the
 * message store about work someone else did.
 */

export type DkimOutcome =
  /** Signature verified and `d=` is organizationally aligned with the From domain. */
  | "verified-and-aligned"
  /** Signature verified, but `d=` belongs to someone else. Not evidence about the From domain. */
  | "verified-but-unaligned"
  /** The selector is gone from DNS. Expected for old mail; not evidence of tampering. */
  | "selector-missing"
  /** Body hash or signature did not match. The mail was altered or forged after signing. */
  | "hash-mismatch"
  /** `l=` present, so the signature covers only a prefix of the body. Refused outright. */
  | "rejected-l-tag"
  /** `x=` has passed. */
  | "expired"
  /** ed25519, rsa-sha1, or a key too weak to mean anything. */
  | "unsupported-algorithm"
  /** The signature, the key record, or the From header could not be parsed or trusted. */
  | "malformed"
  /** The DNS lookup itself failed. Deliberately not folded into `selector-missing`. */
  | "dns-error"

/** Adds the case where there was nothing to check. */
export type DkimSummaryOutcome = DkimOutcome | "no-signature"

/**
 * Checked without the key, so a match proves nothing on its own: whoever rewrites the body rewrites
 * `bh=` with it. A mismatch is a real signal, and is reported even when no key was found.
 */
export type BodyHashStatus = "match" | "mismatch" | "not-checked"

/** DKIM-Signature tag list (RFC 6376 3.5), values verbatim. */
export interface DkimSignatureTags {
  /** `v=` */
  readonly version: string | null
  /** `a=` */
  readonly algorithm: string | null
  /** `c=` */
  readonly canonicalization: string | null
  /** `d=` */
  readonly domain: string | null
  /** `s=` */
  readonly selector: string | null
  /** `h=` */
  readonly signedHeaders: string | null
  /** `bh=` */
  readonly bodyHash: string | null
  /** `b=` */
  readonly signature: string | null
  /** `l=`. Present means the signature covers only a prefix of the body. Always rejected. */
  readonly bodyLength: string | null
  /** `x=` */
  readonly expiry: string | null
  /** `t=` */
  readonly timestamp: string | null
  /** `i=` */
  readonly identity: string | null
  /** `q=` */
  readonly queryMethods: string | null
  /** Every tag, including ones with no field above. */
  readonly all: ReadonlyMap<string, string>
}

export interface DkimAlignment {
  readonly aligned: boolean
  /** strict: `d=` equals the From domain. relaxed: same organizational domain. */
  readonly mode: "strict" | "relaxed" | "none"
  readonly fromDomain: string
  readonly signingDomain: string
  readonly fromOrganizational: string
  readonly signingOrganizational: string
  /**
   * True when the organizational domains rested on the list's `*` default because no rule matched
   * the suffix. A relaxed verdict carrying this flag is a guess, and callers must not present it
   * as a confident one.
   */
  readonly approximated: boolean
}

/** Carried by every outcome, however early the check stopped. */
export interface DkimResultBase {
  readonly reason: string
  /** `d=`. Null only when the tag list did not parse. */
  readonly signingDomain: string | null
  /** The From domain a reader is shown. Null when the header was absent or ambiguous. */
  readonly fromDomain: string | null
  /** `s=` */
  readonly selector: string | null
  /** `a=` */
  readonly algorithm: string | null
  readonly tags: DkimSignatureTags | null
  readonly alignment: DkimAlignment | null
  readonly bodyHash: BodyHashStatus
  /** Names the reconstruction that made the body hash verify; null when none was applied. */
  readonly repair: string | null
  /** `t=y` on the key record: the domain asks verifiers not to act on results for it. */
  readonly testingMode: boolean
  /** DoH AD flag. False means the key record is only as trustworthy as the resolver. */
  readonly dnssecValidated: boolean
  /** Set only on `hash-mismatch`. */
  readonly mismatchAt?: "body" | "signature"
  /** Set only on `rejected-l-tag`: the `l=` value that earned the refusal. */
  readonly bodyLength?: string
  /** Set only on `expired`: `x=` in unix seconds. */
  readonly expiresAt?: number
}

/** One DKIM-Signature header, evaluated. Discriminated on `outcome`. */
export type DkimResult =
  | (DkimResultBase & {
      readonly outcome: "verified-and-aligned"
      readonly signingDomain: string
      readonly fromDomain: string
      readonly selector: string
      readonly tags: DkimSignatureTags
      readonly alignment: DkimAlignment
    })
  | (DkimResultBase & {
      readonly outcome: "verified-but-unaligned"
      readonly signingDomain: string
      readonly fromDomain: string
      readonly selector: string
      readonly tags: DkimSignatureTags
      readonly alignment: DkimAlignment
    })
  | (DkimResultBase & {
      readonly outcome: "selector-missing"
      readonly signingDomain: string
      readonly selector: string
      readonly tags: DkimSignatureTags
    })
  | (DkimResultBase & {
      readonly outcome: "hash-mismatch"
      readonly mismatchAt: "body" | "signature"
      readonly tags: DkimSignatureTags
    })
  | (DkimResultBase & {
      readonly outcome: "rejected-l-tag"
      readonly bodyLength: string
      readonly tags: DkimSignatureTags
    })
  | (DkimResultBase & {
      readonly outcome: "expired"
      readonly expiresAt: number
      readonly tags: DkimSignatureTags
    })
  | (DkimResultBase & { readonly outcome: "unsupported-algorithm" })
  | (DkimResultBase & { readonly outcome: "malformed" })
  | (DkimResultBase & {
      readonly outcome: "dns-error"
      readonly signingDomain: string
      readonly selector: string
    })

/** Every signature on one message, plus the verdict the message as a whole earns. */
/**
 * The bytes one signature was made over, and the key that verified them.
 *
 * A circuit proving the signature needs the preimage itself, not the message: every pointer it
 * takes indexes into these bytes. Carried only where a signature verified.
 */
export interface SignedPreimage {
  /** The RSA preimage, one character per byte. */
  readonly header: string
  readonly signature: Uint8Array
  /** SPKI DER of the key that verified it. */
  readonly publicKey: Uint8Array
}

export interface DkimVerification {
  /** The best outcome any signature reached. Aligned passes win; nothing else promotes a message. */
  readonly outcome: DkimSummaryOutcome
  readonly reason: string
  readonly fromDomain: string | null
  /** The full From address. Needed to bind a freemail sender, where the domain will not do. */
  readonly fromAddress: string | null
  readonly signatures: readonly DkimResult[]
  /**
   * The body the winning signature actually covers, which is the repaired one wherever a gateway
   * edited the message. Null unless a body hash matched. Anything read out of a body - an amount,
   * an IBAN - has to come from here rather than from the delivered bytes, or it is unsigned content.
   */
  readonly signedBody: string | null
  /** The repair the winning signature needed, if any. */
  readonly repair: string | null
  /** What the winning signature was made over. Null unless a signature verified. */
  readonly preimage: SignedPreimage | null
}

/**
 * The verdict narrowed to what a payment commitment may bind.
 *
 * `bindingScope` exists because a signature from a freemail provider proves the provider sent the
 * mail, so binding its domain would hand every customer of that provider the ability to claim.
 */
export interface SenderVerification {
  readonly fromAddress: string | null
  readonly fromDomain: string | null
  /** True only for `verified-and-aligned`. False means no offer to pay. */
  readonly verifiedSender: boolean
  /** Domain for an ordinary sender, address for freemail, null when nothing may be bound. */
  readonly bindingScope: "domain" | "address" | null
  readonly freemail: boolean
}

/** The one predicate a "verified sender" claim may be gated on. */
export function isVerifiedSender(verification: DkimVerification): boolean {
  return verification.outcome === "verified-and-aligned"
}
