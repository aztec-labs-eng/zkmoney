import { ContactStorage, isZeroAddress } from "@obsidion/front-core"
import { isAddress, type Address } from "viem"

import { asyncStorageAdapter } from "../adapters"
import {
  UNKNOWN_PROVIDER_SLUG,
  WALLETS,
  normalizeWalletName,
  walletProviderSlug,
  walletProviderSlugByName,
} from "../../wallet/wallets"
import { logger } from "@obsidion/front-core"

export interface UpsertDepositL1WalletContactParams {
  address: string
  walletId?: string | null
  walletName?: string | null
  walletImageUrl?: string | null
  walletProvider?: string | null
  lastUsedAt?: number
}

export async function upsertDepositL1WalletContact({
  address,
  walletId,
  walletName,
  walletImageUrl,
  walletProvider,
  lastUsedAt,
}: UpsertDepositL1WalletContactParams): Promise<void> {
  // A deposit funded by a token mint reports the zero address as its on-chain
  // funder. The zero address passes viem's `isAddress`, so without this guard
  // it would be persisted as a bogus "External Wallet" L1 contact (and then
  // surface as "External Wallet" / "0x000…" on the deposit row, tx detail, and
  // the contacts list). A mint has no wallet to save — skip it.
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

  try {
    const contactStorage = ContactStorage.get(asyncStorageAdapter)
    await contactStorage.initialize()
    await contactStorage.upsertL1WalletContact({
      name: displayName,
      address: address as Address,
      provider,
      walletId: walletId ?? undefined,
      walletName: displayName,
      imageUrl: imageUrl ?? undefined,
      provenance: "deposit-attested",
      avatar: imageUrl
        ? {
            type: "image",
            url: imageUrl,
          }
        : undefined,
      lastUsedAt,
    })
  } catch (err) {
    logger.warn("[L1WalletContacts] Failed to upsert deposit contact:", err)
  }
}

export interface UpsertSavedL1WalletContactParams {
  address: string
  /** User-typed "Wallet name" from the withdraw address form */
  name?: string | null
  lastUsedAt?: number
}

/**
 * Persist a manually-entered withdrawal recipient (provenance "saved-recipient")
 * so it reappears under "Recent" on the next withdrawal. The withdraw
 * recipient-picker derives its recents from these `l1WalletContacts` + past
 * deposits (see `recentWithdrawWallets` in app/(tabs)/index.tsx), so a named
 * wallet saved here surfaces next time. Sibling to
 * `upsertDepositL1WalletContact` (which writes deposit-attested entries).
 */
export async function upsertSavedL1WalletContact({
  address,
  name,
  lastUsedAt,
}: UpsertSavedL1WalletContactParams): Promise<void> {
  if (!isAddress(address) || isZeroAddress(address)) return

  const displayName = name && name.trim() ? name.trim() : "External Wallet"

  try {
    const contactStorage = ContactStorage.get(asyncStorageAdapter)
    await contactStorage.initialize()
    await contactStorage.upsertL1WalletContact({
      name: displayName,
      address: address as Address,
      provider: "manual",
      walletName: displayName,
      provenance: "saved-recipient",
      // Marks the label user-chosen so future deposit-attested merges keep it.
      userLabeled: displayName !== "External Wallet" ? true : undefined,
      lastUsedAt: lastUsedAt ?? Date.now(),
    })
  } catch (err) {
    logger.warn("[L1WalletContacts] Failed to upsert saved recipient:", err)
  }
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
