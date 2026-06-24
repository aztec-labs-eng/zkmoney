/**
 * Typed error thrown from the wallet-create passkey path so the onboarding catch
 * can render specific, actionable steering copy instead of a raw thrown string.
 *
 * Lives in the passkey layer (beside `PasskeyAPIMobile` / `MobileAlphaAuthService`)
 * so every create-path throw site and the `app/onboarding.tsx` catch can import it
 * with no cross-package or circular dependency. It carries a discriminant `kind`,
 * the provider `aaguid` when one was parsed, and the orphan `credentialId` the
 * failed attempt minted — the LATTER is diagnostic only and MUST NEVER be rendered
 * to the user or written to any log (see `providerSteering.messageFor`).
 *
 * Throwing a typed error (rather than string-parsing `err.message`) is correct
 * here because the AAGUID is already in hand at every throw site. The copy mapping
 * lives in `providerSteering.ts`; this module is intentionally dependency-free.
 */

/**
 * Which create-path failure occurred.
 * - `unsupported-provider` — a platform passkey from a provider whose PRF
 *   contextualization is unverified (`pickPrfSlot` fail-closed). Steer: SWITCH.
 * - `unsupported-security-key` — a hardware key not in the YubiKey-5 acceptance
 *   set. Steer: SWITCH.
 * - `no-prf` — an ALREADY-ACCEPTED authenticator returned no PRF output (even
 *   after the chained assertion). Steer: RETRY (the provider was accepted).
 * - `unexpected` — an internal/parse/class-detection failure on the create path.
 *   Steer: RETRY.
 */
export type PasskeyCreateErrorKind =
  | "unsupported-provider"
  | "unsupported-security-key"
  | "no-prf"
  | "unexpected"

const PASSKEY_CREATE_ERROR_KINDS: ReadonlySet<string> = new Set<PasskeyCreateErrorKind>([
  "unsupported-provider",
  "unsupported-security-key",
  "no-prf",
  "unexpected",
])

export class PasskeyCreateError extends Error {
  readonly kind: PasskeyCreateErrorKind
  /** Provider AAGUID when parsed. May be logged device-local; never invent a name from it. */
  readonly aaguid?: string
  /**
   * The orphan credential the failed attempt minted (removable from the
   * provider, recoverable-from by retry). Diagnostic ONLY — never put this in
   * user-facing copy or any console/remote log. Defined NON-ENUMERABLE below so
   * a logger that serializes own-enumerable props (`console.error(error)`,
   * `JSON.stringify`, a remote-log shim) can't surface it.
   */
  declare readonly credentialId?: string

  constructor(
    kind: PasskeyCreateErrorKind,
    opts?: { aaguid?: string; credentialId?: string; cause?: unknown },
  ) {
    // The message is for diagnostics only (the user copy comes from
    // `messageFor`); it deliberately includes the kind + aaguid but NEVER the
    // credentialId.
    super(`PasskeyCreateError(${kind})${opts?.aaguid ? ` aaguid=${opts.aaguid}` : ""}`)
    this.name = "PasskeyCreateError"
    this.kind = kind
    this.aaguid = opts?.aaguid
    // credentialId + cause are NON-ENUMERABLE (matching native `Error.cause`
    // semantics): readable by code, invisible to enumeration/serialization so the
    // orphan id never leaks through a logger. (Plain `this.x = …` would make them
    // enumerable; `useAccount.createAccount` logs the whole error before rethrow.)
    Object.defineProperty(this, "credentialId", {
      value: opts?.credentialId,
      enumerable: false,
      configurable: true,
    })
    if (opts?.cause !== undefined) {
      Object.defineProperty(this, "cause", {
        value: opts.cause,
        enumerable: false,
        configurable: true,
      })
    }
    // Restore the prototype chain so `instanceof` survives the TS → RN/Hermes
    // transpile (the classic `extends Error` down-level footgun).
    Object.setPrototypeOf(this, PasskeyCreateError.prototype)
  }
}

/**
 * True for a real `PasskeyCreateError` OR a structurally-identical error. The
 * structural fallback is defense-in-depth: if Metro/Hermes ever duplicates this
 * module (so the credential-path instance and the onboarding-catch class differ),
 * a plain `instanceof` would miss and the error would fall through to rendering
 * its raw diagnostic `message` (kind + aaguid). Matching on `name` + a valid
 * `kind` keeps the steering copy engaged in that edge case.
 */
export function isPasskeyCreateError(err: unknown): err is PasskeyCreateError {
  if (err instanceof PasskeyCreateError) return true
  if (!(err instanceof Error) || err.name !== "PasskeyCreateError") return false
  const kind = (err as { kind?: unknown }).kind
  return typeof kind === "string" && PASSKEY_CREATE_ERROR_KINDS.has(kind)
}
