/**
 * The withdrawal methods, and what each one is for. Every method is data: the chain it settles on,
 * the output it leads with, and what it makes the user confirm first. A new destination — another
 * card programme, an Optimism or Arbitrum address — is another entry here, not another branch in
 * the screen.
 */
import type { WithdrawalReceiveAsset } from "./withdrawAssets"
import spyIcon from "../../assets/withdraw/spy-line.svg"
import ethLineIcon from "../../assets/withdraw/eth-line.svg"
import etherfiIcon from "../../assets/withdraw/etherfi.png"

/** Chains a destination can settle on. Only Ethereum has a route today. */
export type WithdrawChain = "ethereum" | "optimism" | "arbitrum"

/**
 * A question a destination makes the user answer before it will withdraw.
 * `unused-address`: this address looks used, which costs the privacy the destination is for.
 */
export type WithdrawConfirmation = "unused-address"

/** What a method claims for itself, next to its name. */
export interface WithdrawBadge {
  label: string
  tone: "recommended" | "privacy"
}

export interface WithdrawShortcut {
  id: string
  name: string
  /** What it does, then what it costs in privacy. One line each, as the frame breaks them. */
  description: readonly [string, string]
  icon: string
  /** The icon sits on the brand gradient unless it brings its own ground, as a logo does. */
  iconPlain?: boolean
  chain: WithdrawChain
  /** Pre-selected output. The user may still change it. */
  defaultAsset: WithdrawalReceiveAsset
  confirmations: readonly WithdrawConfirmation[]
  badges?: readonly WithdrawBadge[]
  /** Listed but not selectable: the route behind it does not exist yet. */
  comingSoon?: boolean
}

export const WITHDRAW_SHORTCUTS: readonly WithdrawShortcut[] = [
  {
    id: "fresh-address",
    name: "Fund a Fresh L1 Address",
    description: [
      "Withdraw ETH to a new address for native gas.",
      "Best for privacy no onchain history links back to you.",
    ],
    icon: spyIcon,
    chain: "ethereum",
    // A new address holds no gas, so anything else lands as value it cannot move.
    defaultAsset: "ETH",
    confirmations: ["unused-address"],
    badges: [
      { label: "Recommended", tone: "recommended" },
      { label: "Higher privacy", tone: "privacy" },
    ],
  },
  {
    id: "any",
    name: "Send to an address",
    description: [
      "Paste or connect an Ethereum address and save it for later. Network fees apply.",
      "The destination address might have onchain history, so privacy is reduced.",
    ],
    icon: ethLineIcon,
    chain: "ethereum",
    defaultAsset: "DAI",
    confirmations: [],
  },
  {
    id: "etherfi",
    name: "Fund an EtherFi Account",
    description: [
      "Get your deposit address from EtherFi first, then save it for next time. Network fees apply.",
      "The protocol destination is publicly known, so privacy is lower.",
    ],
    icon: etherfiIcon,
    iconPlain: true,
    chain: "ethereum",
    defaultAsset: "USDC",
    confirmations: [],
  },
]

/** What an unknown id falls back to, rather than throwing on stale state. */
export const FALLBACK_WITHDRAW_SHORTCUT = WITHDRAW_SHORTCUTS.find((s) => s.id === "any")!

export function withdrawShortcut(id: string): WithdrawShortcut {
  return WITHDRAW_SHORTCUTS.find((s) => s.id === id) ?? FALLBACK_WITHDRAW_SHORTCUT
}

export function asksToConfirm(
  shortcut: WithdrawShortcut,
  confirmation: WithdrawConfirmation,
): boolean {
  return shortcut.confirmations.includes(confirmation)
}
