import { formatUnits, type Address } from "viem"
import { settlementDecimals, UNREAD, type DepositQuotes } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { selectHeldRoute } from "../verified/credential"
import { useDepositTokens } from "./sipa/useDepositTokens"
import { useVerifiedReads, type VerifiedReadsSession } from "./verified/useVerifiedReads"

/**
 * The most one deposit to the account's verified address credits, a decimal display of its token
 * counted as $1, for a limit shown away from any address. Undefined while the account's credential
 * takes no verified deposits, where `verifyFlowPorts` is null, and until the reads land.
 */
export function useVerifiedDepositLimit(
  session: VerifiedReadsSession &
    Parameters<typeof useDepositTokens>[0] & { page: { depositQuote: DepositQuotes } },
): string | undefined {
  const { page } = session
  const { standing, routes } = useVerifiedReads(session)
  const tokens = useDepositTokens(session)
  const token = selectHeldRoute(standing, routes)?.bridge.underlying as Address | undefined
  const quote = useStore(token ? page.depositQuote(token, "deposit", "verified") : UNREAD)
  const decimals = settlementDecimals(tokens, token)
  const ceiling = quote.status === "ready" ? quote.value.verifiedCeiling : undefined
  return ceiling !== undefined && decimals !== undefined
    ? formatUnits(ceiling, decimals)
    : undefined
}
