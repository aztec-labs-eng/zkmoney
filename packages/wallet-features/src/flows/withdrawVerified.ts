import { bestEffort } from "@obsidion/core/errors"
import {
  selectVerifiedRoutes,
  type ChainFacts,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import { selectCredential } from "../verified/credential"
import { selectWithdrawalCeiling } from "../verified/withdrawalCeiling"
import { verifyFlowPorts, type VerifySession } from "./verified/verifyFlowPorts"
import type { ReadVerifiedCeiling } from "./withdraw/withdrawalGate"

/** What a verified withdrawal's limit takes of a Session. */
export type WithdrawVerifiedSession = VerifySession &
  Pick<Session, "credential"> & {
    page: Pick<Page, "now"> & { chain: Pick<ChainFacts, "oxideTuple"> }
  }

/**
 * Reads the account's verified withdrawal limit, wherever it may verify (`verifyFlowPorts`).
 * Undefined for a visitor, where `verifiedDeposits` is off, and without the Session's credential
 * Query. The published limit applies there, and wherever one of its reads fails.
 */
export function withdrawVerifiedCeiling(
  session: WithdrawVerifiedSession,
): ReadVerifiedCeiling | undefined {
  const { credential, page } = session
  if (!credential || !verifyFlowPorts(session)) return undefined
  const { chain, config } = page
  return async (direct) => {
    if (!direct) return undefined
    const facts = await bestEffort(
      "unknown",
      Promise.all([credential.read(), chain.oxideDeployment.read(), chain.oxideTuple.read()]),
    )
    if (!facts) return undefined
    const [held, { deployment }, { portal }] = facts
    return selectWithdrawalCeiling({
      standing: selectCredential(held, Math.floor(page.now() / 1000)),
      routes: selectVerifiedRoutes(deployment, config.features.verifiedDeposits),
      mainPortal: portal,
      direct,
    })
  }
}
