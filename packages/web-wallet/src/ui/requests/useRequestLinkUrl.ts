import { useMemo } from "react"
import { buildRequestShareUrl, type PaymentRequest } from "@obsidion/front-core"
import { requestLinkOrigin } from "@obsidion/wallet-features/flows/requests/requestLinkCreation"
import { useShortRequestLink } from "@obsidion/wallet-features/flows/requests/useShortRequestLink"
import { useSession } from "../../session/session"

export function useRequestLinkUrl(
  request: PaymentRequest,
  requesterTag: string,
): { url?: string; publish(): void } {
  const session = useSession()
  const full =
    buildRequestShareUrl(
      request,
      requesterTag,
      requestLinkOrigin(location.origin, session.network),
    ) ?? undefined
  const unpublished = useMemo(
    () =>
      full && !request.shortLink
        ? {
            requestId: request.id,
            url: full,
            amountAtomic: request.amountAtomic,
            tokenDecimals: request.tokenDecimals,
          }
        : undefined,
    [full, request.shortLink, request.id, request.amountAtomic, request.tokenDecimals],
  )
  const short = useShortRequestLink(session, unpublished)
  return { url: request.shortLink ?? short.url, publish: short.publish }
}
