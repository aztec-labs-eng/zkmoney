import {
  ContactStorage,
  updateSavedL1WalletContact,
  upsertDepositL1WalletContact as persistDepositL1WalletContact,
  upsertSavedL1WalletContact,
  type UpsertDepositL1WalletContactParams,
} from "@obsidion/front-core"

import {
  UNKNOWN_PROVIDER_SLUG,
  WALLETS,
  normalizeWalletName,
  walletProviderSlug,
  walletProviderSlugByName,
} from "../../wallet/wallets"

export { updateSavedL1WalletContact, upsertSavedL1WalletContact }

/** Resolve WalletConnect catalog metadata, then persist the deposit-attested row. */
export async function upsertDepositL1WalletContact({
  address,
  walletId,
  walletName,
  walletImageUrl,
  walletProvider,
  lastUsedAt,
}: UpsertDepositL1WalletContactParams): Promise<void> {
  const provider =
    walletProvider ??
    (walletId ? walletProviderSlug(walletId) : walletProviderSlugByName(walletName))
  const wallet = WALLETS.find((candidate) => candidate.slug === provider)
  const imageUrl = walletImageUrl ?? wallet?.image_url
  const cleanName = normalizeWalletName(walletName)
  const displayName =
    (cleanName || undefined) ??
    wallet?.name ??
    (provider === UNKNOWN_PROVIDER_SLUG ? "External Wallet" : provider)

  await persistDepositL1WalletContact({
    address,
    walletId,
    walletName: displayName,
    walletImageUrl: imageUrl,
    walletProvider: provider,
    lastUsedAt,
  })
}

export interface DeleteSavedL1WalletContactParams {
  /** Identity of the row being removed (from the recents list). */
  address: string
  provider: string
}

/**
 * Remove an L1 wallet row from the withdraw picker's "Remove wallet?" sheet.
 * Soft-deletes in ContactStorage (a tombstone keeps deposit-history echoes of
 * the address from resurfacing under "Recent"); a fresh deposit or re-save
 * revives it. Like `updateSavedL1WalletContact`, THROWS on failure so the
 * caller can surface the error.
 */
export async function deleteSavedL1WalletContact({
  address,
  provider,
}: DeleteSavedL1WalletContactParams): Promise<void> {
  await ContactStorage.get().deleteL1WalletContact({ address, provider })
}
