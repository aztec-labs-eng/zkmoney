import type { CredentialStanding } from "./credential"

/** What decides whether the withdraw screen offers a scan. */
export interface WithdrawalOfferReads {
  /** Whether it lands as Main's own coin on Ethereum, with no gas share. */
  direct: boolean
  standing: CredentialStanding
  /** The standing is of a read that is not being made again and did not fail. */
  confirmed: boolean
  /** Whether a credential would raise the limit, by what is read of it. */
  raisesWithdrawal?: boolean
}

/**
 * Whether the withdraw screen offers a scan beside its limit notice: only where one raises the limit
 * of this withdrawal. A credential about to end lifts it already, and an account whose read is out
 * or failed may hold one.
 */
export const selectWithdrawalOffer = ({
  direct,
  standing,
  confirmed,
  raisesWithdrawal = false,
}: WithdrawalOfferReads): boolean =>
  direct && confirmed && standing.kind === "none" && raisesWithdrawal
