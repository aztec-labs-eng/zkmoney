import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  verifiedReadiness,
  type OperationRecord,
  type RecordSet,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import { inSipaPool, SIPA_POOL_MAX_AGE_MS, verifiedOffer } from "./sipaAddresses"
import type { VerifiedFillRun } from "./verifiedAddresses"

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
 * Where the account's credential stands, by kind: the verified feature's `CredentialStanding`,
 * which its caller passes in so that this feature imports nothing of that one.
 */
export interface VerifiedStanding {
  kind: "none" | "renew" | "valid"
}

/** What tells whether a verified address is still being prepared. */
export interface VerifiedPreparing {
  /** When the pool's fill counts from, ms: `issuedSince`. */
  since: number
  /** `verifiedFill`'s newest run. */
  fill: VerifiedFillRun | undefined
  standing: VerifiedStanding
  operations: Pick<RecordSet<OperationRecord>, "records">
}

/**
 * What the deposit screen shows for the verified rail at `now`, ms: the address `verifiedOffer`
 * names for `account` under `set`, the verified set, as the hand-out does, else the furthest along
 * of the pooled ones, else `authorizing` while the fill for `since` may still derive one.
 *
 * An unauthorized step counts while its Operation may still authorize the address: in every state
 * but `failed` under a credential that is not `valid`, as only a valid one sends it again. A settled
 * one counts until `verifiedAddresses` writes it authorized.
 */
export function selectVerifiedReady(
  { records }: Pick<RecordSet<SipaDeposit>, "records">,
  account: string,
  set: OxideEnvTuple | undefined,
  now: number,
  { since, fill, standing, operations }: VerifiedPreparing,
): VerifiedReady {
  if (!set) return { kind: "none" }
  const offer = verifiedOffer(records, account, set, now)
  const offered = offer && verifiedReadiness(offer, now)
  if (offered?.status === "ready")
    return { kind: "ready", address: offered.address, deadline: offered.deadline }
  const failed = new Set(
    operations.records.filter((r) => r.state === "failed").map((r) => r.operationId),
  )
  const live = (record: SipaDeposit): SipaDeposit =>
    standing.kind === "valid"
      ? record
      : {
          ...record,
          verified: {
            ...record.verified!,
            authorizations: record.verified!.authorizations.filter(
              (a) => a.authorized || !failed.has(a.operationId),
            ),
          },
        }
  let best: Waiting = "none"
  const oldestDay = (now - SIPA_POOL_MAX_AGE_MS) / DAY_MS
  for (const record of records) {
    if (!inSipaPool(record, account, set, oldestDay, "verified")) continue
    const { status } = verifiedReadiness(live(record), now)
    if (status !== "ready" && RANK[status] > RANK[best]) best = status
  }
  if (best !== "none") return { kind: best }
  // A record with no authorization counts only through the fill that derives it.
  const filling = fill?.since === since ? fill.state === "running" : standing.kind === "valid"
  return filling ? { kind: "authorizing" } : { kind: "none" }
}
