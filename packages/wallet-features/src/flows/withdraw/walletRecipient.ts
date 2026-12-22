import { getAddress } from "viem"
import type { Address } from "viem"

const same = (a?: string | null, b?: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

export const connectedRecipient = (
  account: string,
  saved: readonly { address: string; name?: string }[],
  walletName: string | null | undefined,
): { recipient: Address; name?: string } => ({
  recipient: getAddress(account),
  name: saved.find((w) => same(w.address, account))?.name ?? walletName ?? undefined,
})

export function walletPillName(
  recipient: string | null,
  wallet: {
    saved: boolean
    savedName: string | undefined
    connected: string | null | undefined
    walletName: string | null | undefined
    etherfi: boolean
    fallback: string
  },
): string | undefined {
  if (!recipient || wallet.etherfi) return undefined
  const connected = same(recipient, wallet.connected)
  if (!wallet.saved && !connected) return undefined
  return wallet.savedName ?? (connected ? wallet.walletName : undefined) ?? wallet.fallback
}

export const asksName = (search: string, target: string | null, saved: boolean) =>
  !!search && !!target && !saved

export const addressName = (
  asked: boolean,
  typedName: string,
  savedName: string | undefined,
  ensName: string | undefined,
): string | undefined => (asked && typedName.trim()) || savedName || ensName || undefined
