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
 *
 * The capacity costs reads for as long as a view shows it, so it is read for a tier that raises the
 * limit, and for a view that `quotes` a withdrawal, which it bounds without one too.
 */
export function useVerifiedWithdrawalLimit(
  session: VerifiedReadsSession &
    Parameters<typeof useOxideTuple>[0] &
    Pick<Session, "withdrawalCapacity">,
  { quotes = false }: { quotes?: boolean } = {},
): { reads: DirectReads; limit: VerifiedLimit } {
  const held = useVerifiedReads(session)
  const tuple = useOxideTuple(session)
  const verifiedCeiling = selectWithdrawalCeiling({
    ...held,
    mainPortal: tuple?.portal,
    direct: true,
  })
  const counts = quotes || verifiedWithdrawalLimit({ verifiedCeiling }) === "unread"
  const reads: DirectReads = {
    txAmountCap: useTxAmountCap(session),
    capacity: useWithdrawalCapacity(counts ? session : { withdrawalCapacity: null }),
    verifiedCeiling,
  }
  return { reads, limit: verifiedWithdrawalLimit(reads) }
}
