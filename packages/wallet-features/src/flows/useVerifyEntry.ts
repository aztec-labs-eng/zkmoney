import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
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
import { verifiedWithdrawalLimit } from "../limits/withdrawalLimit"
import copy from "../verified/verified.copy"
import { routeCeiling } from "../verified/withdrawalCeiling"
import { useSponsoredRailPending } from "./registration/useSponsoredRailPending"
import { useDepositTokens } from "./sipa/useDepositTokens"
import { useCredential, type CredentialRead } from "./verified/useCredential"
import { verifyFlowPorts, type VerifySession } from "./verified/verifyFlowPorts"
import type { VerifyPorts } from "./verified/verifyTypes"
import type { DirectReads } from "./withdraw/directQuote"
import { useOxideTuple } from "./withdraw/useOxideTuple"

/** What a view takes to offer the verify sheet. */
export interface VerifyEntry extends CredentialRead {
  ports: VerifyPorts<CredentialProof>
  /** What the sheet says of the raised limit once the ID is verified; undefined when it raises none. */
  doneNote: string | undefined
  /**
   * For a withdrawal's: whether a credential raises its limit, by what is read of it. The entry
   * stands either way, so a sheet stays open while the reads change.
   */
  raisesWithdrawal?: boolean
}

const NOTES = {
  deposit: { plain: copy.verify.doneNote, figures: copy.verify.doneNoteLimit },
  withdrawal: {
    plain: copy.verify.withdrawalDoneNote,
    figures: copy.verify.withdrawalDoneNoteLimit,
  },
} as const

/**
 * The note for the `limit` a credential gives, a decimal display of a coin counted as $1. It has no
 * figures while `limit` is unread.
 */
const verifiedNote = (raises: keyof typeof NOTES, limit: string | undefined): string =>
  limit === undefined
    ? NOTES[raises].plain
    : fmt(NOTES[raises].figures, { from: formatPublicLimit(), to: formatPublicLimit(limit) })

/**
 * The one gate for every way into the verify sheet: Settings' row and each "Increase limit" tag.
 * Null for a visitor, where `verifiedDeposits` is off, while the deployment lists no route or the
 * credential is unread, and, when `token` is given, for any token but the route's own. It is also
 * null until the sponsored rail is open, since the `issue` goes out on it and a scan taken before
 * the registration lands would be lost.
 *
 * `withdrawal` is what bounds a withdrawal, for a sheet opened from one: its done note and the
 * phone's request then name the withdrawal limit, and the deposit limit without it. The withdraw
 * screen decides by `selectWithdrawalOffer` when to offer it.
 */
export function useVerifyEntry(
  session: VerifySession &
    Pick<Session, "credential"> &
    Parameters<typeof useDepositTokens>[0] &
    Parameters<typeof useOxideTuple>[0] & {
      page: Pick<Page, "wallClock">
      railPending: RailQuery
    },
  token?: string,
  withdrawal?: Pick<DirectReads, "txAmountCap" | "capacity">,
): VerifyEntry | null {
  const ports = verifyFlowPorts(session, withdrawal && copy.request.withdrawalPurpose)
  const now = useStore(session.page.wallClock)
  const credential = useCredential(session, Math.floor(now / 1000))
  const read = useStore(ports ? session.page.chain.oxideDeployment : UNREAD)
  const railPending = useSponsoredRailPending(session)
  const tokens = useDepositTokens(session)
  const mainPortal = useOxideTuple(session, !!withdrawal)?.portal
  if (!ports || !credential || read.status !== "ready" || railPending !== false) return null
  const route = selectVerifiedRoutes(
    read.value.deployment,
    session.page.config.features.verifiedDeposits,
  )
  if (!route) return null
  const { underlying, verification } = route.bridge
  if (token !== undefined && token.toLowerCase() !== underlying.toLowerCase()) return null
  if (withdrawal) {
    const verifiedCeiling = routeCeiling(route, mainPortal)
    const limit = verifiedWithdrawalLimit({ ...withdrawal, verifiedCeiling })
    const raisesWithdrawal = limit === "unread" || limit.raised
    const figure = limit === "unread" ? undefined : formatUnits(limit.atomic, DEFAULT_DECIMALS)
    return {
      ports,
      ...credential,
      doneNote: raisesWithdrawal ? verifiedNote("withdrawal", figure) : undefined,
      raisesWithdrawal,
    }
  }
  const decimals = settlementDecimals(tokens, underlying)
  const limit =
    decimals === undefined ? undefined : formatUnits(BigInt(verification.depositLimit), decimals)
  return { ports, ...credential, doneNote: verifiedNote("deposit", limit) }
}
