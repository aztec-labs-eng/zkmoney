import { ContactStorage } from "@obsidion/front-core"
import { isAddress, type Address } from "viem"

import { asyncStorageAdapter } from "../adapters"
import {
  UNKNOWN_PROVIDER_SLUG,
  WALLETS,
  walletProviderSlug,
  walletProviderSlugByName,
} from "../../wallet/wallets"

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
  if (!isAddress(address)) return

  const provider =
    walletProvider ??
    (walletId ? walletProviderSlug(walletId) : walletProviderSlugByName(walletName))
  const wallet = WALLETS.find((candidate) => candidate.slug === provider)
  const imageUrl = walletImageUrl ?? wallet?.image_url
  const displayName =
    walletName ??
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
    console.warn("[L1WalletContacts] Failed to upsert deposit contact:", err)
  }
}
