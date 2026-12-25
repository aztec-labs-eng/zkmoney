import {
  selectVerifiedRoutes,
  UNREAD,
  type Page,
  type Session,
  type VerifiedRoutes,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { CredentialStanding } from "../../verified/credential"
import { useCredential } from "./useCredential"
import { verifyFlowPorts, type VerifySession } from "./verifyFlowPorts"

/** What a view's verified limits read of a Session. */
export type VerifiedReadsSession = VerifySession &
  Pick<Session, "credential"> & { page: Pick<Page, "wallClock"> }

/**
 * The account's credential standing and the deployment's verified route, for a view's verified
 * limits. The standing is undefined and the route null until they are read, and the route stays
 * null where `verifyFlowPorts` is null.
 */
export function useVerifiedReads(session: VerifiedReadsSession): {
  standing: CredentialStanding | undefined
  routes: VerifiedRoutes | null
} {
  const { page } = session
  const now = useStore(page.wallClock)
  const standing = useCredential(session, Math.floor(now / 1000))?.standing
  const read = useStore(verifyFlowPorts(session) ? page.chain.oxideDeployment : UNREAD)
  const routes =
    read.status === "ready"
      ? selectVerifiedRoutes(read.value.deployment, page.config.features.verifiedDeposits)
      : null
  return { standing, routes }
}
