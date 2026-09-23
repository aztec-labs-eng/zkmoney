/**
 * Where a withdrawal can be aimed. Each destination is data: it names the chain it settles on, the
 * output it leads with, and what it insists the user confirm first. A new destination — an
 * ether.fi card, an Optimism or Arbitrum address — is another entry here, not another branch in
 * the screen.
 */
import type { WithdrawalReceiveAsset } from "./withdrawAssets"

/** Chains a destination can settle on. Only Ethereum has a route today. */
export type WithdrawChain = "ethereum" | "optimism" | "arbitrum"

/**
 * A question a destination makes the user answer before it will withdraw.
 * `unused-address`: this address looks used, which costs the privacy the destination is for.
 */
export type WithdrawConfirmation = "unused-address"

export interface WithdrawShortcut {
  id: string
  name: string
  tagline: string
  chain: WithdrawChain
  /** Pre-selected output. The user may still change it. */
  defaultAsset: WithdrawalReceiveAsset
  confirmations: readonly WithdrawConfirmation[]
  /** Listed but not selectable: the route behind it does not exist yet. */
  comingSoon?: boolean
}

export const WITHDRAW_SHORTCUTS: readonly WithdrawShortcut[] = [
  {
    id: "any",
    name: "Any address",
    tagline: "Withdraw to a wallet you already hold",
    chain: "ethereum",
    defaultAsset: "DAI",
    confirmations: [],
  },
  {
    id: "fresh-address",
    name: "New Ethereum address",
    tagline: "Privately fund a fresh address",
    chain: "ethereum",
    // A new address holds no gas, so anything else lands as value it cannot move.
    defaultAsset: "ETH",
    confirmations: ["unused-address"],
  },
  {
    id: "etherfi",
    name: "ether.fi card",
    tagline: "Top up your card from your private balance",
    chain: "ethereum",
    defaultAsset: "USDC",
    confirmations: [],
    comingSoon: true,
  },
]

export const DEFAULT_WITHDRAW_SHORTCUT = WITHDRAW_SHORTCUTS[0]!

/** The destination for `id`, falling back to the default rather than throwing on stale state. */
export function withdrawShortcut(id: string): WithdrawShortcut {
  return WITHDRAW_SHORTCUTS.find((s) => s.id === id) ?? DEFAULT_WITHDRAW_SHORTCUT
}

export function asksToConfirm(
  shortcut: WithdrawShortcut,
  confirmation: WithdrawConfirmation,
): boolean {
  return shortcut.confirmations.includes(confirmation)
}
