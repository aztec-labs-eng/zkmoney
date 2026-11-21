import type { PasskeyAssertion } from "@obsidion/mobile-engine/protocol"

const REQUIRED = ["credentialId", "authenticatorData", "clientDataJSON", "signature"]
const OPTIONAL = ["userHandle", "prfFirst", "prfSecond", "attachment"]

/**
 * A test passkey's recorded answer, read from JSON, standing in for the passkey prompt. The page
 * takes it as it takes a fresh one, because whoever asks a passkey picks the challenge. Undefined
 * when `json` is not such an answer.
 */
export function recordedPasskey(json: string | undefined): PasskeyAssertion | undefined {
  if (!json) return undefined
  let answer: unknown
  try {
    answer = JSON.parse(json)
  } catch {
    return undefined
  }
  if (typeof answer !== "object" || answer === null) return undefined
  const fields = answer as Record<string, unknown>
  const isText = (field: string) => typeof fields[field] === "string"
  if (!REQUIRED.every(isText)) return undefined
  // WebAuthn gives null for a field the passkey left out.
  if (!OPTIONAL.every((field) => fields[field] == null || isText(field))) return undefined
  return answer as PasskeyAssertion
}

/** How a build signs in: iOS asks for a passkey, or a recorded answer stands in. */
export type SignInRoute = { kind: "prompt" } | { kind: "recorded"; answer: PasskeyAssertion }

/**
 * Undefined for a build that cannot sign in. iOS asks only under a domain that names the app,
 * which `localhost` cannot, so a sandbox build falls back to a development build's recorded
 * answer. No build signs in on mainnet until the encryption of its keys at rest has run on a
 * phone and the page pays mainnet's fees (docs/mobile/README.md, "Where keys rest"), so none
 * signs in either before the page names its network.
 */
export function signInRoute(
  domain: string | undefined,
  network: string | undefined,
  recorded: PasskeyAssertion | undefined,
): SignInRoute | undefined {
  if (network === undefined || network === "mainnet") return undefined
  if (domain && domain !== "localhost") return { kind: "prompt" }
  return recorded && { kind: "recorded", answer: recorded }
}
