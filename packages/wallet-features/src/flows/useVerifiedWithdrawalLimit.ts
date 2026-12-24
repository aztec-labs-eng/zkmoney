import { selectWithdrawalCeiling } from "../verified/withdrawalCeiling"
import { useVerifiedReads, type VerifiedReadsSession } from "./verified/useVerifiedReads"
import { useOxideTuple } from "./withdraw/useOxideTuple"

/**
 * The held credential's tier limit for a direct withdrawal, in base units of Main's token. Undefined
 * until the reads land or when no held route matches Main's portal.
 */
export function useVerifiedWithdrawalLimit(
  session: VerifiedReadsSession & Parameters<typeof useOxideTuple>[0],
): bigint | undefined {
  const reads = useVerifiedReads(session)
  const tuple = useOxideTuple(session)
  return selectWithdrawalCeiling({ ...reads, mainPortal: tuple?.portal, direct: true })
}
