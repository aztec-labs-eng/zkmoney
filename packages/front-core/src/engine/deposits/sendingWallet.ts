import type { Contacts } from "../contacts/contacts"
import { upsertDepositL1WalletContact } from "../contacts/l1WalletContacts"

export type SavedWallets = Pick<Contacts, "upsertL1WalletContact">

export function saveSendingWallet(
  contacts: SavedWallets | null | undefined,
  wallet: { address: string; walletName?: string },
  now: () => number,
): void {
  if (!contacts) return
  void upsertDepositL1WalletContact(contacts, { ...wallet, lastUsedAt: now() })
}
