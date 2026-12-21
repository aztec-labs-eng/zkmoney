import type { WalletNews } from "@obsidion/front-core/headless"

/** ETH arrived in Investments on 18 Dec 2026; the bell says so once, where Investments is open. */
export const ETH_IN_INVESTMENTS: WalletNews = {
  id: "eth-in-investments",
  at: Date.UTC(2026, 11, 18, 13, 38),
  icon: "eth",
}

/**
 * What the bell announces as new: ETH in Investments while the page lists an investing asset and
 * this device has not opened Investments yet, the same rule the New marks follow.
 */
export const walletNews = (
  listedInvest: readonly string[] | undefined,
  investSeen: boolean,
): readonly WalletNews[] => (listedInvest?.length && !investSeen ? [ETH_IN_INVESTMENTS] : [])
