import { verifiedReadiness, type RecordSet, type SipaDeposit } from "@obsidion/front-core/headless"
/** What the deposit screen shows for the verified rail. */
export type VerifiedReady =
  | { kind: "none" }
  | { kind: "authorizing" }
  | { kind: "publishing" }
  /** `deadline` is when the authorization ends, in unix seconds. */
  | { kind: "ready"; address: string; deadline: number }

const RANK: Record<VerifiedReady["kind"], number> = {
  none: 0,
  authorizing: 1,
  publishing: 2,
  ready: 3,
}

/**
 * What the deposit screen shows for the verified rail at `now`, ms: the furthest along of
 * `account`'s verified addresses that nobody was shown.
 */
export function selectVerifiedReady(
  { records }: Pick<RecordSet<SipaDeposit>, "records">,
  account: string,
  now: number,
): VerifiedReady {
  let best: VerifiedReady = { kind: "none" }
  for (const record of records) {
    if (
      !record.verified ||
      record.verified.shownAt !== undefined ||
      record.recipientL2Address.toLowerCase() !== account.toLowerCase()
    )
      continue
    const readiness = verifiedReadiness(record, now)
    const ready: VerifiedReady =
      readiness.status === "ready"
        ? { kind: "ready", address: readiness.address, deadline: readiness.deadline }
        : { kind: readiness.status }
    if (RANK[ready.kind] > RANK[best.kind]) best = ready
  }
  return best
}
