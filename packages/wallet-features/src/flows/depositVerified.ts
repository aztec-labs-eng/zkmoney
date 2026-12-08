import type { Page, Session } from "@obsidion/front-core/headless"
import { selectCredential } from "../verified/credential"
import type { DepositScreenVerified } from "./deposit/depositScreenFlow"
import { verifyFlowPorts, type VerifySession } from "./verified/verifyFlowPorts"

/** What the deposit screen's verified rail takes of a Session. */
export type DepositVerifiedSession = VerifySession &
  Pick<Session, "credential" | "verifiedFill" | "sipaAddresses" | "operations"> & {
    page: Pick<Page, "wallClock">
  }

/**
 * The deposit screen's verified rail, wherever the account may verify (`verifyFlowPorts`). The rail
 * reads the credential and the deployment itself: a pending read waits, and a failed one falls back
 * to the plain rail. Undefined for a visitor, where `verifiedDeposits` is off, and without the
 * Session's credential Query or verified fill.
 */
export function depositScreenVerified(
  session: DepositVerifiedSession,
): DepositScreenVerified | undefined {
  if (!verifyFlowPorts(session)) return undefined
  const { credential, verifiedFill, sipaAddresses, page } = session
  if (!credential || !verifiedFill || !sipaAddresses) return undefined
  return {
    addresses: sipaAddresses,
    deployment: page.chain.oxideDeployment,
    profile: page.config.features.verifiedDeposits,
    credential,
    standing: selectCredential,
    since: verifiedFill.since,
    fill: verifiedFill.fill,
    operations: session.operations.view,
    wallClock: page.wallClock,
  }
}
