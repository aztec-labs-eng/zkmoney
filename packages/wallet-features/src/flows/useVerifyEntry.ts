import { formatUnits } from "viem"
import {
  selectVerifiedRoutes,
  settlementDecimals,
  UNREAD,
  type Page,
  type RailQuery,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { CredentialProof } from "@obsidion/sdk"
import { fmt } from "../fmt"
import { formatPublicLimit } from "../limits/publicLimitWords"
import type { CredentialStanding } from "../verified/credential"
import copy from "../verified/verified.copy"
import { useSponsoredRailPending } from "./registration/useSponsoredRailPending"
import { useDepositTokens } from "./sipa/useDepositTokens"
import { useCredential } from "./verified/useCredential"
import { verifyFlowPorts, type VerifySession } from "./verified/verifyFlowPorts"
import type { VerifyPorts } from "./verified/verifyTypes"

/** What a view takes to offer the verify sheet. */
export interface VerifyEntry {
  ports: VerifyPorts<CredentialProof>
  /** Where the credential stands. */
  standing: CredentialStanding
  /** What the sheet says of the deposit limit once the ID is verified. */
  doneNote: string
}

/**
 * The note for a verified address's `limit`, a decimal display of a coin counted as $1. It has no
 * figures while `limit` is unread.
 */
const verifiedNote = (limit: string | undefined): string =>
  limit === undefined
    ? copy.verify.doneNote
    : fmt(copy.verify.doneNoteLimit, { from: formatPublicLimit(), to: formatPublicLimit(limit) })

/**
 * The one gate for every way into the verify sheet: Settings' row and each "Increase limit" tag.
 * Null for a visitor, where `verifiedDeposits` is off, while the deployment lists no route or the
 * credential is unread, and, when `token` is given, for any token but the route's own. It is also
 * null until the sponsored rail is open, since the `issue` goes out on it and a scan taken before
 * the registration lands would be lost.
 */
export function useVerifyEntry(
  session: VerifySession &
    Pick<Session, "credential"> &
    Parameters<typeof useDepositTokens>[0] & {
      page: Pick<Page, "wallClock">
      railPending: RailQuery
    },
  token?: string,
): VerifyEntry | null {
  const ports = verifyFlowPorts(session)
  const now = useStore(session.page.wallClock)
  const standing = useCredential(session, Math.floor(now / 1000))
  const read = useStore(ports ? session.page.chain.oxideDeployment : UNREAD)
  const railPending = useSponsoredRailPending(session)
  const tokens = useDepositTokens(session)
  if (!ports || !standing || read.status !== "ready" || railPending !== false) return null
  const route = selectVerifiedRoutes(
    read.value.deployment,
    session.page.config.features.verifiedDeposits,
  )
  if (!route) return null
  const { underlying, verification } = route.bridge
  if (token !== undefined && token.toLowerCase() !== underlying.toLowerCase()) return null
  const decimals = settlementDecimals(tokens, underlying)
  const limit =
    decimals === undefined ? undefined : formatUnits(BigInt(verification.depositLimit), decimals)
  return { ports, standing, doneNote: verifiedNote(limit) }
}
