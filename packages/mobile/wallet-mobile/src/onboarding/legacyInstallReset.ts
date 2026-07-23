/**
 * Launch-time own-record reconciliation — deliberately NOT a migration, and
 * deliberately non-destructive: the only action it can drive is the `kept`+stale
 * self-heal (the caller lands a sponsored `updateUserL2Address` re-pointing the
 * own Registry record at the current L2 address + rollup). A mismatched or absent
 * record is a no-op — restore login and the Profile re-enter affordance own those
 * states; nothing here mutates local tag state or claims on-chain names. A record
 * still on a frozen rollup whose migration has not completed is deferred
 * untouched: the migration flow owns the frozen→canonical transition.
 */

export type LegacyInstallResetOutcome =
  /** Registered and the record matches the local tag; `stale` → caller self-heals. */
  | { status: "kept"; tag: string; stale: boolean }
  /** Unregistered, tag-less, or record under a different nameHash: nothing to reconcile. */
  | { status: "noop" }
  /** Frozen-rollup record, migration not completed: hands off, re-evaluated next launch. */
  | { status: "deferred" }
  /** The Registry read failed; decided nothing, retried next launch. */
  | { status: "failed"; error: unknown }

export interface OwnRegistryUser {
  nameHash: string
  l2Address: string
  rollupVersion: bigint
}

export interface LegacyInstallResetDeps {
  /** `Registry.getUser(ownOxideAccount)`; null when the account is unregistered. */
  readOwnUser(): Promise<OwnRegistryUser | null>
  /** Wire nameHash for a bare tag (`composeWireNameHash` on the manifest domain). */
  composeNameHash(tag: string): string
  /** The locally persisted tag, normalized; null if none. */
  localTag: string | null
  /** The wallet's Aztec L2 address + live rollup version (staleness check only). */
  ownL2Address: string
  currentRollupVersion: bigint
  /** Has THIS account completed the migration off `version`? Gates frozen-record self-heal. */
  isMigrationCompletedFor(version: bigint): Promise<boolean>
}

export async function runLegacyInstallReset(
  deps: LegacyInstallResetDeps,
): Promise<LegacyInstallResetOutcome> {
  let user: OwnRegistryUser | null
  try {
    user = await deps.readOwnUser()
  } catch (error) {
    // Transport failure — decide nothing on a read we don't have.
    return { status: "failed", error }
  }

  if (!user || !deps.localTag || !eqHex(deps.composeNameHash(deps.localTag), user.nameHash)) {
    return { status: "noop" }
  }

  const onCurrentRollup = user.rollupVersion === deps.currentRollupVersion
  if (!onCurrentRollup && !(await deps.isMigrationCompletedFor(user.rollupVersion))) {
    // A frozen record before its migration completes is the migration's detection
    // signal AND its transition to own — never re-point it from here.
    return { status: "deferred" }
  }
  const stale = !onCurrentRollup || !eqHex(user.l2Address, deps.ownL2Address)
  return { status: "kept", tag: deps.localTag, stale }
}

/**
 * Only `kept` gates future launches with the terminal marker. `deferred` resolves
 * once migration completes; `noop` may NEVER resolve (an absent/mismatched record
 * is a human-owned state — restore login or profile tag re-entry); `failed` is
 * transient. All three re-evaluate next launch off the shared TTL-cached read.
 */
export function isTerminalResetOutcome(
  outcome: LegacyInstallResetOutcome,
): outcome is Extract<LegacyInstallResetOutcome, { status: "kept" }> {
  return outcome.status === "kept"
}

function eqHex(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}
