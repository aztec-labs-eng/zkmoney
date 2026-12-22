import type {
  MetadataMigrationPhase,
  MetadataMigrationRecord,
  SavingsAccount,
} from "@obsidion/front-core/headless"
import type { WalletAction } from "../actionGate"
import { finishCopy } from "../cutover/cutoverCopy"
import type { UpgradeStatus } from "./upgradeState"
import { codeCopy } from "../errorCatalog"
import { usdBalance } from "../format"

export const upgradePhaseLabel: Record<MetadataMigrationPhase, string> = {
  preparing: "Preparing your upgrade",
  broadcasting: "Sending your upgrade",
  awaitingMessages: "Updating your account",
  subscribing: "Setting up your account on the new version",
  recovering: "Sending your remaining money",
  arriving: "Your money is on its way",
  waiting: "Setting up your account on the new version",
  done: "Upgrade complete",
  needsAttention: "Your upgrade needs attention",
  needsApproval: "Your upgrade needs your approval",
}

export function upgradeWaitText(record: MetadataMigrationRecord | null): string | undefined {
  if (record?.phase !== "waiting" || !record.waitReason?.length) return undefined
  return record.waitReason
    .map((code) => codeCopy({ code }))
    .filter(Boolean)
    .join(" ")
}

export function upgradePhaseText(record: MetadataMigrationRecord): string {
  return upgradeWaitText(record) ?? upgradePhaseLabel[record.phase]
}

export const upgradeRunTitle: Record<SavingsAccount, string> = {
  main: "Main Account upgrade",
  savings: "Savings upgrade",
}

const haltStopText: Record<NonNullable<MetadataMigrationRecord["halt"]>, string> = {
  submission:
    "We couldn't confirm whether your transaction went through. Report this issue so we can check it.",
  account:
    "Your wallet setup changed after this upgrade started sending transactions, so it stopped. Report this issue so the team can look into it.",
  reverted:
    "A step in your upgrade failed, so it stopped. Report this issue so the team can look into it.",
  recipient:
    "The address prepared for one of your payments no longer matches, so that payment wasn't sent. Report this issue so the team can look into it.",
}

export function upgradeStopText(record: MetadataMigrationRecord, hard: boolean): string {
  if (record.phase === "needsApproval") return "Your upgrade needs another approval to continue."
  if (record.halt && hard) return haltStopText[record.halt]
  if (record.halt === "account" || (record.stale && !published(record)))
    return "Your upgrade plan is out of date. Continue to prepare it again; you may be asked to approve again."
  if (record.stale)
    return "Your upgrade no longer matches what was prepared. Try again to check whether it can continue."
  if (record.refused) return "The passkey request was closed or timed out. Continue to try again."
  return "Your upgrade couldn't finish a step. Continue to try again."
}

export function continueLabel(record: MetadataMigrationRecord): string {
  if (record.phase === "needsAttention" && record.stale && published(record)) return "Try again"
  return finishCopy.resume
}

const REOPEN_PHASES: ReadonlySet<string> = new Set([
  "preparing",
  "broadcasting",
  "needsAttention",
  "needsApproval",
])

export function reopenScreen(
  record: MetadataMigrationRecord,
  hard: boolean,
): "left" | "finish" | "error" | undefined {
  if (!REOPEN_PHASES.has(record.phase)) return undefined
  if (hard) return "error"
  if (record.fundsSent) return "finish"
  if (record.phase === "needsAttention" && !record.halt && !record.refused && !record.stale)
    return "error"
  return "left"
}

export function upgradeStopReason(record: MetadataMigrationRecord): string {
  if (record.halt === "submission")
    return "We couldn't confirm whether your transaction went through"
  if (record.halt === "account") return "Your wallet setup changed"
  if (record.halt === "reverted") return "A step failed"
  if (record.halt === "recipient") return "A prepared address changed"
  return "A step could not finish"
}

const published = (record: MetadataMigrationRecord) =>
  !!record.bootstrapTx || !!record.subscriptionTx

export const recipientNotUpgradedCopy = {
  title: (tag: string) => `@${tag} hasn't upgraded yet`,
  badge: "Not upgraded",
  searchSubtitle: "See your activity. Send money once they upgrade.",
  payHint: (tag: string) =>
    `@${tag} hasn't upgraded yet. You can send money or a request link once they upgrade.`,
  chatHint:
    "You can still see your activity together. You can send money or a request link once they upgrade.",
  requestHint: (tag: string) =>
    `@${tag} hasn't upgraded yet. You can send a request link once they upgrade.`,
  payPageHint: "They haven't upgraded yet. You can pay them once they upgrade.",
}

export const offerCopy = {
  title: "Upgrade to a faster zk.money",
  lead: "Upgrade to send and receive faster. It takes about 40 minutes, and your balance stays safe.",
}

export function migrationSummary(amount: string): string {
  return `${usdBalance(amount)} to the new version`
}

export const actionUpgradeTitle: Record<WalletAction, string> = {
  send: "Upgrade to send",
  receive: "Upgrade to receive",
  deposit: "Upgrade to deposit",
  withdraw: "Upgrade to withdraw",
  link: "Upgrade to create a link",
  requests: "Upgrade to use Requests",
  savings: "Upgrade to use Savings",
  claim: "Upgrade to claim",
}

export const claimUpgradeLead = "Upgrade your account to claim this money"

export const checkingLead = "Checking whether your account needs to upgrade first."

export const finishingCopy = {
  title: "Finish your upgrade",
  lead: "Your account is being set up on the new version. Sending and withdrawing open once it's ready, in a few minutes.",
}

export const followingLead = "Your money is on its way. Nothing more is needed from you."

export function upgradeBannerCopy(
  status: UpgradeStatus,
): { title: string; body?: string; cta?: string } | null {
  switch (status.state) {
    case "offered":
      return {
        title: "Upgrade to keep using zk.money",
        body: "A better wallet with quicker payments.",
        cta: "Upgrade now",
      }
    case "finishing":
      return { title: finishingCopy.title }
    case "running":
    case "stopped":
      return {
        title:
          status.phase === "needsApproval" || status.phase === "needsAttention"
            ? upgradePhaseLabel[status.phase]
            : "Processing your upgrade",
      }
    case "failed":
      return { title: "Couldn't check your old balance", body: "Tap to try again." }
    default:
      return null
  }
}
