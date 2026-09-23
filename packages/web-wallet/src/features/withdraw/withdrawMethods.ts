import type { IconName } from "@obsidion/web-ds"
import type { WithdrawalReceiveAsset } from "./withdrawAssets"
import spyIcon from "../../assets/withdraw/spy-line.svg"
import ethLineIcon from "../../assets/withdraw/eth-line.svg"
import etherfiIcon from "../../assets/withdraw/etherfi.png"

export type WithdrawMethodId = "fresh" | "address" | "etherfi"

/** How much of the user's onchain footprint a destination exposes. */
export type PrivacyLevel = "higher" | "reduced" | "lower"

export const PRIVACY_LABEL: Record<PrivacyLevel, string> = {
  higher: "Higher privacy",
  reduced: "Reduced privacy",
  lower: "Lower privacy",
}

export interface WithdrawMethod {
  id: WithdrawMethodId
  path: string
  title: string
  body: string
  icon: IconName
  /** The frame's own mark, where it ships one. `icon` is the fallback for a method without. */
  image?: string
  /** A logo brings its own ground; the brand gradient behind it would fight it. */
  imagePlain?: boolean
  privacy: PrivacyLevel
  recommended?: boolean
  /** Receive asset the form opens on; the form falls back to DAI where the deployment cannot route it. */
  defaultAsset: WithdrawalReceiveAsset
  nameLabel: string
  namePlaceholder: string
  /** A name the form opens with, for a destination whose owner is known. */
  defaultName?: string
}

/** The EtherFi page that shows the user their own deposit address. */
export const ETHERFI_URL = "https://www.ether.fi/app/cash/add/crypto/share-address"

/** The shortcuts under Withdraw, in display order. Connecting a wallet is not one: it is a
 *  way to name a recipient, offered inside the forms where a recipient is asked for. */
export const WITHDRAW_METHODS: readonly WithdrawMethod[] = [
  {
    id: "fresh",
    path: "/withdraw/fresh",
    title: "Fund a Fresh L1 Address",
    body: "Send ETH to a brand new address with zero onchain history. No links back to you. Network fees apply.",
    icon: "wallet",
    image: spyIcon,
    privacy: "higher",
    recommended: true,
    defaultAsset: "ETH",
    nameLabel: "Name this address (optional)",
    namePlaceholder: "e.g. Fresh ETH wallet",
  },
  {
    id: "address",
    path: "/withdraw/address",
    title: "Send to an address",
    body: "Paste any Ethereum address and save it for next time. Reusing a destination builds onchain history, lowering privacy. Network fees apply.",
    icon: "diamond",
    image: ethLineIcon,
    privacy: "reduced",
    defaultAsset: "ETH",
    nameLabel: "Save as (optional)",
    namePlaceholder: "e.g. Rainbow",
  },
  {
    id: "etherfi",
    path: "/withdraw/etherfi",
    title: "Fund an EtherFi Account",
    body: "Deposit to your EtherFi restaking address. The protocol destination is publicly known, so privacy is reduced. Network fees apply.",
    icon: "bank",
    image: etherfiIcon,
    imagePlain: true,
    privacy: "lower",
    defaultAsset: "ETH",
    nameLabel: "Save as (optional)",
    namePlaceholder: "e.g. EtherFi",
    defaultName: "EtherFi",
  },
]

export function withdrawMethod(id: string | undefined): WithdrawMethod | undefined {
  return WITHDRAW_METHODS.find((method) => method.id === id)
}
