/** Mirrors WcWallet from @reown/appkit-common-react-native — declared locally
 *  so tsc can resolve the type without depending on Reown's type declarations. */
export interface WcWallet {
  id: string
  name: string
  homepage?: string
  image_id?: string
  image_url?: string
  order?: number
  mobile_link?: string | null
  desktop_link?: string | null
  webapp_link?: string | null
  link_mode?: string | null
  app_store?: string | null
  play_store?: string | null
}

export interface ListedWallet extends WcWallet {
  subtitle: string
}

export const WALLETS: ListedWallet[] = [
  {
    id: "1ae92b26df02f0abca6304df07debccd18262fdf5fe82daa81593582dac9a369",
    name: "Rainbow",
    mobile_link: "rainbow://",
    image_url:
      "https://explorer-api.walletconnect.com/v3/logo/lg/7a33d7f1-3d12-4b5c-f3ee-5cd83cb1b500?projectId=c4b42e6c93587fd3a13652221bab3d74",
    subtitle: "Private | Instant",
  },
  {
    id: "c57ca95b47569778a828d19178114f4db188b89b763c899ba0be274e97267d96",
    name: "MetaMask",
    mobile_link: "metamask://",
    image_url:
      "https://explorer-api.walletconnect.com/v3/logo/lg/eebe4a7f-7166-402f-92e0-1f64ca2aa800?projectId=c4b42e6c93587fd3a13652221bab3d74",
    subtitle: "Not private | Up to 40 minutes",
  },
  {
    // Canonical Reown Coinbase ID — must match
    // ConstantsUtil.COINBASE_CUSTOM_WALLET.id so AppKit's
    // getConnectorTypeByWallet routes through the CoinbaseConnector instead
    // of falling back to WalletConnect (which Coinbase doesn't speak).
    id: "fd20dc426fb37566d803205b19bbc1d4096b248ac04548e3cfb6b3a38bd033aa",
    name: "Coinbase",
    mobile_link: "cbwallet://",
    image_url:
      "https://explorer-api.walletconnect.com/v3/logo/lg/04c88bf0-f115-4686-8c29-90a3d018a400?projectId=c4b42e6c93587fd3a13652221bab3d74",
    subtitle: "Not private | Up to 40 minutes",
  },
  {
    id: "4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0",
    name: "Trust Wallet",
    mobile_link: "trust://",
    image_url:
      "https://explorer-api.walletconnect.com/v3/logo/lg/0528ee7e-16d1-4089-21e3-bbfb41933100?projectId=c4b42e6c93587fd3a13652221bab3d74",
    subtitle: "Not private | Up to 40 minutes",
  },
]
