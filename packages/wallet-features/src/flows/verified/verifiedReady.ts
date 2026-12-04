import type { OxideEnvTuple } from "@obsidion/core/types"
import { verifiedReadiness, type RecordSet, type SipaDeposit } from "@obsidion/front-core/headless"
import { inSipaPool, SIPA_POOL_MAX_AGE_MS } from "../deposit/sipaAddresses"
import type { VerifiedReady } from "./verifiedParts"

const DAY_MS = 24 * 60 * 60_000

const RANK: Record<VerifiedReady["kind"], number> = {
  none: 0,
  authorizing: 1,
  publishing: 2,
  ready: 3,
}

/**
 * What the deposit screen shows for the verified rail at `now`, ms: the furthest along of
 * `account`'s pooled addresses under `set`, the verified set, which the hand-out takes from.
 */
export function selectVerifiedReady(
  { records }: Pick<RecordSet<SipaDeposit>, "records">,
  account: string,
  set: OxideEnvTuple | undefined,
  now: number,
): VerifiedReady {
  let best: VerifiedReady = { kind: "none" }
  const oldestDay = (now - SIPA_POOL_MAX_AGE_MS) / DAY_MS
  for (const record of records) {
    if (!set || !record.verified || !inSipaPool(record, account, set, oldestDay)) continue
    const readiness = verifiedReadiness(record, now)
    const ready: VerifiedReady =
      readiness.status === "ready"
        ? { kind: "ready", address: readiness.address, deadline: readiness.deadline }
        : { kind: readiness.status }
    if (RANK[ready.kind] > RANK[best.kind]) best = ready
  }
  return best
}
