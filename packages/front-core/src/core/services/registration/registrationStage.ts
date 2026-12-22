import type { SipaDeposit } from "../../../engine/deposits/sipaDeposits"
import type { PendingRegistrationRecord } from "../../../engine/registration/registrationRecord"

export type RegistrationStage =
  | "reserved"
  | "funding"
  | "received"
  | "sweeping"
  | "claiming"
  | "crediting"
  | "registered"
  | "failed"

export type FundingBurn = { recipient: string; phase: string }

export interface RegistrationStageInputs {
  deposit?: SipaDeposit | null
  burns?: readonly FundingBurn[]
}

export function registrationStage(
  record: PendingRegistrationRecord,
  { deposit, burns = [] }: RegistrationStageInputs = {},
): RegistrationStage {
  const rail = deposit?.phase
  if (record.phase === "confirmed") return "registered"
  if (
    record.phase === "failed_taken" ||
    record.phase === "failed_terminal" ||
    record.phase === "replaced"
  )
    return "failed"
  if (rail === "pendingClaim" || rail === "claimed") return "crediting"
  if (record.sweptAt !== undefined || record.sweepTxHash !== undefined) return "claiming"
  if (rail === "sweeping") return "sweeping"
  if (rail === "recovered") return "reserved"
  if (record.fundedAt !== undefined || rail === "funded") return "received"
  const sipa = record.sipaAddress.toLowerCase()
  if (
    burns.some(
      (b) => b.recipient.toLowerCase() === sipa && b.phase !== "failed" && b.phase !== "recovered",
    )
  )
    return "funding"
  return "reserved"
}

export const depositOwed = (stage: RegistrationStage): stage is "reserved" => stage === "reserved"

export const fundsIn = (stage: RegistrationStage): boolean =>
  stage === "received" || stage === "sweeping" || stage === "claiming" || stage === "crediting"
