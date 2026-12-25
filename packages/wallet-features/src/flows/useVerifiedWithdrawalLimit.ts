import type { Session } from "@obsidion/front-core/headless"
import { verifiedWithdrawalLimit, type VerifiedLimit } from "../limits/withdrawalLimit"
import { selectWithdrawalCeiling } from "../verified/withdrawalCeiling"
import { useTxAmountCap } from "./token/useTxAmountCap"
import { useVerifiedReads, type VerifiedReadsSession } from "./verified/useVerifiedReads"
import type { DirectReads } from "./withdraw/directQuote"
import { useOxideTuple } from "./withdraw/useOxideTuple"
import { useWithdrawalCapacity } from "./withdraw/useWithdrawalCapacity"

/**
 * What bounds the account's direct withdrawals, and the limit they make: the network's maximum, the
 * capacity, and the held credential's tier limit in base units of Main's token. The tier's is
 * undefined until its reads land and when no held route matches Main's portal.
 */
export function useVerifiedWithdrawalLimit(
  session: VerifiedReadsSession &
    Parameters<typeof useOxideTuple>[0] &
    Pick<Session, "withdrawalCapacity">,
): { reads: DirectReads; limit: VerifiedLimit } {
  const held = useVerifiedReads(session)
  const tuple = useOxideTuple(session)
  const reads: DirectReads = {
    txAmountCap: useTxAmountCap(session),
    capacity: useWithdrawalCapacity(session),
    verifiedCeiling: selectWithdrawalCeiling({ ...held, mainPortal: tuple?.portal, direct: true }),
  }
  return { reads, limit: verifiedWithdrawalLimit(reads) }
}
