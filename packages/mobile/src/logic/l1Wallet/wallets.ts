/** A wallet app the picker offers, as WalletConnect's registry lists it. */
export interface Wallet {
  name: string
  /** Its app's own link, such as `rainbow://`: whether it is installed, and how a pairing opens it. */
  scheme: string
  logo: string
  /** Its App Store page, for one that is not installed. */
  store: string
}

const logo = (id: string) =>
  `https://explorer-api.walletconnect.com/v3/logo/sm/${id}?projectId=5c279a09a046c07de82ed3b5f1379704`

// ponytail: a fixed list; Base is out until it takes WalletConnect pairings.
export const WALLETS: Wallet[] = [
  {
    name: "Rabby",
    scheme: "rabby://",
    logo: logo("255e6ba2-8dfd-43ad-e88e-57cbb98f6800"),
    store: "https://apps.apple.com/app/id6474381673",
  },
  {
    name: "Rainbow",
    scheme: "rainbow://",
    logo: logo("7a33d7f1-3d12-4b5c-f3ee-5cd83cb1b500"),
    store: "https://apps.apple.com/app/id1457119021",
  },
  {
    name: "MetaMask",
    scheme: "metamask://",
    logo: logo("eebe4a7f-7166-402f-92e0-1f64ca2aa800"),
    store: "https://apps.apple.com/app/id1438144202",
  },
  {
    name: "Trust Wallet",
    scheme: "trust://",
    logo: logo("7677b54f-3486-46e2-4e37-bf8747814f00"),
    store: "https://apps.apple.com/app/id1288339409",
  },
  {
    name: "Uniswap Wallet",
    scheme: "uniswap://",
    logo: logo("bff9cf1f-df19-42ce-f62a-87f04df13c00"),
    store: "https://apps.apple.com/app/id6443944476",
  },
  {
    name: "Zerion",
    scheme: "zerion://",
    logo: logo("73f6f52f-7862-49e7-bb85-ba93ab72cc00"),
    store: "https://apps.apple.com/app/id1456732565",
  },
]

/** The link that hands a pairing URI to `wallet`'s app. */
export const pairingLink = (wallet: Wallet, uri: string) =>
  `${wallet.scheme}wc?uri=${encodeURIComponent(uri)}`

/** The picker's groups: the wallets on this phone first, then the rest, each in list order. */
export function walletGroups(installed: ReadonlySet<string>) {
  return {
    installed: WALLETS.filter((w) => installed.has(w.scheme)),
    popular: WALLETS.filter((w) => !installed.has(w.scheme)),
  }
}

/** A connected wallet's address as its chip shows it, such as 0x9f4D…c3X9. */
export const shortWallet = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`
