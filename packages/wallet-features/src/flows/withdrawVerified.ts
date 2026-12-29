import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  selectVerifiedRoutes,
  TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS,
  within,
  type ChainFacts,
  type Page,
  type QueryEntry,
  type Session,
} from "@obsidion/front-core/headless"
import type { HeldCredential } from "@obsidion/sdk"
import { selectCredential, type CredentialStanding } from "../verified/credential"
import { selectWithdrawalCeiling } from "../verified/withdrawalCeiling"
import { verifyFlowPorts, type VerifySession } from "./verified/verifyFlowPorts"
import type { ReadVerifiedCeiling } from "./withdraw/withdrawalGate"

/** What a verified withdrawal's limit takes of a Session. */
export type WithdrawVerifiedSession = VerifySession &
  Pick<Session, "credential"> & {
    page: Pick<Page, "now"> & { chain: Pick<ChainFacts, "oxideTuple"> }
  }

/** The scanner's catch-up wait: the PXE runs one job at a time, so that read may go first. */
const CREDENTIAL_WAIT_MS = TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS

/**
 * The account's credential, or a timeout after `CREDENTIAL_WAIT_MS`. A load still out by then may
 * never answer, so a new one takes its place for the next withdrawal.
 */
async function readWithin(
  credential: QueryEntry<HeldCredential | null>,
): Promise<HeldCredential | null> {
  // Ends with the wait, so a load that never answers keeps no reader.
  const attempt = new AbortController()
  try {
    return await within(credential.read(attempt.signal), "verified credential", {
      ms: CREDENTIAL_WAIT_MS,
    })
  } catch (e) {
    if (e instanceof WalletError && e.code === "timeout") credential.refresh()
    throw e
  } finally {
    attempt.abort()
  }
}

/**
 * Reads the account's verified withdrawal limit, wherever it may verify (`verifyFlowPorts`).
 * Undefined for a visitor, where `verifiedDeposits` is off, and without the Session's credential
 * Query. The published limit applies there, and wherever one of its reads fails. No read stays out
 * for good: `readWithin` bounds the credential's, and the manifest's own wait the deployment's.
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
      Promise.all([readWithin(credential), chain.oxideDeployment.read(), chain.oxideTuple.read()]),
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

/** What decides whether the withdraw screen offers a scan. */
export interface WithdrawalOfferReads {
  /** Whether it lands as Main's own coin on Ethereum, with no gas share. */
  direct: boolean
  standing: CredentialStanding
  /** The standing is of a read that is not being made again and did not fail. */
  confirmed: boolean
  /** Whether a credential would raise the limit, by what is read of it. */
  raisesWithdrawal?: boolean
}

/**
 * Whether the withdraw screen offers a scan beside its limit notice: only where one raises the limit
 * of this withdrawal. A credential about to end lifts it already, and an account whose read is out
 * or failed may hold one.
 */
export const selectWithdrawalOffer = ({
  direct,
  standing,
  confirmed,
  raisesWithdrawal = false,
}: WithdrawalOfferReads): boolean =>
  direct && confirmed && standing.kind === "none" && raisesWithdrawal
