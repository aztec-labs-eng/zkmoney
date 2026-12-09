/**
 * What kind of contact a row is, the Contacts filter over kinds, and the privacy rating a row can
 * show truthfully.
 */
import type { ContactRow } from "@obsidion/front-core"
import { ETHERFI_PROVIDER } from "@obsidion/front-core"
import type { PrivacyLevel, PrivacyRing } from "@obsidion/wallet-features/privacyRing"
import type { WalletPrivacy } from "@obsidion/wallet-features/walletPrivacy"

/** A person on zk.money, an external wallet, or an app's address such as ether.fi Cash. */
export type ContactKind = "friend" | "wallet" | "app"

export type ContactFilter = "all" | "friends" | "wallets"

interface KindFields {
  addressKind?: string
  provider?: string
}

export const contactKindOf = (contact: KindFields): ContactKind =>
  contact.addressKind !== "ethereum-l1"
    ? "friend"
    : contact.provider === ETHERFI_PROVIDER
    ? "app"
    : "wallet"

/** "External wallets" holds every Ethereum address, apps included. */
export function filterByKind<T extends KindFields>(
  contacts: readonly T[],
  filter: ContactFilter,
): T[] {
  if (filter === "all") return [...contacts]
  const friends = filter === "friends"
  return contacts.filter((c) => (contactKindOf(c) === "friend") === friends)
}

export interface ContactRating {
  ring: PrivacyRing
  level: PrivacyLevel
}

const PRIVATE: ContactRating = {
  ring: { linked: "clear", activity: "clear", identity: "clear" },
  level: "High",
}

/**
 * A friend is paid by a private transfer on zk.money, which shows no sender, recipient or amount,
 * so every answer is clear. An Ethereum address is rated once every read about it has answered,
 * and not before.
 */
export function contactRating(
  contact: KindFields & Pick<ContactRow, "address">,
  wallets: ReadonlyMap<string, WalletPrivacy>,
): ContactRating | undefined {
  if (contactKindOf(contact) === "friend") return PRIVATE
  const rated = wallets.get(contact.address.toLowerCase())
  return rated && { ring: rated.ring, level: rated.level }
}
