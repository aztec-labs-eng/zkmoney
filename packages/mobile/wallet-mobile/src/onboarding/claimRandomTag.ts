/**
 * Outcome of a single tag-registration attempt driven by `claimRandomTag`. `submitted` is the
 * async session's SUCCESS terminal — the tag is claimed optimistically and the resume driver
 * carries it to confirmation; it must never trigger a random-tag retry.
 */
export type OnboardingTagRegistrationResult =
  | { status: "registered"; tag: string }
  | { status: "submitted"; tag: string }
  | { status: "taken" }

export type ClaimRandomTagResult =
  | { status: "registered" | "submitted"; tag: string }
  | { status: "exhausted" }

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
  }
  return { status: "exhausted" }
}
