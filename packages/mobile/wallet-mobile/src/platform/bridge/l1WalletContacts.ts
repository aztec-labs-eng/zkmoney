import {
  ContactStorage,
  isZeroAddress,
  upsertDepositL1WalletContact as persistDepositL1WalletContact,
  upsertSavedL1WalletContact,
  type UpsertDepositL1WalletContactParams,
} from "@obsidion/front-core"
import { isAddress } from "viem"

import { asyncStorageAdapter } from "../adapters"
import {
  UNKNOWN_PROVIDER_SLUG,
  WALLETS,
  normalizeWalletName,
  walletProviderSlug,
  walletProviderSlugByName,
} from "../../wallet/wallets"

export { upsertSavedL1WalletContact }

/** Resolve WalletConnect catalog metadata, then persist the deposit-attested row. */
export async function upsertDepositL1WalletContact({
  address,
  walletId,
  walletName,
  walletImageUrl,
  walletProvider,
  lastUsedAt,
}: UpsertDepositL1WalletContactParams): Promise<void> {
  if (!isAddress(address) || isZeroAddress(address)) return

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

export interface UpdateSavedL1WalletContactParams {
  /** Identity of the row being edited (from the recents list). */
  originalAddress: string
  provider: string
  /** New values from the "Edit wallet" form. */
  address: string
  name?: string | null
}

/**
 * Rewrite a saved/attested L1 wallet row from the withdraw picker's edit form
 * (label and/or address). ContactStorage records replaced addresses so the old
 * address stops surfacing under "Recent", and creates a saved-recipient row
 * when the edited row was deposit-history-only. Unlike the upsert helpers this
 * THROWS on failure (invalid address, address collision) so the caller can
 * surface the error.
 */
export async function updateSavedL1WalletContact({
  originalAddress,
  provider,
  address,
  name,
}: UpdateSavedL1WalletContactParams): Promise<void> {
  if (!isAddress(address) || isZeroAddress(address)) {
    throw new Error("Invalid address")
  }
  const contactStorage = ContactStorage.get(asyncStorageAdapter)
  await contactStorage.initialize()
  await contactStorage.updateL1WalletContact({
    originalAddress,
    provider,
    address,
    name: name ?? "",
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
  const contactStorage = ContactStorage.get(asyncStorageAdapter)
  await contactStorage.initialize()
  await contactStorage.deleteL1WalletContact({ address, provider })
}
