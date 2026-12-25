import { formatUnits, type Address } from "viem"
import {
  selectVerifiedRoutes,
  settlementDecimals,
  UNREAD,
  type DepositQuotes,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { selectHeldRoute } from "../verified/credential"
import { useDepositTokens } from "./sipa/useDepositTokens"
import { useCredential } from "./verified/useCredential"
import { verifyFlowPorts, type VerifySession } from "./verified/verifyFlowPorts"

/**
 * The most one deposit to the account's verified address credits, a decimal display of its token
 * counted as $1, for a limit shown away from any address. Undefined while the account's credential
 * takes no verified deposits, where `verifyFlowPorts` is null, and until the reads land.
 */
export function useVerifiedDepositLimit(
  session: VerifySession &
    Pick<Session, "credential"> &
    Parameters<typeof useDepositTokens>[0] & {
      page: Pick<Page, "wallClock"> & { depositQuote: DepositQuotes }
    },
): string | undefined {
  const { page } = session
  const on = !!verifyFlowPorts(session)
  const now = useStore(page.wallClock)
  const standing = useCredential(session, Math.floor(now / 1000))
  const tokens = useDepositTokens(session)
  const read = useStore(on ? page.chain.oxideDeployment : UNREAD)
  const routes =
    read.status === "ready"
      ? selectVerifiedRoutes(read.value.deployment, page.config.features.verifiedDeposits)
      : null
  const token = selectHeldRoute(standing, routes)?.bridge.underlying as Address | undefined
  const quote = useStore(token ? page.depositQuote(token, "deposit", "verified") : UNREAD)
  const decimals = settlementDecimals(tokens, token)
  const ceiling = quote.status === "ready" ? quote.value.verifiedCeiling : undefined
  return ceiling !== undefined && decimals !== undefined
    ? formatUnits(ceiling, decimals)
    : undefined
}
