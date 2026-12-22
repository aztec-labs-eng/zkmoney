import { isAddress, type Address } from "viem"

import { isZeroAddress } from "../../utils/validate"

import { UNLABELED_L1_NAME, isUserLabel, type Contact, type Contacts } from "./contacts"
import type { EnsNames } from "../../core/services/ens"
import { bestEffort, WalletError } from "../errors"
import { task, type Task } from "../runtime/runtime"
import type { RecordSet } from "../store/persistentStore"

const UNKNOWN_PROVIDER = "unknown"

export const ETHERFI_PROVIDER = "etherfi"

export const ETHERFI_CONTACT_NAME = "ether.fi Cash"

export const isEtherfiContact = (entry: Contact) =>
  entry.addressKind === "ethereum-l1" && entry.l1Wallet?.provider === ETHERFI_PROVIDER

export function savedEtherfiAddress({
  records,
  loaded,
  failed,
}: RecordSet<Contact>): Address | null | undefined {
  if (failed) return null
  if (!loaded) return undefined
  const [row] = records
    .filter((e) => {
      const w = e.l1Wallet
      return isEtherfiContact(e) && !!w && (!w.deletedAt || (w.lastUsedAt ?? 0) > w.deletedAt)
    })
    .sort((a, b) => (b.l1Wallet!.lastUsedAt ?? 0) - (a.l1Wallet!.lastUsedAt ?? 0))
  return row ? (row.address as Address) : null
}

export interface UpsertDepositL1WalletContactParams {
  address: string
  walletId?: string | null
  walletName?: string | null
  walletImageUrl?: string | null
  walletProvider?: string | null
  lastUsedAt?: number
}

export async function upsertDepositL1WalletContact(
  contacts: Pick<Contacts, "upsertL1WalletContact">,
  {
    address,
    walletId,
    walletName,
    walletImageUrl,
    walletProvider,
    lastUsedAt,
  }: UpsertDepositL1WalletContactParams,
): Promise<void> {
  if (!isAddress(address) || isZeroAddress(address)) return

  const provider = walletProvider?.trim() || UNKNOWN_PROVIDER
  const displayName = walletName?.trim() || UNLABELED_L1_NAME
  const imageUrl = walletImageUrl ?? undefined

  await bestEffort(
    "unknown",
    contacts.upsertL1WalletContact({
      name: displayName,
      address: address as Address,
      provider,
      walletId: walletId ?? undefined,
      walletName: displayName,
      imageUrl,
      provenance: "deposit-attested",
      avatar: imageUrl ? { type: "image", url: imageUrl } : undefined,
      lastUsedAt,
    }),
  )
}

export interface UpsertSavedL1WalletContactParams {
  address: string
  name?: string | null
  provider?: string
  lastUsedAt?: number
}

export async function upsertSavedL1WalletContact(
  contacts: Pick<Contacts, "upsertL1WalletContact">,
  { address, name, provider = "manual", lastUsedAt }: UpsertSavedL1WalletContactParams,
): Promise<void> {
  if (!isAddress(address) || isZeroAddress(address)) return

  const labeled = isUserLabel(name)
  const displayName = labeled ? name!.trim() : UNLABELED_L1_NAME

  await bestEffort(
    "unknown",
    contacts.upsertL1WalletContact({
      name: displayName,
      address: address as Address,
      provider,
      walletName: displayName,
      provenance: "saved-recipient",
      userLabeled: labeled || undefined,
      lastUsedAt,
    }),
  )
}

const unnamedL1 = (entry: Contact): boolean =>
  !!entry.l1Wallet && !entry.l1Wallet.deletedAt && !isUserLabel(entry.name)

export function ensContactNames(
  contacts: Pick<Contacts, "view" | "nameUnlabeledL1Contact">,
  names: EnsNames,
): Task {
  return task("ensContactNames", {
    needs: {},
    on: { book: contacts.view },
    every: "once",
    backoff: { baseMs: 1_000, maxMs: 60_000 },
    run: async ({ book: { records, loaded } }) => {
      if (!loaded) return
      await Promise.all(
        records.filter(unnamedL1).map(async ({ address, l1Wallet }) => {
          const name = await bestEffort("unknown", names(address as Address).read())
          if (!name) return
          await contacts.nameUnlabeledL1Contact({ address, provider: l1Wallet!.provider }, name)
        }),
      )
    },
  })
}

export interface UpdateSavedL1WalletContactParams {
  originalAddress: string
  provider: string
  address: string
  name?: string | null
}

export async function updateSavedL1WalletContact(
  contacts: Pick<Contacts, "updateL1WalletContact">,
  { originalAddress, provider, address, name }: UpdateSavedL1WalletContactParams,
): Promise<Contact> {
  if (!isAddress(address) || isZeroAddress(address)) {
    throw new WalletError("unknown", "Invalid address")
  }
  return contacts.updateL1WalletContact({ originalAddress, provider, address, name: name ?? "" })
}
