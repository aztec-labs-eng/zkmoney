import type { ReadonlyStore, Session, VerifiedLine } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** The session's Verified line for a view; none for an account with no Verified account. */
export function useVerified({ verifiedLine }: Pick<Session, "verifiedLine">): VerifiedLine | null {
  return useStore(verifiedLine)
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    verifiedLine: ReadonlyStore<VerifiedLine | null>
  }
}
