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
  | "claim"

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
  named: boolean
  claimPending: boolean
  registrationsUnread: boolean
  depositOwed: boolean
  railPending: boolean | undefined
  upgrade: UpgradeState
  rerootPending: boolean | undefined
  current: boolean
  locked: boolean
  lockChecked: boolean
  demo: boolean
  oldWithdrawable: boolean
  moving: boolean
}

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

export function actionWaitCode(
  action: WalletAction,
  verdict: ActionVerdict,
): ErrorCode | undefined {
  if (verdict === "moving") return "backupPasskey.balanceMoving"
  if (verdict === "backup")
    return action === "savings" ? "backupPasskey.savingsWaits" : "backupPasskey.linkWaits"
  return undefined
}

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
