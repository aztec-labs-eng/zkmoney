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

/** How a build signs in: the phone asks for a passkey, or a recorded answer stands in. */
export type SignInRoute = { kind: "prompt" } | { kind: "recorded"; answer: PasskeyAssertion }

/**
 * Undefined for a build that cannot sign in, and before the page names its network. iOS asks only
 * under a domain that names the app, which `localhost` cannot, so a sandbox build falls back to a
 * development build's recorded answer, then to the software passkeys a simulator's native module
 * answers the same prompt with. Both hold what derives an account's master key in the clear, so
 * neither opens mainnet, where the account holds real money.
 */
export function signInRoute(
  domain: string | undefined,
  network: string | undefined,
  recorded: PasskeyAssertion | undefined,
  software = false,
): SignInRoute | undefined {
  if (network === undefined) return undefined
  if (domain && domain !== "localhost") return { kind: "prompt" }
  if (network === "mainnet") return undefined
  if (recorded) return { kind: "recorded", answer: recorded }
  if (software && domain === "localhost" && network === "sandbox") return { kind: "prompt" }
  return undefined
}

/** The line under the way in's buttons on how this build signs in. */
export type RouteNote = "testPasskey" | "unavailable"

/**
 * A development build's test passkey, or a build that cannot sign in. None before the page names
 * its network, when a missing route means only that the network is not known yet.
 */
export function routeNote(
  network: string | undefined,
  route: SignInRoute | undefined,
): RouteNote | undefined {
  if (network === undefined) return undefined
  if (!route) return "unavailable"
  return route.kind === "recorded" ? "testPasskey" : undefined
}
