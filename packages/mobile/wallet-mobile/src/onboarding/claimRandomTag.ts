import type { OnboardingTagRegistrationResult } from "../hooks/useOnboardingTagRegistration"

export type ClaimRandomTagResult = { status: "registered"; tag: string } | { status: "exhausted" }

interface ClaimRandomTagArgs {
  /** The tag already shown to the user on the welcome screen — tried first. */
  preferredTag: string
  register: (tag: string) => Promise<OnboardingTagRegistrationResult>
  /** Produces a fresh random tag for retries after a "taken" result. */
  generateTag: () => string
  maxAttempts?: number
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
    if (result.status === "registered") {
      return result
    }
  }
  return { status: "exhausted" }
}
