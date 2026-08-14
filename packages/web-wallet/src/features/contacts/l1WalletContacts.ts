import { ContactStorage, isZeroAddress, type Contact } from "@obsidion/front-core"
import { isAddress, type Address } from "viem"

const UNKNOWN_PROVIDER = "unknown"
const L1_PLACEHOLDER_NAME = "External Wallet"

export interface UpsertDepositL1WalletContactParams {
  address: string
  walletName?: string | null
  walletImageUrl?: string | null
  walletProvider?: string | null
  lastUsedAt?: number
}

/**
 * Persist the on-chain funder as a deposit-attested L1 contact. A token mint
 * reports the zero address — skip it, it is not a wallet.
 */
export async function upsertDepositL1WalletContact({
  address,
  walletName,
  walletImageUrl,
  walletProvider,
  lastUsedAt,
}: UpsertDepositL1WalletContactParams): Promise<void> {
  if (!isAddress(address) || isZeroAddress(address)) return

  const provider = walletProvider?.trim() || UNKNOWN_PROVIDER
  const cleanName = walletName?.trim()
  const displayName = cleanName || L1_PLACEHOLDER_NAME
  const imageUrl = walletImageUrl ?? undefined

  try {
    const contactStorage = ContactStorage.get()
    await contactStorage.initialize()
    await contactStorage.upsertL1WalletContact({
      name: displayName,
      address: address as Address,
      provider,
      walletName: displayName,
      imageUrl,
      provenance: "deposit-attested",
      avatar: imageUrl ? { type: "image", url: imageUrl } : undefined,
      lastUsedAt,
    })
  } catch (err) {
    console.warn("[L1WalletContacts] Failed to upsert deposit contact:", err)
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
    const contactStorage = ContactStorage.get()
    await contactStorage.initialize()
    await contactStorage.upsertL1WalletContact({
      name: displayName,
      address: address as Address,
      provider: "manual",
      walletName: displayName,
      provenance: "saved-recipient",
      userLabeled: displayName !== L1_PLACEHOLDER_NAME ? true : undefined,
      lastUsedAt: lastUsedAt ?? Date.now(),
    })
  } catch (err) {
    console.warn("[L1WalletContacts] Failed to upsert saved recipient:", err)
  }
}

export interface RenameL1WalletContactParams {
  address: string
  provider: string
  name: string
}

/**
 * User rename of an L1 wallet on the contact detail. Same address, new label;
 * empty/placeholder clears back to "External Wallet". Throws on failure so the
 * screen can surface it.
 */
export async function renameL1WalletContact({
  address,
  provider,
  name,
}: RenameL1WalletContactParams): Promise<Contact> {
  if (!isAddress(address) || isZeroAddress(address)) {
    throw new Error("Invalid address")
  }
  const contactStorage = ContactStorage.get()
  await contactStorage.initialize()
  return contactStorage.updateL1WalletContact({
    originalAddress: address,
    provider,
    address,
    name,
  })
}
