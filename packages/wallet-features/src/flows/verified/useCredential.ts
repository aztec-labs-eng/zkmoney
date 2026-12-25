import { UNREAD, type QueryEntry, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { HeldCredential } from "@obsidion/sdk"
import { selectCredential, type CredentialStanding } from "../../verified/credential"

/** Where the account's credential stands, by its last read. */
export interface CredentialRead {
  standing: CredentialStanding
  /** That read is not being made again, and the last try did not fail. */
  confirmed: boolean
}

/**
 * The account's credential standing at `now`, Unix seconds. Undefined until it is read, and for a
 * visitor.
 */
export function useCredential(
  { credential }: Pick<Session, "credential">,
  now: number,
): CredentialRead | undefined {
  const read = useStore(credential ?? UNREAD)
  if (read.status !== "ready") return undefined
  return {
    standing: selectCredential(read.value, now),
    confirmed: !read.refreshing && read.error === undefined,
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    credential: QueryEntry<HeldCredential | null> | null
  }
}
