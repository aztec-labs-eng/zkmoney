import type { BackupLinkHold, ChunkFit } from "@obsidion/front-core"
import { lockedUntil } from "../migration/residualNotes"

/** Where the user goes to clear a condition; `signOut` to sign in again with the first passkey. */
export type EntryAction = "activity" | "deposit" | "migration" | "savings" | "signOut"

/** What the entry checks. */
export interface EntryConditions {
  /** The session's credential is the account's first passkey. */
  sessionIsRoot: boolean
  verified: boolean
  /** The sign-up registration has yet to reach the rollup; the publish subscribes through it. */
  registering: boolean
  routeLive: boolean
  /** A Savings move has yet to land; it would land on the one-key account. */
  savingsMoving: boolean
  withdrawalInFlight: boolean
  /** An open paylink the add can't take back itself, so it waits on it. */
  linkHold?: BackupLinkHold
  historicBalance: boolean
  balance: bigint
  fundingAmount: bigint
  chunk: ChunkFit
  /** A move plan exists over the live balances. */
  plan: boolean
  /** Sponsored uses left for the whole flow. */
  usesLeft: boolean
}

/** One condition, with what its words need. */
export type EntryCondition =
  | { id: "firstPasskey" }
  /** `finishing` once the account is registered and the registration has yet to land. */
  | { id: "registered"; finishing: boolean }
  | { id: "route" }
  | { id: "savings" }
  | { id: "withdrawal" }
  | { id: "link"; hold?: BackupLinkHold }
  | { id: "migration" }
  | { id: "balance"; need: bigint; have: bigint }
  /** `send`: the self-send that joins the balance's small pieces. */
  | { id: "pieces"; send?: bigint }
  | { id: "synced" }
  | { id: "uses" }

export type EntryBlock = EntryCondition & { done: boolean; action?: EntryAction }

/**
 * Every condition, in the order the first unmet one is named. A Savings move's burn is a withdrawal
 * too, so the withdrawal counts only without one.
 */
export function entryBlocks(c: EntryConditions): EntryBlock[] {
  const hold = c.linkHold
  return [
    { id: "firstPasskey", done: c.sessionIsRoot },
    {
      id: "registered",
      finishing: c.verified && c.registering,
      done: c.verified && !c.registering,
    },
    { id: "route", done: c.routeLive },
    { id: "savings", done: !c.savingsMoving, action: "savings" },
    { id: "withdrawal", done: c.savingsMoving || !c.withdrawalInFlight, action: "activity" },
    {
      id: "link",
      ...(hold && { hold }),
      done: !hold,
      // One that can only expire has nothing to open.
      ...(hold && hold.kind !== "expiry" && { action: "activity" as const }),
    },
    { id: "migration", done: !c.historicBalance, action: "migration" },
    {
      id: "balance",
      need: c.fundingAmount,
      have: c.balance,
      done: c.balance >= c.fundingAmount,
      action: "deposit",
    },
    {
      id: "pieces",
      ...(c.chunk.kind === "short" && { send: c.chunk.chunk }),
      done: c.chunk.kind !== "short",
    },
    { id: "synced", done: c.plan },
    { id: "uses", done: c.usesLeft },
  ]
}

/** The add row's one line for the first unmet condition. */
export function entryLine(
  block: EntryBlock,
  amount: (atomic: bigint) => string,
  date: (sec: number) => string = lockedUntil,
): string {
  switch (block.id) {
    case "firstPasskey":
      return "Use your first passkey to add a backup"
    case "registered":
      return block.finishing
        ? "Your registration is still finishing. Try again in a moment."
        : "This account is not registered yet"
    case "route":
      return "Not available on this network yet"
    case "savings":
      return "Finish your Savings move first"
    case "withdrawal":
      return "Finish your withdrawal first"
    case "link":
      switch (block.hold?.kind) {
        case "creating":
          return "Finish creating your paylink first"
        case "token":
          return "Cancel your paylinks from before the upgrade first"
        case "expiry":
          return `A paylink you made can't be cancelled until it expires on ${date(
            block.hold.until,
          )}. Try again then.`
        default:
          return "Cancel your paylink in Activity first"
      }
    case "migration":
      return "Finish your migration first"
    case "balance":
      return `You need at least ${amount(block.need)} to add a backup`
    case "pieces":
      return `Your balance is in too many small pieces to fund this. Send yourself ${amount(
        block.send ?? 0n,
      )} first.`
    case "synced":
      return "Part of your balance is still syncing. Try again in a moment."
    case "uses":
      return "Not enough sponsored transactions left this period"
  }
}
