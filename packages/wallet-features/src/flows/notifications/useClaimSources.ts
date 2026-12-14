import { useMemo } from "react"
import type { ContactRow, PayDetailsStore, Splits } from "@obsidion/front-core/headless"
import { usePayWays } from "../payDetails/usePayWays"
import { useSplits } from "../splits/useSplits"
import type { ClaimSources } from "./notificationText"

/** What names a payer who says they paid in the bell: the account's ways, splits and `contacts`. */
export function useClaimSources(
  session: { payDetails: PayDetailsStore | null; splits: Splits | null },
  contacts: readonly ContactRow[],
): ClaimSources {
  const { details } = usePayWays(session)
  const { records } = useSplits(session)
  const methods = details?.methods
  return useMemo(
    () => ({ methods: methods ?? [], splits: records, contacts }),
    [methods, records, contacts],
  )
}
