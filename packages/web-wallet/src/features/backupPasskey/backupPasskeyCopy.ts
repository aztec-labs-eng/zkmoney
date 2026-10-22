import {
  fundingStarted,
  moveProgress,
  type BackupRotationAttention,
  type BackupRotationRecord,
} from "@obsidion/front-core"

/** The five steps the panel lists, in order. */
export const rotationSteps = [
  "Create backup",
  "Approve the change",
  "Fund",
  "Waiting for the network",
  "Finishing",
] as const

/** Which step a saved record is on; `rotationSteps.length` once every step is done. */
export function stepIndex(record: BackupRotationRecord): number {
  switch (record.phase) {
    case "created":
      return 1
    case "signed":
      return fundingStarted(record) ? 3 : 2
    case "published":
    case "funded":
    case "swept":
      return 3
    case "rerooted":
    case "moved":
      return 4
    default:
      return rotationSteps.length
  }
}

/** The line under the current step. */
export function stepDetail(record: BackupRotationRecord): string | undefined {
  switch (record.phase) {
    case "signed":
      return fundingStarted(record) ? "Your funding is on its way." : undefined
    case "published":
      return "Your funding is on its way."
    case "funded":
      return "Your funding arrived. Waiting for the network to install the key."
    case "swept":
      return "Waiting for the network to install the key."
    case "rerooted":
      return "Installing the key."
    case "moved": {
      const moved = moveProgress(record)
      return moved && moved.included < moved.total
        ? `Moving your balance (${moved.included} of ${moved.total}).`
        : "Moving your balance."
    }
    default:
      return undefined
  }
}

export const entryCopy = {
  row: "Add a backup passkey",
  checking: "Checking…",
  unreadable: "Could not check, try again",
  /** Shown under the entry whenever it shows: the browser cannot tell which options this device has. */
  phoneRoute:
    "To add a phone as your backup, use Chrome with Google Password Manager on this computer, or a security key.",
}

export const fundCopy = {
  destination: "Your new account",
  fees: "Fees",
  receive: "You'll receive",
  approvals: "Approvals",
  approvalsValue: (now: number, moves: number) => `${now} now, then ${moves} to move your balance`,
  takes: "Takes",
  takesValue: "Up to 40 minutes",
  tabCanClose: "You can close this tab while it waits.",
  noCancel: "You cannot cancel once the funding is sent.",
  fund: "Fund and continue",
}

export const panelCopy = {
  approve: "Continue",
  approving: "Approving…",
  cancel: "Cancel",
  checkAgain: "Check again",
  tryAgain: "Try again",
  startOver: "Start over",
  done: "Done",
  doneLine:
    "Your backup passkey is ready. It opens this account on any device once that device signs in by tag.",
  cancelled: "Cancelled.",
  /** The passkey already saved on the device stays there; the account never lists it. */
  leftoverPasskey:
    "The backup passkey stays on your device but does not open this account. You can delete it from your passkey manager.",
  /** From `signed` on, the approval already given stays usable until the account next changes. */
  approvalStays: "The approval you gave stays usable until your account next changes.",
  conflict: "Your passkeys changed on another device. Start again from the current list.",
  unverifiable: "Could not check, try again",
  declined: "The passkey request was closed or timed out.",
  unavailable: "This version cannot create a backup passkey yet.",
}

/**
 * What each attention state says and what the user can do about it from here. Once funded, only
 * the settlement can move the attempt on, so a funded state offers no action.
 */
export function attentionCopy(
  reason: BackupRotationAttention,
  record: BackupRotationRecord,
): { line: string; actions: ("checkAgain" | "cancel" | "startOver")[] } {
  switch (reason) {
    case "stranded":
      return {
        line: "Your funding is held at the deposit address. Nothing to do yet.",
        actions: [],
      }
    case "route":
      return {
        line: "The network is not paying for this right now.",
        actions: fundingStarted(record) ? [] : ["checkAgain", "cancel"],
      }
    case "corrupt":
      return fundingStarted(record)
        ? {
            line: "Your funding is held at the deposit address. Keep this browser; support can recover it.",
            actions: [],
          }
        : { line: "This attempt's record is damaged.", actions: ["startOver"] }
    case "move":
      return {
        line: "Part of your balance could not be moved yet. It stays yours on your previous account.",
        actions: [],
      }
    default:
      return unknownReason(reason)
  }
}

function unknownReason(reason: never): never {
  throw new Error(`backup add: unknown attention ${String(reason)}`)
}
