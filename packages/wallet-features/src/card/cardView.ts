/** What the card screen shows, as pure functions of the card's query states. */
import { WalletError } from "@obsidion/core/errors"
import type {
  CardRow,
  QueryState,
  VaultChainState,
  VaultSummary,
} from "@obsidion/front-core/headless"

export type CardPhase =
  | "loading"
  | "failed"
  /** The Vault is not on chain, or its keys are not with the Vault Manager. */
  | "setup"
  | "apply"
  | "pending"
  | "declined"
  /** Approved, with no active card. */
  | "issue"
  | "active"

interface Reads {
  vault: QueryState<VaultSummary>
  application: QueryState<{ status: string }>
  cards: QueryState<CardRow[]>
}

/** The Vault Manager knows no Vault of this account: the View answers 404. */
function vaultUnknown(state: QueryState<VaultSummary>): boolean {
  return (
    state.status === "failed" &&
    state.error instanceof WalletError &&
    state.error.code === "card.refused" &&
    state.error.data?.status === "404"
  )
}

/** The card that screens act on: the newest one that is not cancelled. */
export function activeCard(cards: readonly CardRow[]): CardRow | undefined {
  return [...cards].reverse().find((c) => c.status === "active")
}

export function cardPhase({ vault, application, cards }: Reads): CardPhase {
  if (vaultUnknown(vault)) return "setup"
  if (vault.status === "failed") return "failed"
  if (vault.status === "pending" || application.status === "pending") return "loading"
  if (application.status === "failed") return "failed"
  switch (application.value.status) {
    case "none":
      return "apply"
    case "pending":
      return "pending"
    case "declined":
      return "declined"
    default:
      if (cards.status === "pending") return "loading"
      if (cards.status === "failed") return "failed"
      return activeCard(cards.value) ? "active" : "issue"
  }
}

/** A card whose Vault note the Vault Manager has not seen: it cannot spend yet. */
export const cardRegistering = (card: CardRow): boolean => card.registered_at === null

/** Whether the card declines new purchases, and by whom it is locked. */
export function cardLock(card: CardRow): "none" | "user" | "system" {
  if (card.system_locked || card.provider_blocked || card.provider_locked) return "system"
  return card.user_locked ? "user" : "none"
}

/**
 * When an open independent withdrawal can complete: `exitAt` in unix seconds against `nowSeconds`.
 * Undefined when none is open.
 */
export function exitStatus(
  chain: Pick<VaultChainState, "exitAmount" | "exitAt">,
  nowSeconds: number,
): { amount: bigint; ready: boolean; remainingSeconds: number } | undefined {
  if (chain.exitAmount === 0n) return undefined
  const remaining = Math.max(0, chain.exitAt - nowSeconds)
  return { amount: chain.exitAmount, ready: remaining === 0, remainingSeconds: remaining }
}

/**
 * Whether the Vault belongs to an earlier account address, so the account takes it over with its
 * recovery secret. The owner that applies is the pending one once its time has come.
 */
export function ownerMismatch(
  chain: Pick<VaultChainState, "owner" | "pendingOwner" | "ownerAt">,
  account: string,
  nowSeconds: number,
): boolean {
  const pending = chain.ownerAt > 0 && nowSeconds >= chain.ownerAt
  const owner = pending ? chain.pendingOwner : chain.owner
  return owner.toLowerCase() !== account.toLowerCase()
}
