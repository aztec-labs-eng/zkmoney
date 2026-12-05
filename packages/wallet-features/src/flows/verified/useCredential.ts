import { UNREAD, type QueryEntry, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { HeldCredential } from "@obsidion/sdk"
import { selectCredential, type CredentialStanding } from "../../verified/credential"

/**
 * The account's credential standing at `now`, Unix seconds. Undefined until it is read, and for a
 * visitor.
 */
export function useCredential(
  { credential }: Pick<Session, "credential">,
  now: number,
): CredentialStanding | undefined {
  const read = useStore(credential ?? UNREAD)
  return read.status === "ready" ? selectCredential(read.value, now) : undefined
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    credential: QueryEntry<HeldCredential | null> | null
  }
}
