/**
 * The trust marker on an invoice row.
 *
 * Three outcomes get three faces, each with its own shape and wording so the state survives being
 * read in greyscale. An `unaligned` result never renders as a plain tick: the signature is valid
 * but made by the wrong domain, which is the shape of a spoofed invoice, and the mismatch is the
 * whole message.
 */
import type { ReactNode } from "react"
import type { UnverifiedOutcome, VerificationResult } from "./types"

type Tone = "ok" | "warn" | "danger" | "unknown"

function AlignedIcon() {
  return (
    <svg viewBox="0 0 16 16" className="mx-badge__icon" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M5.1 8.2 7 10.1l3.9-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function UnalignedIcon() {
  return (
    <svg viewBox="0 0 16 16" className="mx-badge__icon" aria-hidden="true" focusable="false">
      <path
        d="M8 1.9 15 14.1H1z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M8 6v3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <circle cx="8" cy="11.6" r="0.95" fill="currentColor" />
    </svg>
  )
}

function UnknownIcon() {
  return (
    <svg viewBox="0 0 16 16" className="mx-badge__icon" aria-hidden="true" focusable="false">
      <circle
        cx="8"
        cy="8"
        r="6.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray="2.6 2"
      />
      <path
        d="M6.3 6.1a1.75 1.75 0 1 1 1.8 2.5v0.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="8.1" cy="11.4" r="0.9" fill="currentColor" />
    </svg>
  )
}

/** Exhaustive over the DKIM lane's outcomes: a new one there stops this compiling. */
const UNVERIFIED_COPY: Record<UnverifiedOutcome, string> = {
  "no-signature": "This email carried no signature.",
  "selector-missing": "The signing key is no longer published. Common for older email.",
  "expired": "The signature on this email has expired.",
  "rejected-l-tag": "The signature covers only part of this email, so it was refused.",
  "unsupported-algorithm": "The signature uses an algorithm too weak to rely on.",
  "malformed": "The signature could not be read.",
  "dns-error": "Could not reach DNS to check the signature.",
}

type Face = { tone: Tone; label: string; icon: ReactNode; note: string | null }

function face(result: VerificationResult): Face {
  switch (result.status) {
    case "aligned":
      return {
        tone: "ok",
        label: `Signed by ${result.signingDomain}`,
        icon: <AlignedIcon />,
        note: null,
      }
    case "unaligned": {
      const { signingDomain, payeeDomain } = result
      return {
        tone: "warn",
        label: `Signed by ${signingDomain}`,
        icon: <UnalignedIcon />,
        note: `Signed by ${signingDomain}, not ${payeeDomain}. Proves the sender, not the payee.`,
      }
    }
    case "tampered":
      return {
        tone: "danger",
        label: "Altered after signing",
        icon: <UnalignedIcon />,
        note: "The signed content does not match this email. Treat it as forged.",
      }
    case "unverified":
      return {
        tone: "unknown",
        label: "Unverified",
        icon: <UnknownIcon />,
        note: UNVERIFIED_COPY[result.outcome],
      }
  }
}

/** Screen-reader prefix, so the pill does not read as a bare domain name. */
const TONE_PREFIX: Record<Tone, string> = {
  ok: "Verified, signature matches the payee:",
  warn: "Caution, signature does not match the payee:",
  danger: "Warning, this email was altered:",
  unknown: "Not verified:",
}

export function VerificationBadge({ result }: { result: VerificationResult }) {
  const { tone, label, icon } = face(result)
  return (
    <span className={`mx-badge mx-badge--${tone}`}>
      {icon}
      <span className="mx-visually-hidden">{TONE_PREFIX[tone]} </span>
      <span className="mx-badge__label">{label}</span>
    </span>
  )
}

/** Explains anything short of an aligned signature. Null when there is nothing to say. */
export function VerificationNote({ result }: { result: VerificationResult }) {
  const { tone, note } = face(result)
  if (!note) return null
  return <p className={`mx-note mx-note--${tone}`}>{note}</p>
}
