import { generate } from "random-words"

/**
 * Two random words, hyphen-joined — already bare lowercase, so no normalization applies. The
 * legacy-install reset overrides `minLength` (its historical shape, kept deliberately); every
 * other caller takes the defaults.
 */
export function generateRandomTag(
  options: { minLength?: number; maxLength?: number } = {},
): string {
  // Spread, not destructuring defaults: an explicit `maxLength: undefined` must lift the ceiling,
  // not fall back to it.
  return (generate({ exactly: 2, minLength: 3, maxLength: 6, ...options }) as string[]).join("-")
}

/**
 * Outcome of a single tag-registration attempt driven by `claimRandomTag`. `submitted` is the
 * optimistic session's success terminal — the tag is claimed and the resume driver carries it to
 * confirmation, so it must never trigger a fresh-tag retry.
 */
export type OnboardingTagRegistrationResult =
  | { status: "registered"; tag: string }
  | { status: "submitted"; tag: string }
  | { status: "taken" }
  /** The account already holds a different name on-chain — recovery, not a retry. */
  | { status: "already_registered" }

export type ClaimRandomTagResult =
  | { status: "registered" | "submitted"; tag: string }
  | { status: "exhausted" }
  | { status: "already_registered" }

/** Every status the two registration entry points can produce. */
type RegistrationOutcome = {
  status:
    | "registered"
    | "submitted"
    | "pending_ambiguous"
    | "needs_credentials"
    | "already_registered"
    | "taken"
}

/**
 * Projects a registration outcome (sync `OxideRegistrationResult` or optimistic
 * `OxideSessionResult`) onto the claim loop's states. `pending_ambiguous` and
 * `needs_credentials` are resumable — the record and its bookmarks survive — so they land with
 * `submitted`, never a retry. `already_registered` is account-bound: every tag returns it, so it
 * stops the loop outright rather than burning attempts on names that cannot help.
 */
export function toOnboardingTagResult(
  outcome: RegistrationOutcome,
  tag: string,
): OnboardingTagRegistrationResult {
  switch (outcome.status) {
    case "registered":
      return { status: "registered", tag }
    case "submitted":
    case "pending_ambiguous":
    case "needs_credentials":
      return { status: "submitted", tag }
    case "already_registered":
      return { status: "already_registered" }
    case "taken":
      return { status: "taken" }
  }
}

interface ClaimRandomTagArgs {
  /** The tag already shown to the user on the welcome screen — tried first. */
  preferredTag: string
  register: (tag: string) => Promise<OnboardingTagRegistrationResult>
  /** Produces a fresh random tag for retries after a "taken" result. */
  generateTag: () => string
  maxAttempts?: number
}

interface ResolveAvailableTagArgs {
  /** The tag already shown to the user on the welcome screen — tried first. */
  preferredTag: string
  /** Availability probe (e.g. isTagRegisteredOnRegistry). */
  isTaken: (tag: string) => Promise<boolean>
  /** Produces a fresh random tag for retries after a taken result. */
  generateTag: () => string
  maxAttempts?: number
}

/**
 * Picks a tag that is still available BEFORE the passkey is created, so the
 * credential can be labeled with it — iOS passkeys can't be renamed after
 * creation. Best-effort only: on probe failure (or every attempt taken) it
 * returns the current candidate and lets claim-time registration, which is
 * authoritative, sort it out.
 */
export async function resolveAvailableTag({
  preferredTag,
  isTaken,
  generateTag,
  maxAttempts = 5,
}: ResolveAvailableTagArgs): Promise<string> {
  let tag = preferredTag
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    tag = attempt === 0 ? preferredTag : generateTag()
    try {
      if (!(await isTaken(tag))) return tag
    } catch {
      return tag
    }
  }
  return tag
}

/**
 * Claims `preferredTag` if still available, otherwise retries with freshly
 * generated random tags. Returns `exhausted` only when every attempt came
 * back "taken"; registration errors propagate to the caller.
 */
export async function claimRandomTag({
  preferredTag,
  register,
  generateTag,
  maxAttempts = 5,
}: ClaimRandomTagArgs): Promise<ClaimRandomTagResult> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const tag = attempt === 0 ? preferredTag : generateTag()
    const result = await register(tag)
    if (result.status === "registered" || result.status === "submitted") {
      return result
    }
    // Account-bound: no other tag can change this outcome.
    if (result.status === "already_registered") return { status: "already_registered" }
  }
  return { status: "exhausted" }
}
