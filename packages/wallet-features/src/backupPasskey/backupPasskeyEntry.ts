import type { BackupLinkHold, ChunkFit } from "@obsidion/front-core/headless"

export type EntryAction = "activity" | "deposit" | "migration" | "savings" | "signOut"

export interface EntryConditions {
  sessionIsRoot: boolean
  verified: boolean
  registering: boolean
  routeLive: boolean
  savingsMoving: boolean
  withdrawalInFlight: boolean
  linkHold?: BackupLinkHold
  historicBalance: boolean
  upgradeUnfinished: boolean
  balance: bigint
  fundingAmount: bigint
  credited: bigint
  chunk: ChunkFit
  plan: boolean
  usesLeft: boolean
}

export type EntryCondition =
  | { id: "firstPasskey" }
  | { id: "registered"; finishing: boolean }
  | { id: "route" }
  | { id: "savings" }
  | { id: "withdrawal" }
  | { id: "link"; hold: BackupLinkHold }
  | { id: "upgrade" }
  | { id: "migration" }
  | { id: "balance"; need: bigint; have: bigint }
  | { id: "pieces"; send: bigint }
  | { id: "synced" }
  | { id: "uses" }

export type OpenEntryBlock = EntryCondition & { done: false; action?: EntryAction }

export type EntryBlock = OpenEntryBlock | { id: EntryCondition["id"]; done: true }

const met = (id: EntryCondition["id"]): EntryBlock => ({ id, done: true })

const unmet = (condition: EntryCondition, action?: EntryAction): EntryBlock => ({
  ...condition,
  done: false,
  ...(action && { action }),
})

const check = (ok: boolean, condition: EntryCondition, action?: EntryAction) =>
  ok ? met(condition.id) : unmet(condition, action)

export function entryBlocks(c: EntryConditions): EntryBlock[] {
  const hold = c.linkHold
  const enough = c.balance >= c.fundingAmount
  return [
    check(c.sessionIsRoot, { id: "firstPasskey" }),
    check(c.verified && !c.registering, {
      id: "registered",
      finishing: c.verified && c.registering,
    }),
    check(c.routeLive, { id: "route" }),
    check(!c.savingsMoving, { id: "savings" }, "savings"),
    check(c.savingsMoving || !c.withdrawalInFlight, { id: "withdrawal" }, "activity"),
    hold
      ? unmet({ id: "link", hold }, hold.kind === "expiry" ? undefined : "activity")
      : met("link"),
    check(!c.upgradeUnfinished, { id: "upgrade" }, "migration"),
    check(c.upgradeUnfinished || !c.historicBalance, { id: "migration" }, "migration"),
    check(enough, { id: "balance", need: c.fundingAmount, have: c.balance }, "deposit"),
    c.chunk.kind === "short" && enough
      ? unmet({ id: "pieces", send: c.chunk.chunk })
      : met("pieces"),
    check(c.plan, { id: "synced" }),
    check(c.usesLeft, { id: "uses" }),
  ]
}
