/**
 * Whether a signing domain (`d=`) may speak for a `From:` domain.
 *
 * This is the whole basis of the "verified sender" claim: a valid signature from sendgrid.net over a
 * mail whose From is acme.com proves an ESP relayed it, not that acme.com sent it.
 *
 * The harness is a second implementation of DKIM on purpose, but the Public Suffix List is data,
 * not logic: a private copy of it would only mean the oracle and the extension are wrong about
 * `com.co` together. It comes from `@obsidion/mail-core`. The freemail list stays here, and stays the
 * only copy in the package.
 */

import { organizationalDomain as publicSuffixMatch } from "@obsidion/mail-core"

/**
 * Domains where a signature proves only that the provider sent the mail, so a claim must bind the
 * full address rather than the domain. Explicit by design; a heuristic here hands every customer of
 * a provider the ability to claim as any other.
 */
const FREEMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "msn.com",
  "yahoo.com",
  "yahoo.co.uk",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.de",
  "gmx.net",
  "web.de",
  "mail.com",
  "mail.ru",
  "yandex.ru",
  "zoho.com",
  "fastmail.com",
  "hey.com",
  "qq.com",
  "163.com",
  "126.com",
])

export type AlignmentMode = "strict" | "relaxed" | "none"

export type Alignment = {
  /** `strict` when d= equals the From domain, `relaxed` when only the registrable domains match. */
  mode: AlignmentMode
  signingDomain: string
  fromDomain: string
  /** True when either strict or relaxed matched. */
  aligned: boolean
  freemail: boolean
  /** What a commitment may safely bind to, given the signature is otherwise sound. */
  bindingScope: "domain" | "address" | null
}

/** Registrable domain, e.g. `mail.acme.com` to `acme.com` and `acme.co.uk` to `acme.co.uk`. */
export function organizationalDomain(domain: string): string {
  return publicSuffixMatch(domain).organizational
}

export function isFreemail(domain: string): boolean {
  return FREEMAIL_DOMAINS.has(domain.toLowerCase().replace(/\.$/, ""))
}

export function checkAlignment(signingDomain: string, fromDomain: string): Alignment {
  const d = signingDomain.toLowerCase().replace(/\.$/, "")
  const from = fromDomain.toLowerCase().replace(/\.$/, "")
  const mode: AlignmentMode =
    d === from
      ? "strict"
      : organizationalDomain(d) === organizationalDomain(from)
      ? "relaxed"
      : "none"
  const aligned = mode !== "none"
  const freemail = isFreemail(from)
  return {
    mode,
    signingDomain: d,
    fromDomain: from,
    aligned,
    freemail,
    bindingScope: !aligned ? null : freemail ? "address" : "domain",
  }
}
