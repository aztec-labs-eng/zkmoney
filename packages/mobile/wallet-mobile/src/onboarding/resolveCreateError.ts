import { isPasskeyCreateError } from "../platform/passkey/passkeyCreateError"
import { messageFor, resolveProviderName } from "../platform/passkey/providerSteering"

/**
 * What the onboarding create catch should do with a thrown error:
 * - `message` → show `text` on the welcome screen.
 * - `silent` → no error copy (a cancelled passkey sheet; the caller just resets
 *   the phase, mirroring the login/recover catches).
 */
export type CreateErrorOutcome = { kind: "message"; text: string } | { kind: "silent" }

/**
 * Pure decision for the onboarding create catch. A `PasskeyCreateError` (a
 * passkey-PROVIDER failure) is mapped to kind-specific steering copy via
 * `messageFor`; everything else KEEPS its existing meaning — a cancelled sheet
 * is silent, and user-actionable plain errors (the iOS-floor "iOS 18+/26.4+
 * required" messages, account-deploy failures, the "Could not find an available
 * tag" claim error) pass through verbatim rather than being genericized. A
 * non-`Error` throw is surfaced via `describeThrown`; the caller's `fallback`
 * string is used only when no message can be extracted.
 *
 * This is deliberately NOT a blanket "any error → generic copy" mapper:
 * comprehensive typing at the throw sites (every passkey-internal failure is a
 * `PasskeyCreateError`, see U2) is what keeps raw provider strings from leaking,
 * so the catch can leave the actionable non-passkey errors untouched.
 *
 * Uses `isPasskeyCreateError` (instanceof OR a strict structural match) rather
 * than a bare `instanceof` so a duplicated-module / lost-prototype edge can't
 * fall through to rendering the raw diagnostic message.
 *
 * `SecurityKeyWarningDeclined` (the no-backup decline) is handled by the caller
 * BEFORE this helper — it has its own orphan-passkey semantics — so it is not
 * re-decided here.
 */
export function resolveCreateError(err: unknown, fallback: string): CreateErrorOutcome {
  if (isPasskeyCreateError(err)) {
    return { kind: "message", text: messageFor(err) }
  }
  if (err instanceof Error && /cancel/i.test(err.message)) {
    return { kind: "silent" }
  }
  return { kind: "message", text: describeThrown(err) || fallback }
}

/**
 * Best-effort message from any thrown value. Native JSI/bb rejects with plain
 * objects or strings (not `Error`s), so an `err.message`-only path drops them to
 * the generic fallback — this pulls `.message`/string/JSON so the real failure
 * (mega_vk size, grumpkin off-curve, etc.) reaches the screen.
 */
function describeThrown(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === "string") return err
  if (err && typeof err === "object") {
    const msg = (err as { message?: unknown }).message
    if (typeof msg === "string" && msg) return msg
    try {
      return JSON.stringify(err)
    } catch {
      return String(err)
    }
  }
  return err == null ? "" : String(err)
}

/**
 * Impure sibling of `resolveCreateError`: a device-local breadcrumb (NEVER
 * forwarded to any remote sink) so the AAGUID→name map can be extended from real
 * unsupported providers. Only an UNMAPPED AAGUID is logged — a named provider
 * needs no breadcrumb. The AAGUID is a self-reported provider hint, not secret;
 * the orphan `credentialId` is deliberately NOT logged (it is non-enumerable on
 * the error precisely so it can't leak through a logger).
 */
export function logUnknownProvider(err: unknown): void {
  if (isPasskeyCreateError(err) && err.aaguid && !resolveProviderName(err.aaguid)) {
    // eslint-disable-next-line no-console
    console.warn("[Onboarding] unsupported passkey provider (unmapped AAGUID):", err.aaguid)
  }
}
