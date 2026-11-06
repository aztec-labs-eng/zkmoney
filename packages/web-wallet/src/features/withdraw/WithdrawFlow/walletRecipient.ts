import { getAddress } from "viem"
import type { Address } from "viem"

/** A wallet pick in flight: the recipient becomes the first account other than `from`. */
export interface WalletFollow {
  from: string | null
}

const same = (a?: string | null, b?: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

/** The connected account as the recipient, under its saved name before the wallet's own. */
export const connectedRecipient = (
  account: string,
  saved: readonly { address: string; name?: string }[],
  walletName: string | null | undefined,
): { recipient: Address; name?: string } => ({
  recipient: getAddress(account),
  name: saved.find((w) => same(w.address, account))?.name ?? walletName ?? undefined,
})

/**
 * What a pending follow does now: `land` on the amount step once the wallet reaches an account it
 * waits for, `drop` off that step or once the wallet settles without one, else `wait`.
 */
export function followOutcome(
  follow: WalletFollow,
  wallet: { connected: string | null | undefined; onAmount: boolean; settling: boolean },
): "land" | "drop" | "wait" {
  const { connected } = wallet
  const landed = !!connected && !same(connected, follow.from)
  if (landed && wallet.onAmount) return "land"
  return !wallet.onAmount || !wallet.settling ? "drop" : "wait"
}

/**
 * The name on a recipient's wallet pill: the recipient's own name (typed, saved or ENS), else the
 * connected wallet's, else the fallback. A typed address that is neither saved nor connected, and
 * the ether.fi Cash contact, get no pill.
 */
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
