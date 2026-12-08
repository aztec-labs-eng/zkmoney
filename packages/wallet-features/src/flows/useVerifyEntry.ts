import {
  selectVerifiedRoutes,
  UNREAD,
  type Page,
  type RailQuery,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { CredentialProof } from "@obsidion/sdk"
import type { CredentialStanding } from "../verified/credential"
import { useSponsoredRailPending } from "./registration/useSponsoredRailPending"
import { useCredential } from "./verified/useCredential"
import { verifyFlowPorts, type VerifySession } from "./verified/verifyFlowPorts"
import type { VerifyPorts } from "./verified/verifyTypes"

/** What a view takes to offer the verify sheet: its ports, and where the credential stands. */
export interface VerifyEntry {
  ports: VerifyPorts<CredentialProof>
  standing: CredentialStanding
}

/**
 * The one gate for every way into the verify sheet: Settings' row and each "Increase limit" tag.
 * Null for a visitor, where `verifiedDeposits` is off, while the deployment lists no route or the
 * credential is unread, and, when `token` is given, for any token but the route's own. It is also
 * null until the sponsored rail is open, since the `issue` goes out on it and a scan taken before
 * the registration lands would be lost.
 */
export function useVerifyEntry(
  session: VerifySession &
    Pick<Session, "credential"> & { page: Pick<Page, "wallClock">; railPending: RailQuery },
  token?: string,
): VerifyEntry | null {
  const ports = verifyFlowPorts(session)
  const now = useStore(session.page.wallClock)
  const standing = useCredential(session, Math.floor(now / 1000))
  const read = useStore(ports ? session.page.chain.oxideDeployment : UNREAD)
  const railPending = useSponsoredRailPending(session)
  if (!ports || !standing || read.status !== "ready" || railPending !== false) return null
  const route = selectVerifiedRoutes(
    read.value.deployment,
    session.page.config.features.verifiedDeposits,
  )
  if (!route) return null
  if (token !== undefined && token.toLowerCase() !== route.bridge.underlying.toLowerCase())
    return null
  return { ports, standing }
}
