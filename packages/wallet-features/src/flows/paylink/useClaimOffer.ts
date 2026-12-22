import { useStore } from "@obsidion/front-core/react"
import { selectClaimOffer, type ClaimOffer } from "../../paylink/claimOffer"
import type { ClaimFlowSession, ClaimState } from "./claimFlow"
import { claimLinkId, claimRefused } from "./ticketClaim"

export function useClaimOffer(
  session: Pick<ClaimFlowSession, "claims" | "operations">,
  fragment: string,
  state: ClaimState,
  chainNow: number | undefined,
): ClaimOffer {
  const claims = useStore(session.claims.state)
  const refused = useStore(session.operations.view, ({ records }) =>
    claimRefused(records, claimLinkId(fragment)),
  )
  return selectClaimOffer({ state, chainNow, claims, fragment, refused })
}
