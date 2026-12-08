import type { PinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  selectVerifiedRoutes,
  verifiedReadiness,
  verifiedSipaSet,
  type DepositQuoteRail,
  type OperationRecord,
  type QueryState,
  type RecordSet,
  type SipaDeposit,
  type VerifiedDepositsProfile,
} from "@obsidion/front-core/headless"
import type { HeldCredential } from "@obsidion/sdk"
import type { VerifiedFillRun } from "./verifiedAddresses"
import { selectVerifiedReady, type VerifiedReady, type VerifiedStanding } from "./verifiedReady"

/** Which address the deposit screen hands out. */
export type DepositRail =
  /** A read the choice needs is pending: the hand-out waits for it. */
  | { kind: "unknown" }
  | { kind: "plain" }
  /** A verified address is ready, or being prepared: the hand-out waits until it is ready. */
  | { kind: "verified"; ready: Exclude<VerifiedReady, { kind: "none" }> }

/** What the verified rail's choice reads, for an account the screen may offer it to. */
export interface DepositRailReads {
  deployment: QueryState<PinnedOxideDeployment>
  /** The features document's `verifiedDeposits`. */
  profile: VerifiedDepositsProfile | undefined
  credential: QueryState<HeldCredential | null>
  /** Where `credential` stands at `now`, Unix seconds: the verified feature's `selectCredential`. */
  standing(credential: HeldCredential | null, now: number): VerifiedStanding
  /** When the verified pool's fill counts from, ms, and its newest run. */
  since: number
  fill: VerifiedFillRun | undefined
  operations: Pick<RecordSet<OperationRecord>, "records">
}

/**
 * The rail `account`'s deposit screen hands out on for `token` at `now`, ms. Verified while the
 * deployment routes `token` to verified deposits, the credential is valid or up for renewal, and a
 * verified address is ready or being prepared. Unknown while the deployment or the credential is
 * unread. Plain otherwise: without `reads`, and on a failed read, so no read blocks a deposit.
 */
export function selectDepositRail(
  records: Pick<RecordSet<SipaDeposit>, "records">,
  account: string | undefined,
  token: string,
  now: number,
  reads: DepositRailReads | undefined,
): DepositRail {
  if (!reads || !account) return { kind: "plain" }
  const { deployment, credential } = reads
  if (deployment.status === "pending") return { kind: "unknown" }
  if (deployment.status === "failed") return { kind: "plain" }
  const routes = selectVerifiedRoutes(deployment.value.deployment, reads.profile)
  if (!routes || routes.bridge.underlying.toLowerCase() !== token.toLowerCase())
    return { kind: "plain" }
  if (credential.status === "pending") return { kind: "unknown" }
  if (credential.status === "failed") return { kind: "plain" }
  const standing = reads.standing(credential.value, Math.floor(now / 1000))
  if (standing.kind === "none") return { kind: "plain" }
  const set = verifiedSipaSet(routes.bridge.tuple, routes)
  const { since, fill, operations } = reads
  const ready = selectVerifiedReady(records, account, set, now, {
    since,
    fill,
    standing,
    operations,
  })
  return ready.kind === "none" ? { kind: "plain" } : { kind: "verified", ready }
}

/** Whether the hand-out waits on `rail`: its choice is unread, or its address is not ready yet. */
export function railWaits(rail: DepositRail): boolean {
  return rail.kind === "unknown" || (rail.kind === "verified" && rail.ready.kind !== "ready")
}

/** Whether two rails hand out alike and say the same. */
export function sameRail(a: DepositRail, b: DepositRail): boolean {
  if (a.kind !== "verified" || b.kind !== "verified") return a.kind === b.kind
  const [x, y] = [a.ready, b.ready]
  if (x.kind !== "ready" || y.kind !== "ready") return x.kind === y.kind
  return x.address === y.address && x.deadline === y.deadline
}

/** The rail an address's deposits are priced on: its record's. */
export const recordRail = (record: Pick<SipaDeposit, "verified"> | undefined): DepositQuoteRail =>
  record?.verified ? "verified" : "plain"

/**
 * Whether an address with `record` takes deposits at `now`, ms: a verified one only while an
 * authorization of it is ready, so none is funded past its deadline.
 */
export const takesDeposits = (
  record: Pick<SipaDeposit, "sipaAddress" | "verified"> | undefined,
  now: number,
): boolean => !record?.verified || verifiedReadiness(record, now).status === "ready"
