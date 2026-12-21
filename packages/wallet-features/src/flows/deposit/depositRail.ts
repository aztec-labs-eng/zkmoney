import type { PinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  selectVerifiedRoutes,
  verifiedSipaSet,
  verifiedTakesUntil,
  type DepositQuoteRail,
  type OperationRecord,
  type QueryState,
  type RecordSet,
  type SipaDeposit,
  type VerifiedDepositsProfile,
  type VerifiedFillRun,
} from "@obsidion/front-core/headless"
import type { HeldCredential } from "@obsidion/sdk"
import { selectVerifiedReady, type VerifiedReady, type VerifiedStanding } from "./verifiedReady"

/** Which address the deposit screen hands out. */
export type DepositRail =
  /** A read the choice needs is pending: the hand-out waits for it. */
  | { kind: "unknown" }
  | { kind: "plain" }
  /** A verified address is ready, or one is prepared or may be: the hand-out waits for it. */
  | { kind: "verified"; ready: Exclude<VerifiedReady, { kind: "none" }> }

/** What the verified rail's choice reads, for an account the screen may offer it to. */
export interface DepositRailReads {
  deployment: QueryState<PinnedOxideDeployment>
  /** The features document's `verifiedDeposits`. */
  profile: VerifiedDepositsProfile | undefined
  credential: QueryState<HeldCredential | null>
  /** Where `credential` stands at `now`, Unix seconds: the verified feature's `selectCredential`. */
  standing(credential: HeldCredential | null, now: number): VerifiedStanding
  /** When the verified pool's fill counts from, ms, the newest request, and its newest run. */
  since: number
  requested: number | undefined
  run: VerifiedFillRun | undefined
  operations: Pick<RecordSet<OperationRecord>, "records">
  /** The addresses this device sent funds to (`selectPaidAddresses`). */
  paid: ReadonlySet<string>
}

/**
 * The one coin a verified address takes under `reads`: its route's token, as a verified SIPA swaps
 * nothing. Undefined while the deployment is unread, or where no bridge takes verified deposits.
 */
export function verifiedCoin(
  reads: Pick<DepositRailReads, "deployment" | "profile"> | undefined,
): string | undefined {
  if (reads?.deployment.status !== "ready") return undefined
  return selectVerifiedRoutes(reads.deployment.value.deployment, reads.profile)?.bridge.underlying
}

/**
 * The rail `account`'s deposit screen hands out on for `token`, the coin sent, at `now`, ms.
 * Verified while `token` is the verified route's own, the credential is valid or up for renewal,
 * and a verified address is ready, being prepared, or prepared once the user asks. Unknown while
 * the deployment or the credential is unread, or while an `issue`'s refresh may replace a credential
 * that stands at none. Plain otherwise: without `reads`, and on a failed read, so no read blocks a
 * deposit.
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
  if (standing.kind === "none")
    return credential.refreshing ? { kind: "unknown" } : { kind: "plain" }
  const set = verifiedSipaSet(routes.bridge.tuple, routes)
  const { since, requested, run, operations, paid } = reads
  const ready = selectVerifiedReady(records, account, set, now, {
    since,
    requested,
    run,
    standing,
    operations,
    paid,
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
 * Whether an address with `record` takes deposits at `now`, ms: a verified one only until its
 * `verifiedTakesUntil`, so none is funded within the margin before its deadline.
 */
export const takesDeposits = (
  record: Pick<SipaDeposit, "sipaAddress" | "verified"> | undefined,
  now: number,
): boolean => !record?.verified || verifiedTakesUntil(record, now) !== undefined
