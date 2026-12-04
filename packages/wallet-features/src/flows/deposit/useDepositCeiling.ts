import type { SipaDeposit } from "@obsidion/front-core/headless"
import { useRowTxAmountCap } from "../token/useTxAmountCap"
import { selectDepositCeiling, type DepositCeiling } from "./depositCeiling"
import { useVerifiedDeposit, type VerifiedDepositSession } from "./useVerifiedDeposit"

/** What `record`'s copy measures it against: its own limit if verified, else the row's cap. */
export function useDepositCeiling(
  session: Parameters<typeof useRowTxAmountCap>[0] & VerifiedDepositSession,
  record: Pick<SipaDeposit, "verified">,
  rowToken: string | undefined,
): DepositCeiling {
  const rowCap = useRowTxAmountCap(session, rowToken)
  const { deposit } = useVerifiedDeposit(session)
  return selectDepositCeiling(record, rowCap, deposit)
}
