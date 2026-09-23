/**
 * Where a paylink-funded registration's money is. The exit's withdrawal record carries the leg to
 * Ethereum and the SIPA deposit record the leg back, and neither alone says whether the payment is
 * spendable yet. The feed row and Home's notice read both here, so the wallet never shows the
 * payment as settled while it is still on its way back, and never goes silent with an empty
 * balance once the name registers.
 */
import type { SIPADepositRecord, WithdrawalRecord } from "@obsidion/front-core"

export type RegistrationReturnStage =
  /** The exit is between its L2 burn and its release on Ethereum. */
  | "releasing"
  /** The SIPA holds the payment; the network has not swept it, so the tag is not registered yet. */
  | "registering"
  /** The sweep registered the tag; the rest is bridging back and not yet in the balance. */
  | "returning"
  /** The return deposit is in the balance. */
  | "returned"
  /** A leg failed or needs recovery; the record's own actions say what to do. */
  | "failed"
  /** A recovery moved the funds elsewhere: off the SIPA, or off the exit's escrow before the SIPA
   *  was ever funded. The tag did not register through this payment. Terminal. */
  | "recovered"

export interface RegistrationReturn {
  stage: RegistrationReturnStage
  withdrawal: WithdrawalRecord
  deposit?: SIPADepositRecord
}

/** The registration exit this withdrawal record is, or nothing for any other record. */
export function isRegistrationExit(record: Pick<WithdrawalRecord, "intent">): boolean {
  return record.intent === "registration"
}

/** The stage of one registration round trip, from the exit's record and its SIPA's, if seeded. */
export function registrationReturn(
  withdrawal: WithdrawalRecord,
  deposit: SIPADepositRecord | undefined,
): RegistrationReturn {
  const stage = (): RegistrationReturnStage => {
    if (withdrawal.phase === "failed" || withdrawal.phase === "recoverable") return "failed"
    // A recovered exit never reached the SIPA: nothing registers or returns through it.
    if (withdrawal.phase === "recovered") return "recovered"
    if (withdrawal.phase !== "done") return "releasing"
    if (!deposit) return "registering"
    if (deposit.phase === "failed" || deposit.phase === "recoverable") return "failed"
    if (deposit.phase === "recovered") return "recovered"
    if (deposit.phase === "claimed") return "returned"
    if (deposit.phase === "pendingClaim" || deposit.sweepTxHash) return "returning"
    return "registering"
  }
  return { stage: stage(), withdrawal, deposit }
}

/** Feed wording for a round trip still under way; nothing once the payment is back or failed. */
export function registrationReturnSubline(stage: RegistrationReturnStage): string | undefined {
  switch (stage) {
    case "releasing":
      return "Releasing on Ethereum"
    case "registering":
      return "Registering your tag"
    case "returning":
      return "Returning to your wallet"
    default:
      return undefined
  }
}

/** A round trip that is over: the payment is back, moved elsewhere, or waiting on the user. */
export function isSettledRegistrationReturn(stage: RegistrationReturnStage): boolean {
  return stage === "returned" || stage === "recovered" || stage === "failed"
}

/**
 * The round trip this wallet is still waiting on, newest first, or null: a registration exit whose
 * payment is still on its way. A completed recovery is over, not on its way: the funds are wherever
 * the recovery sent them. `deposits` is looked up by the exit's recipient, the SIPA.
 */
export function pendingRegistrationReturn(
  withdrawals: readonly WithdrawalRecord[],
  depositFor: (sipaAddress: string) => SIPADepositRecord | undefined,
): RegistrationReturn | null {
  const exits = withdrawals.filter(isRegistrationExit).sort((a, b) => b.startTime - a.startTime)
  for (const withdrawal of exits) {
    const trip = registrationReturn(withdrawal, depositFor(withdrawal.recipient))
    if (!isSettledRegistrationReturn(trip.stage)) return trip
  }
  return null
}
