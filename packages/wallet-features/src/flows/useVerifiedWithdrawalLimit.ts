import { selectWithdrawalCeiling } from "../verified/withdrawalCeiling"
import { useVerifiedReads, type VerifiedReadsSession } from "./verified/useVerifiedReads"
import { useOxideTuple } from "./withdraw/useOxideTuple"

/**
 * The most a verified account's withdrawal may debit, base units of Main's token, for the quote
 * view, which applies it to the direct route alone. Undefined where the published limit applies,
 * and until the reads land.
 */
export function useVerifiedWithdrawalLimit(
  session: VerifiedReadsSession & Parameters<typeof useOxideTuple>[0],
): bigint | undefined {
  const reads = useVerifiedReads(session)
  const tuple = useOxideTuple(session)
  return selectWithdrawalCeiling({ ...reads, mainPortal: tuple?.portal, direct: true })
}
