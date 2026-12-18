/**
 * Whether a route or button may start an action for the signed-in account. Outside demo mode,
 * an unread or held upgrade lock, or a running or stopped upgrade, blocks every action.
 * Otherwise Withdraw may refund an old balance to L1. Without a refund, each action checks
 * the name, tag claim and upgrade it needs before the backup passkey and sponsored rail.
 * An owed deposit can open after the name check; Receive handles unread registrations itself.
 * New links, Savings moves and trades also wait for a backup passkey add to switch the account.
 * Before the tag is claimed, the actions that spend the balance and the Requests page open as usual, so the
 * account can see what it offers: the balance is empty until the claim lands, so nothing can be
 * spent.
 */
import type { ErrorCode } from "@obsidion/core/errors"
import type { UpgradeState } from "./migration/upgradeState"

export type WalletAction =
  | "send"
  | "receive"
  | "deposit"
  | "withdraw"
  | "link"
  | "requests"
  | "savings"
  | "trade"
  | "claim"

/**
 * - `name`: the account needs a name first.
 * - `home`: the tag claim is still landing; Home shows how far it is. Never for an action that opens
 *   before activation.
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

export interface ActionState {
  /** No identity reads as named. */
  named: boolean
  claimPending: boolean
  /** The registrations can't be read. A signed-in account's tag claim then reads as pending. */
  registrationsUnread: boolean
  depositOwed: boolean
  railPending: boolean | undefined
  upgrade: UpgradeState
  /**
   * A backup passkey add has yet to switch the account onto its two-key account; undefined while
   * the rotations are not read.
   */
  rerootPending: boolean | undefined
  /** The account is current on this version: its lock is released, or no lock is held and its L1 record names it here. */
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
 * switch the account, where nothing claims or reclaims it, so it waits for the switch. `preview`: the
 * action opens while the tag claim is landing, with none of the checks after it.
 */
const NEEDS: Record<
  WalletAction,
  { name?: true; claim?: true; preview?: true; rail?: true; sponsor?: true; switched?: true }
> = {
  send: { name: true, claim: true, preview: true, rail: true, sponsor: true },
  withdraw: { name: true, claim: true, preview: true, rail: true, sponsor: true },
  link: { name: true, claim: true, preview: true, rail: true, sponsor: true, switched: true },
  deposit: { name: true, claim: true },
  receive: { claim: true },
  requests: { claim: true, preview: true },
  savings: { sponsor: true, switched: true },
  trade: { sponsor: true, switched: true },
  claim: { sponsor: true },
}

export function actionVerdict(action: WalletAction, s: ActionState): ActionVerdict {
  const needs = NEEDS[action]
  const upgrade = s.demo ? undefined : upgradeVerdict(s)
  if (upgrade && (s.locked || !s.lockChecked || s.upgrade === "running" || s.upgrade === "stopped"))
    return upgrade
  if (action === "withdraw" && s.oldWithdrawable && !s.demo) return "refund"
  if (needs.name && !s.named) return "name"
  if (action === "deposit" && s.depositOwed) return "open"
  if (needs.claim && s.claimPending && !(action === "receive" && s.registrationsUnread))
    return needs.preview ? "open" : "home"
  if (upgrade) return upgrade
  if (needs.sponsor && s.moving && !s.demo) return "moving"
  if (needs.switched && !s.demo && s.rerootPending !== false)
    return s.rerootPending ? "backup" : "checking"
  if (!needs.rail || s.demo) return "open"
  if (s.railPending === undefined) return "checking"
  return s.railPending ? "registering" : "open"
}

/**
 * The code a press shows for an action that waits on a backup passkey: the balance move, or an add
 * that has yet to switch the account. Nothing for any other verdict.
 */
export function actionWaitCode(
  action: WalletAction,
  verdict: ActionVerdict,
): ErrorCode | undefined {
  if (verdict === "moving") return "backupPasskey.balanceMoving"
  if (verdict === "backup")
    return action === "savings"
      ? "backupPasskey.savingsWaits"
      : action === "trade"
      ? "backupPasskey.tradeWaits"
      : "backupPasskey.linkWaits"
  return undefined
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
