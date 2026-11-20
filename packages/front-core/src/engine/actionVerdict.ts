/**
 * Whether the signed-in account may start an action now, and why not. One policy for the action
 * routes and the presses that start an action: a name first, then the tag claim, then the upgrade,
 * then a backup passkey's balance move, then the sponsored rail. A new link or Savings move also
 * waits while a backup passkey add has yet to switch the account. A deposit stays open to the
 * registration that owes it. Withdraw refunds an old version's funds to L1 before anything else,
 * since that needs none of them.
 */
import { balanceMoving, rerootPending, type BackupRotationRecord } from "./backup/backupRotations"
import type { RecordSet } from "./store/persistentStore"
import { derived, type ReadonlyStore } from "./store/store"

export type WalletAction =
  | "send"
  | "receive"
  | "deposit"
  | "withdraw"
  | "link"
  | "requests"
  | "savings"
  | "claim"

/**
 * - `name`: the account needs a name first.
 * - `home`: the tag claim is still landing; Home shows how far it is.
 * - `upgrade`: the account must upgrade first.
 * - `holding`: whether it must upgrade is not known yet.
 * - `moving`: a backup passkey rotation moves the balance, paying with the note the action pays with.
 * - `checking`: whether the sponsored rail carries the account is not known yet.
 * - `registering`: the account's registration has yet to reach the rollup.
 * - `refund`: withdraw refunds an old version's funds to L1.
 * - `backup`: a backup passkey add has yet to switch the account; a link or Savings move made now
 *   stays the old one's.
 */
export type ActionVerdict =
  | "open"
  | "name"
  | "home"
  | "upgrade"
  | "holding"
  | "moving"
  | "checking"
  | "registering"
  | "refund"
  | "backup"

/**
 * - `checking`: what the account holds on old versions, or whether it must upgrade, is not known yet.
 * - `offered`: there is something to move, or the account's registration to update, and no run.
 * - `finishing`: the account's registration is current but not yet active here, with no run here.
 * - `running` / `stopped`: a run is going, or waits for the user.
 * - `failed`: a check of the old versions failed; trying again checks once more.
 */
export type UpgradeState =
  | "none"
  | "checking"
  | "offered"
  | "finishing"
  | "running"
  | "stopped"
  | "failed"

export interface ActionState {
  /** No account reads as named. */
  named: boolean
  claimPending: boolean
  depositOwed: boolean
  railPending: boolean | undefined
  upgrade: UpgradeState
  /**
   * A backup passkey add has yet to switch the account onto its two-key account; undefined while
   * the rotations are not read.
   */
  rerootPending: boolean | undefined
  /** The account's upgrade lock is released: it is current on this version. */
  current: boolean
  /** The account's upgrade lock is held: an upgrade it started is not done. */
  locked: boolean
  /** This page has read the account's upgrade runs, so the lock can be trusted. */
  lockChecked: boolean
  demo: boolean
  /** A frozen old version holds funds that withdraw can refund to L1. */
  oldWithdrawable: boolean
  /** A backup passkey rotation on this device moves the account's balance. */
  moving: boolean
}

/**
 * What each action needs besides the upgrade. `sponsor`: the action pays with the subscription note,
 * so it waits while a backup passkey rotation's balance move spends that note. `switched`: what the
 * action makes is bound to the account that made it and lands after a backup passkey add could
 * switch the account, where nothing claims or reclaims it, so it waits for the switch.
 */
const NEEDS: Record<
  WalletAction,
  { name?: true; claim?: true; rail?: true; sponsor?: true; switched?: true }
> = {
  send: { name: true, claim: true, rail: true, sponsor: true },
  withdraw: { name: true, claim: true, rail: true, sponsor: true },
  link: { name: true, claim: true, rail: true, sponsor: true, switched: true },
  deposit: { name: true, claim: true },
  receive: { claim: true },
  requests: { claim: true },
  savings: { sponsor: true, switched: true },
  claim: { sponsor: true },
}

export function actionVerdict(action: WalletAction, s: ActionState): ActionVerdict {
  const needs = NEEDS[action]
  if (action === "withdraw" && s.oldWithdrawable && !s.demo) return "refund"
  if (needs.name && !s.named) return "name"
  if (action === "deposit" && s.depositOwed) return "open"
  if (needs.claim && s.claimPending) return "home"
  const upgrade = s.demo ? undefined : upgradeVerdict(s)
  if (upgrade) return upgrade
  if (needs.sponsor && s.moving && !s.demo) return "moving"
  if (needs.switched && !s.demo && s.rerootPending !== false)
    return s.rerootPending ? "backup" : "checking"
  if (!needs.rail || s.demo) return "open"
  if (s.railPending === undefined) return "checking"
  return s.railPending ? "registering" : "open"
}

/** A held lock waits for its upgrade; an account current here waits only on one it is known to need. */
export function upgradeVerdict({
  upgrade,
  current,
  locked,
  lockChecked,
}: Pick<ActionState, "upgrade" | "current" | "locked" | "lockChecked">):
  | "upgrade"
  | "holding"
  | undefined {
  if (locked) return "upgrade"
  if (!lockChecked) return "holding"
  switch (upgrade) {
    case "offered":
    case "running":
    case "stopped":
      return "upgrade"
    case "finishing":
    case "failed":
      return current ? undefined : "upgrade"
    case "checking":
      return current ? undefined : "holding"
    case "none":
      return undefined
  }
}

/** Every action's verdict, for a front that shows them all at once. */
export const actionVerdicts = (s: ActionState): Record<WalletAction, ActionVerdict> =>
  Object.fromEntries(
    Object.keys(NEEDS).map((action) => [action, actionVerdict(action as WalletAction, s)]),
  ) as Record<WalletAction, ActionVerdict>

/** What {@link actionState} reads. A front passes its own Stores, and a constant for one it lacks. */
export interface ActionReads {
  /** The signed-in account, and whether it has registered a name. */
  account: ReadonlyStore<{ address: string; named: boolean } | null>
  rotations: ReadonlyStore<RecordSet<BackupRotationRecord>>
  claimPending: ReadonlyStore<boolean>
  depositOwed: ReadonlyStore<boolean>
  railPending: ReadonlyStore<boolean | undefined>
  upgrade: ReadonlyStore<UpgradeState>
  /** The account's upgrade lock, and whether the page has read the account's upgrade runs. */
  lock: ReadonlyStore<{ state: "pending" | "held" | "released"; checked: boolean }>
  oldWithdrawable: ReadonlyStore<boolean>
  demo: boolean
}

/**
 * The account's {@link ActionState}, kept current. Rotations not read yet, or unreadable, leave the
 * switch unknown and move no balance: sends never wait on storage the wallet cannot read.
 */
export function actionState(reads: ActionReads): ReadonlyStore<ActionState> {
  return derived(
    [
      reads.account,
      reads.rotations,
      reads.claimPending,
      reads.depositOwed,
      reads.railPending,
      reads.upgrade,
      reads.lock,
      reads.oldWithdrawable,
    ],
    (
      account,
      rotations,
      claimPending,
      depositOwed,
      railPending,
      upgrade,
      lock,
      oldWithdrawable,
    ): ActionState => {
      const records = rotations.loaded && !rotations.failed ? rotations.records : undefined
      return {
        named: !account || account.named,
        claimPending,
        depositOwed,
        railPending,
        upgrade,
        rerootPending: records && rerootPending(records, account?.address),
        current: lock.state === "released",
        locked: lock.state === "held",
        lockChecked: lock.checked,
        demo: reads.demo,
        oldWithdrawable,
        moving: !!records && balanceMoving(records, account?.address),
      }
    },
  )
}
