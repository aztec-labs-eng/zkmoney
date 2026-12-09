/**
 * What Home's claim sheet offers of one stashed link: whether it is still reading, when the claim
 * opens, whether a retry or only a tap can claim it, and what it says of the window. It reads plain
 * values, so a front without React, such as the app's page, calls it over the same stores the web's
 * hook reads, with `refused` from `claimRefused` over the claim's Operations.
 */
import { WalletError } from "@obsidion/core/errors"
import type { ClaimsState } from "@obsidion/front-core/headless"
import type { ClaimState } from "../flows/paylink/claimFlow"
import { errorCatalog, errorCopy } from "../errorCatalog"
import { claimWaitSeconds, withExpiry } from "./claimWindow"
import type { PaymentLink } from "./types"

/** What the sheet says of the claim window: it is still being read, or it is not open yet. */
export type ClaimWindowStatus = "checking" | "notYet"

export interface ClaimOffer {
  /** The link at the chain time, so one unspent past its window reads expired; null until seeded. */
  link: PaymentLink | null
  /** The reads are still out and have no amount to show. */
  loading: boolean
  /** Seconds until the claim window opens, its proving margin included; undefined while unknown. */
  claimWait: number | undefined
  /** The reads stopped without the note: the sheet offers to read again. */
  offerRetry: boolean
  /** `claimWait` as the sheet offers the claim: none off this tab's earlier read or a missed note. */
  offeredWait: number | undefined
  /** Home's automatic claim cannot get past the link on its own, so the review's tap claims it. */
  tapOnly: boolean
  /** A claim of the link is in flight, from any surface. */
  running: boolean
  /** Why a claim of the link failed on this page, in its code's words. */
  failure: string | undefined
  /** A claim of the link runs, failed for good, or was declined here: Home's own is not to come. */
  tried: boolean
  /** What the sheet says of the window while it offers no claim; none once the window is open. */
  windowStatus: ClaimWindowStatus | undefined
}

/** The claim sheet's offer of `fragment`, off its flow's state at the chain time `chainNow`. */
export function selectClaimOffer(i: {
  state: Pick<ClaimState, "link" | "seedOnly" | "readSettled" | "noteMissed">
  chainNow: number | undefined
  claims: Pick<ClaimsState, "running" | "declined" | "reasons">
  fragment: string
  /** The newest claim of the link failed for good, as its Operation keeps it. */
  refused: boolean
}): ClaimOffer {
  const { state: s, chainNow, claims, fragment } = i
  const link = s.link && withExpiry(s.link, chainNow)
  const running = claims.running.has(fragment)
  const failed = claims.reasons.get(fragment)
  const loading = !s.readSettled && link?.status === "unclaimed" && link.amount === undefined
  // Grace window: the claim's timestamp check runs at inclusion, so a claim is offered only once
  // the window is known to be open.
  const claimWait = claimWaitSeconds(link?.claimableFrom, chainNow)
  const unreadable = s.readSettled && link?.status === "unclaimed" && link.claimableFrom == null
  // Nothing is offered off this tab's earlier read alone, nor once the reads stopped without the
  // note: only a read here supplies its token, email and commitment.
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
