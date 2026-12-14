/**
 * What the card tab shows, as a pure function of what the Card API and the wallet know. Each
 * screen of the Paper design is one `kind`. The controller feeds it; the views only draw it.
 */
import type {
  ApplicationView,
  CardView,
  TransactionView,
  VaultView,
  WithdrawalView,
} from "./cardApi"

/** A change the user sent that has not applied yet. */
export interface PendingChange {
  kind: "caps" | "controller" | "card" | "registry" | "recovery" | "exit"
  /** L2 seconds at which it applies, or the exit pays out. */
  effectiveAt: number
  /** Exit amount, base units. */
  amount?: bigint
  /** Index in the Vault's exit list; only for exits. */
  exitIndex?: number
}

export interface CardSnapshot {
  /** Whether the Card API knows this account's Vault (it answered `GET /v1/vault`). */
  registered: boolean
  application: ApplicationView
  cards: CardView[]
  vault?: VaultView
  transactions: TransactionView[]
  withdrawals: WithdrawalView[]
  pending: PendingChange[]
  /** The page's L2 clock, seconds. */
  now: number
}

export type CardScreenState =
  | { kind: "apply" }
  | { kind: "pending" }
  | { kind: "denied"; reason?: string }
  | { kind: "setup"; step: "create-card" | "register-card" | "add-funds"; cardId?: string }
  | {
      kind: "card"
      card: CardView
      locked: boolean
      /** Spendable balance, base units. */
      available: bigint
      held: bigint
      vaultTotal: bigint
      cardCredit: bigint
      shortfall: bigint
      withdrawBlockers: string[]
      waitingWithdrawal?: { amount: bigint; status: WithdrawalView["status"] }
      exit?: { amount: bigint; payoutAt: number; ready: boolean; exitIndex: number }
      pendingChanges: PendingChange[]
      transactions: TransactionView[]
    }

const big = (text: string | undefined): bigint => {
  try {
    return BigInt(text ?? "0")
  } catch {
    return 0n
  }
}

/** The card the tab shows: the newest card that is not cancelled. */
export function currentCard(cards: CardView[]): CardView | undefined {
  return [...cards]
    .filter((c) => c.status !== "cancelled")
    .sort((a, b) => b.issuedAt - a.issuedAt)[0]
}

export function screenState(s: CardSnapshot): CardScreenState {
  if (!s.registered || s.application.status === "none") return { kind: "apply" }
  if (s.application.status === "pending") return { kind: "pending" }
  if (s.application.status === "denied") {
    return { kind: "denied", ...(s.application.reason ? { reason: s.application.reason } : {}) }
  }
  const card = currentCard(s.cards)
  if (!card) return { kind: "setup", step: "create-card" }
  if (!card.registered) return { kind: "setup", step: "register-card", cardId: card.id }
  const vault = s.vault
  const deposits = big(vault?.finalDeposits ?? vault?.deposits)
  if (deposits === 0n && s.transactions.length === 0) {
    return { kind: "setup", step: "add-funds", cardId: card.id }
  }
  const open = s.withdrawals.find((w) => w.status === "reserved")
  const exit = s.pending.find((p) => p.kind === "exit")
  const held = big(vault?.pending)
  return {
    kind: "card",
    card,
    locked: card.userLocked || card.status === "locked",
    available: big(vault?.available),
    held,
    vaultTotal: big(vault?.deposits) + big(vault?.cardCredit),
    cardCredit: big(vault?.cardCredit),
    shortfall: big(vault?.shortfall),
    withdrawBlockers: vault?.withdrawBlockers ?? [],
    ...(open ? { waitingWithdrawal: { amount: big(open.amount), status: open.status } } : {}),
    ...(exit && exit.exitIndex !== undefined
      ? {
          exit: {
            amount: exit.amount ?? 0n,
            payoutAt: exit.effectiveAt,
            ready: s.now >= exit.effectiveAt,
            exitIndex: exit.exitIndex,
          },
        }
      : {}),
    pendingChanges: s.pending.filter((p) => p.kind !== "exit"),
    transactions: s.transactions,
  }
}

/** Whether a direct change is still waiting out its delay. */
export const isPending = (change: PendingChange, now: number): boolean => now < change.effectiveAt

/** The signed amount shown on a transaction row: purchases subtract, refunds add. */
export function signedAmount(t: TransactionView): bigint {
  const amount = big(t.amount)
  return t.kind === "purchase" ? -amount : amount
}
