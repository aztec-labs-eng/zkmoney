import { registrationFloor } from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"
import { depositOwed, fundsIn, type RegistrationStage } from "../../core/services/registration"
import { registrationNeedsRefund } from "../../oxide/registrationRefunds"
import {
  isTicketSignup,
  type PendingRegistrationRecord,
  type RegistrationTerms,
} from "./registrationRecord"

export function pendingRecordState(
  record: PendingRegistrationRecord | null,
  stage: RegistrationStage | null | undefined,
  terms: RegistrationTerms | null,
) {
  const openPending =
    record !== null &&
    stage != null &&
    (depositOwed(stage) || stage === "funding" || fundsIn(stage))
  return {
    openPending,
    custodyHeld: openPending && fundsIn(stage),
    awaitingDeposit: openPending && !fundsIn(stage),
    linkBurnOut: stage === "funding" && isTicketSignup(terms ?? undefined),
  }
}

export interface PendingEntryFacts {
  record: PendingRegistrationRecord | null
  terms: RegistrationTerms | null
  stage: RegistrationStage | null | undefined
  paylinkStashed: boolean
  depositAdmitted: boolean
  refunded: boolean
  depositSeen: bigint
  shown: bigint
  sweepFee: bigint | undefined
  expectedEarned: boolean
  feeWaived: boolean
  signedQuote: RegistrationSchedule | undefined
  claimDeadline: number | undefined
  registrationsPaused: boolean
  earnedAsk: bigint
  nowMs: number
}

export function selectPendingEntry(f: PendingEntryFacts) {
  const { record } = f
  const state = pendingRecordState(record, f.stage, f.terms)
  const ticketBlocked = f.paylinkStashed && f.terms?.paylinkBlocked === true
  const depositSeenAny = state.awaitingDeposit && f.depositSeen > 0n
  const needsRefund =
    record !== null &&
    f.expectedEarned &&
    registrationNeedsRefund(
      record,
      f.terms,
      f.depositAdmitted || f.refunded || depositSeenAny || record.fundedAt !== undefined,
      f.shown,
      f.sweepFee,
    )
  const quoteExpired =
    state.awaitingDeposit &&
    !f.depositAdmitted &&
    !state.custodyHeld &&
    !depositSeenAny &&
    f.claimDeadline !== undefined &&
    f.nowMs > f.claimDeadline * 1000
  const earnedQuoteDiffers =
    f.expectedEarned &&
    f.signedQuote !== undefined &&
    (!f.feeWaived || registrationFloor(f.signedQuote) > f.earnedAsk)
  const quoteMismatch = earnedQuoteDiffers && !quoteExpired
  const replaceUnfunded =
    earnedQuoteDiffers &&
    !needsRefund &&
    !f.depositAdmitted &&
    !depositSeenAny &&
    !state.custodyHeld &&
    state.awaitingDeposit &&
    record?.fundedAt === undefined
  const paylinkPending = f.paylinkStashed && state.awaitingDeposit && !quoteExpired
  const settles =
    state.openPending &&
    !paylinkPending &&
    !state.linkBurnOut &&
    !ticketBlocked &&
    !quoteExpired &&
    !f.depositAdmitted &&
    !needsRefund &&
    !quoteMismatch &&
    !f.registrationsPaused
  return {
    ticketBlocked,
    depositSeenAny,
    needsRefund,
    quoteExpired,
    quoteMismatch,
    replaceUnfunded,
    paylinkPending,
    settles,
  }
}

export type PendingExit = "restart" | "failed" | "enter" | "wallet" | "recover" | "held" | "stay"

export interface PendingExitFacts {
  record: PendingRegistrationRecord | null
  identityTag: string | undefined
  entered: boolean
  admitted: boolean
  refunded: boolean
  keysHeld: boolean
  signedIn: boolean
  recoveryVisit: boolean
  entryFailed: boolean
}

export function selectPendingExit(f: PendingExitFacts): PendingExit {
  const { record } = f
  if (!record || f.entryFailed) return "stay"
  if (record.phase === "failed_taken") return "restart"
  if (record.phase === "failed_terminal") return "failed"
  if (record.notice?.recovery) return "held"
  if (record.phase !== "confirmed" && record.phase !== "funded" && !f.admitted) return "stay"
  const recovering = f.admitted || (record.phase === "funded" && f.refunded)
  if (f.recoveryVisit && record.phase !== "confirmed" && recovering) return "stay"
  if (f.keysHeld) return "enter"
  if (!f.signedIn) return "recover"
  if (f.identityTag !== record.tag) return "stay"
  return f.entered ? "wallet" : "recover"
}
