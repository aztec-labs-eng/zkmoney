import { WalletError } from "@obsidion/core/errors"
import type { ClaimsState } from "@obsidion/front-core/headless"
import type { ClaimState } from "../flows/paylink/claimFlow"
import { errorCatalog, errorCopy } from "../errorCatalog"
import { claimWaitSeconds, withExpiry } from "./claimWindow"
import type { PaymentLink } from "./types"

export type ClaimWindowStatus = "checking" | "notYet"

export interface ClaimOffer {
  link: PaymentLink | null
  loading: boolean
  claimWait: number | undefined
  offerRetry: boolean
  offeredWait: number | undefined
  tapOnly: boolean
  running: boolean
  failure: string | undefined
  tried: boolean
  windowStatus: ClaimWindowStatus | undefined
}

export function selectClaimOffer(i: {
  state: Pick<ClaimState, "link" | "seedOnly" | "readSettled" | "noteMissed">
  chainNow: number | undefined
  claims: Pick<ClaimsState, "running" | "declined" | "reasons">
  fragment: string
  refused: boolean
}): ClaimOffer {
  const { state: s, chainNow, claims, fragment } = i
  const link = s.link && withExpiry(s.link, chainNow)
  const running = claims.running.has(fragment)
  const failed = claims.reasons.get(fragment)
  const loading = !s.readSettled && link?.status === "unclaimed" && link.amount === undefined
  const claimWait = claimWaitSeconds(link?.claimableFrom, chainNow)
  const unreadable = s.readSettled && link?.status === "unclaimed" && link.claimableFrom == null
  const offerRetry = s.readSettled && link?.status === "unclaimed" && s.noteMissed
  const offeredWait = s.seedOnly || offerRetry ? undefined : claimWait
  return {
    link,
    loading,
    claimWait,
    offerRetry,
    offeredWait,
    tapOnly:
      link?.flavor === "email" || unreadable || (link !== null && link.status !== "unclaimed"),
    running,
    failure: failed && (errorCopy(new WalletError(failed)) ?? errorCatalog.unknown.words),
    tried: running || i.refused || claims.declined.has(fragment),
    windowStatus: offeredWait === undefined ? "checking" : offeredWait ? "notYet" : undefined,
  }
}
