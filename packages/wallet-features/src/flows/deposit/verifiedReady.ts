import type { OxideEnvTuple } from "@obsidion/core/types"
import { verifiedReadiness, type RecordSet, type SipaDeposit } from "@obsidion/front-core/headless"
import { inSipaPool, SIPA_POOL_MAX_AGE_MS, verifiedOffer } from "./sipaAddresses"

const DAY_MS = 24 * 60 * 60_000

/** What the deposit screen shows for the verified rail. */
export type VerifiedReady =
  | { kind: "none" }
  | { kind: "authorizing" }
  | { kind: "publishing" }
  /** `deadline` is when the authorization ends, in unix seconds. */
  | { kind: "ready"; address: string; deadline: number }

type Waiting = Exclude<VerifiedReady["kind"], "ready">

const RANK: Record<Waiting, number> = { none: 0, authorizing: 1, publishing: 2 }

/**
 * What the deposit screen shows for the verified rail at `now`, ms: the address `verifiedOffer`
 * names for `account` under `set`, the verified set, as the hand-out does, else the furthest along
 * of the pooled ones.
 */
export function selectVerifiedReady(
  { records }: Pick<RecordSet<SipaDeposit>, "records">,
  account: string,
  set: OxideEnvTuple | undefined,
  now: number,
): VerifiedReady {
  if (!set) return { kind: "none" }
  const offer = verifiedOffer(records, account, set, now)
  const offered = offer && verifiedReadiness(offer, now)
  if (offered?.status === "ready")
    return { kind: "ready", address: offered.address, deadline: offered.deadline }
  let best: Waiting = "none"
  const oldestDay = (now - SIPA_POOL_MAX_AGE_MS) / DAY_MS
  for (const record of records) {
    if (!record.verified || !inSipaPool(record, account, set, oldestDay)) continue
    const { status } = verifiedReadiness(record, now)
    if (status !== "ready" && RANK[status] > RANK[best]) best = status
  }
  return { kind: best }
}
