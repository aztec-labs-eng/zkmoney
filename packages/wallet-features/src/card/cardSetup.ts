/**
 * What the card section shows and does next, from facts that are already loaded: the application,
 * the cards of the Card API, and the Vault the chain holds. Selectors only: no read, no clock.
 */
import type { ApplicationStatus, CardRow, VaultFigures } from "@obsidion/front-core/headless"
import { usdAtomicFloor } from "../format"

/** Registration states of a card on its Vault, as the Card API names them. */
export type RegistrationState = "pending" | "registered" | "rejected"

export interface CardFacts {
  /** `unread` until the Card API answers; `none` when the account never applied. */
  application: "unread" | "none" | ApplicationStatus
  cards: readonly CardRow[]
  /** Whether `Vault.init` ran on chain for the account's first Vault: read from the node. */
  vaultCreated: boolean
}

/** The next thing the account does to have a working card, in order. */
export type CardStep =
  | "apply"
  | "applicationPending"
  | "applicationDenied"
  | "issue"
  | "createVault"
  | "register"
  | "ready"

/** The card the account uses now: its newest card that is not cancelled. */
export function selectActiveCard(cards: readonly CardRow[]): CardRow | undefined {
  const active = cards.filter((card) => card.status === "active")
  return active[active.length - 1]
}

export function selectCardStep(facts: CardFacts): CardStep {
  switch (facts.application) {
    case "unread":
    case "none":
      return "apply"
    case "creating":
    case "pending":
      return "applicationPending"
    case "denied":
      return "applicationDenied"
    case "approved":
      break
  }
  const card = selectActiveCard(facts.cards)
  if (!card) return "issue"
  if (!facts.vaultCreated) return "createVault"
  return card.registration === "registered" ? "ready" : "register"
}

/** An amount in token base units, as the dollar figure a screen shows. */
export function units(text: string | bigint): string {
  return usdAtomicFloor(BigInt(text))
}

export interface CardBalances {
  /** What the card can spend now: deposits that are final, plus card credit, less open holds. */
  available: string
  credit: string
  deposited: string
  /** What the user may withdraw at once with the Card System's co-signature. */
  withdrawable: string
  /** Purchases not yet paid on chain, with the dollar amount their holds take. */
  pending: { count: number; held: string }
  /** Why part of the funds is not available to withdraw, each with its dollar figure. */
  held: { reason: string; amount: string }[]
}

export function selectBalances(figures: VaultFigures): CardBalances {
  const holds = figures.pendingPurchases.reduce(
    (sum, p) => sum + BigInt(p.backing_units) + BigInt(p.held_units),
    0n,
  )
  return {
    available: units(figures.availableToSpendUnits),
    credit: units(figures.cardCreditUnits),
    deposited: units(figures.depositedUnits),
    withdrawable: units(figures.availableToWithdrawUnits),
    pending: { count: figures.pendingPurchases.length, held: units(holds) },
    held: figures.heldReasons.map((r) => ({ reason: r.reason, amount: units(r.amount) })),
  }
}

/** An independent withdrawal request of the Vault, with its due time. */
export interface WithdrawalRequestRow {
  amount: string
  /** Unix seconds: from this time `execute_withdrawal` pays it. */
  due: number
  /** Whether it is due at `nowSeconds`. */
  ready: boolean
}

export function selectRequests(
  requests: readonly { amount: bigint; due: bigint }[],
  nowSeconds: number,
): WithdrawalRequestRow[] {
  return requests
    .map((r) => ({
      amount: units(r.amount),
      due: Number(r.due),
      ready: Number(r.due) <= nowSeconds,
    }))
    .sort((a, b) => a.due - b.due)
}

/** A dollar amount the user typed, as base units. Throws on a figure with a sub-cent part. */
export function parseDollars(text: string, decimals = 18): bigint | undefined {
  const m = /^\s*\$?\s*([0-9][0-9,]*)(?:\.([0-9]{1,2}))?\s*$/.exec(text)
  if (!m) return undefined
  const whole = BigInt((m[1] ?? "0").replace(/,/g, ""))
  const cents = BigInt((m[2] ?? "").padEnd(2, "0") || "0")
  return (whole * 100n + cents) * 10n ** BigInt(decimals - 2)
}
