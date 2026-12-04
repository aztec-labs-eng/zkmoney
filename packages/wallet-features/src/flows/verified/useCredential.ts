import {
  UNREAD,
  type QueryEntry,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { HeldCredential } from "@obsidion/sdk"
import {
  selectCredential,
  selectDepositOffered,
  type CredentialStanding,
} from "../../verified/credential"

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

/** Whether the Verified home offers a deposit now: false until the credential is read. */
export function useDepositOffered({
  credential,
  page,
}: Pick<Session, "credential"> & { page: { wallClock: ReadonlyStore<number> } }): boolean {
  const read = useStore(credential ?? UNREAD)
  return useStore(
    page.wallClock,
    (now) =>
      read.status === "ready" &&
      selectDepositOffered(selectCredential(read.value, Math.floor(now / 1000))),
  )
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    credential: QueryEntry<HeldCredential | null> | null
  }
}
