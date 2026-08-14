import { isAddress, type Address } from "viem"

import { logger } from "src/utils/logger"
import { isZeroAddress } from "src/utils/validate"

import { ContactStorage } from "./ContactStorage.js"

const UNKNOWN_PROVIDER = "unknown"
const L1_PLACEHOLDER_NAME = "External Wallet"

export interface UpsertDepositL1WalletContactParams {
  address: string
  walletId?: string | null
  walletName?: string | null
  walletImageUrl?: string | null
  walletProvider?: string | null
  lastUsedAt?: number
}

/**
 * Persist the on-chain funder as a deposit-attested L1 contact. A token mint reports the zero
 * address — skip it, it is not a wallet.
 */
export async function upsertDepositL1WalletContact({
  address,
  walletId,
  walletName,
  walletImageUrl,
  walletProvider,
  lastUsedAt,
}: UpsertDepositL1WalletContactParams): Promise<void> {
  if (!isAddress(address) || isZeroAddress(address)) return

  const provider = walletProvider?.trim() || UNKNOWN_PROVIDER
  const displayName = walletName?.trim() || L1_PLACEHOLDER_NAME
  const imageUrl = walletImageUrl ?? undefined

  try {
    await ContactStorage.get().upsertL1WalletContact({
      name: displayName,
      address: address as Address,
      provider,
      walletId: walletId ?? undefined,
      walletName: displayName,
      imageUrl,
      provenance: "deposit-attested",
      avatar: imageUrl ? { type: "image", url: imageUrl } : undefined,
      lastUsedAt,
    })
  } catch (err) {
    logger.warn("[L1WalletContacts] Failed to upsert deposit contact:", err)
  }
}

export interface UpsertSavedL1WalletContactParams {
  address: string
  name?: string | null
  lastUsedAt?: number
}

/** Persist a withdrawal recipient so it reappears as an L1 contact. */
export async function upsertSavedL1WalletContact({
  address,
  name,
  lastUsedAt,
}: UpsertSavedL1WalletContactParams): Promise<void> {
  if (!isAddress(address) || isZeroAddress(address)) return

  const displayName = name?.trim() ? name.trim() : L1_PLACEHOLDER_NAME

  try {
    await ContactStorage.get().upsertL1WalletContact({
      name: displayName,
      address: address as Address,
      provider: "manual",
      walletName: displayName,
      provenance: "saved-recipient",
      userLabeled: displayName !== L1_PLACEHOLDER_NAME ? true : undefined,
      lastUsedAt: lastUsedAt ?? Date.now(),
    })
  } catch (err) {
    logger.warn("[L1WalletContacts] Failed to upsert saved recipient:", err)
  }
}
