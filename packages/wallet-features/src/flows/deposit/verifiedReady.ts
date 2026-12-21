import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  verifiedReadiness,
  type OperationRecord,
  type RecordSet,
  type SipaDeposit,
  type VerifiedFillRun,
} from "@obsidion/front-core/headless"
import { inSipaPool, SIPA_POOL_MAX_AGE_MS, verifiedOffer } from "./sipaAddresses"

const DAY_MS = 24 * 60 * 60_000

/** What the deposit screen shows for the verified rail. */
export type VerifiedReady =
  | { kind: "none" }
  | { kind: "authorizing" }
  | { kind: "publishing" }
  /** An address to show: `deadline` is when its authorization ends, in unix seconds. */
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
  /** When the pool's fill counts from, ms: `verifiedFillSince`. */
  since: number
  /** `verifiedFill`'s newest run. */
  run: VerifiedFillRun | undefined
  standing: VerifiedStanding
  operations: Pick<RecordSet<OperationRecord>, "records">
  /** The addresses this device sent funds to (`selectPaidAddresses`): none is shown again. */
  paid: ReadonlySet<string>
}

/**
 * What the deposit screen shows for the verified rail at `now`, ms: the address `verifiedOffer`
 * names for `account` under `set`, the verified set, as the hand-out does, else the furthest along
 * of the pooled ones, else `authorizing` while the fill for `since` runs, or may still.
 *
 * An unauthorized step counts while its Operation may still authorize the address: in every state
 * but `failed`, so a failed preparation falls back to a plain address until its retry. A settled
 * one counts until `verifiedAddresses` writes it authorized. A fill that threw prepares nothing.
 */
export function selectVerifiedReady(
  { records }: Pick<RecordSet<SipaDeposit>, "records">,
  account: string,
  set: OxideEnvTuple,
  now: number,
  { since, run, standing, operations, paid }: VerifiedPreparing,
): VerifiedReady {
  const offer = verifiedOffer(records, account, set, now, paid)
  const offered = offer && verifiedReadiness(offer, now)
  if (offered?.status === "ready" || offered?.status === "publishing")
    return { kind: "ready", address: offer!.sipaAddress, deadline: offered.deadline }
  const failed = new Set(
    operations.records.filter((r) => r.state === "failed").map((r) => r.operationId),
  )
  const live = (record: SipaDeposit): SipaDeposit => ({
    ...record,
    verified: {
      ...record.verified!,
      authorizations: record.verified!.authorizations.filter(
        (a) => a.authorized || !failed.has(a.operationId),
      ),
    },
  })
  let best: Waiting = "none"
  const oldestDay = (now - SIPA_POOL_MAX_AGE_MS) / DAY_MS
  for (const record of records) {
    if (!inSipaPool(record, account, set, oldestDay, "verified")) continue
    const { status } = verifiedReadiness(live(record), now)
    if (status !== "ready" && RANK[status] > RANK[best]) best = status
  }
  if (best !== "none") return { kind: best }
  // A record with no authorization counts only through the fill that derives it.
  const filling = run?.since === since ? run.state === "running" : standing.kind === "valid"
  return filling ? { kind: "authorizing" } : { kind: "none" }
}
