import type { WalletNews } from "@obsidion/front-core/headless"

/** ETH arrived in Investments on 18 Dec 2026; the bell says so once, where Investments is open. */
export const ETH_IN_INVESTMENTS: WalletNews = {
  id: "eth-in-investments",
  at: Date.UTC(2026, 11, 18, 13, 38),
  icon: "eth-line",
}

/** What the bell announces as new: ETH in Investments while the page lists an investing asset. */
export const walletNews = (listedInvest: readonly string[] | undefined): readonly WalletNews[] =>
  listedInvest?.length ? [ETH_IN_INVESTMENTS] : []
