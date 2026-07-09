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
  /**
   * Stable, human-readable identifier used as the provider scope on
   * Counterparty identity (`wallet:<slug>:<addressLower>`). Distinct from
   * `id` (Reown content hash) because the hash is opaque and ill-suited to
   * appear in storage keys, log lines, or migration backfill rules. Stable
   * across SDK upgrades — never derive from `name` at runtime.
   */
  slug: string
}

/** Sentinel slug for any provider we cannot derive (legacy records, peer
 *  metadata that doesn't match the WALLETS table). Treated as a real provider
 *  key so multiple unknown counterparties with different addresses still
 *  produce distinct threads. */
export const UNKNOWN_PROVIDER_SLUG = "unknown"

export const WALLETS: ListedWallet[] = [
  {
    id: "1ae92b26df02f0abca6304df07debccd18262fdf5fe82daa81593582dac9a369",
    name: "Rainbow",
    slug: "rainbow",
    mobile_link: "rainbow://",
    image_url:
      "https://explorer-api.walletconnect.com/v3/logo/lg/7a33d7f1-3d12-4b5c-f3ee-5cd83cb1b500?projectId=c4b42e6c93587fd3a13652221bab3d74",
    subtitle: "Private | Instant",
  },
  {
    id: "c57ca95b47569778a828d19178114f4db188b89b763c899ba0be274e97267d96",
    name: "MetaMask",
    slug: "metamask",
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
    slug: "coinbase",
    mobile_link: "cbwallet://",
    image_url:
      "https://explorer-api.walletconnect.com/v3/logo/lg/04c88bf0-f115-4686-8c29-90a3d018a400?projectId=c4b42e6c93587fd3a13652221bab3d74",
    subtitle: "Not private | Up to 40 minutes",
  },
  {
    id: "4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0",
    name: "Trust Wallet",
    slug: "trust",
    mobile_link: "trust://",
    image_url:
      "https://explorer-api.walletconnect.com/v3/logo/lg/0528ee7e-16d1-4089-21e3-bbfb41933100?projectId=c4b42e6c93587fd3a13652221bab3d74",
    subtitle: "Not private | Up to 40 minutes",
  },
]

/**
 * Canonical Reown Coinbase wallet ID — the `id` of the Coinbase entry above.
 * Used by the deposit flow to detect a Coinbase pick and route through the
 * EIP-681 deeplink path instead of WalletConnect (Coinbase doesn't speak WC
 * v2; its MWP requires a Universal Link callback we don't have set up).
 */
export const COINBASE_WALLET_ID = "fd20dc426fb37566d803205b19bbc1d4096b248ac04548e3cfb6b3a38bd033aa"

/** Short display form for a wallet address (0x12...abcd). */
export function truncateAddress(addr: string): string {
  if (addr.length <= 10) return addr
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`
}

/**
 * Resolve a wallet provider slug from its Reown content-hash id. Returns
 * `UNKNOWN_PROVIDER_SLUG` for unknown/missing inputs — never throws, since
 * this runs against legacy records and arbitrary WC peer metadata.
 */
export function walletProviderSlug(walletId: string | null | undefined): string {
  if (!walletId) return UNKNOWN_PROVIDER_SLUG
  const match = WALLETS.find((w) => w.id === walletId)
  return match?.slug ?? UNKNOWN_PROVIDER_SLUG
}

/**
 * Strip emoji from a wallet display name and collapse surrounding whitespace.
 * Some wallets report their WalletConnect peer name with a decorative glyph
 * (Rainbow sends "🌈 Rainbow"); that glyph must not leak into saved contact
 * labels. Returns the cleaned name, or an empty string if nothing remains.
 */
export function normalizeWalletName(walletName: string | null | undefined): string {
  if (!walletName) return ""
  return walletName
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Resolve a wallet provider slug from its display name (case-insensitive).
 * Fallback for records/contacts that carry a `walletName` but no `walletId`.
 */
export function walletProviderSlugByName(walletName: string | null | undefined): string {
  if (!walletName) return UNKNOWN_PROVIDER_SLUG
  const needle = normalizeWalletName(walletName).toLowerCase()
  const match = WALLETS.find((w) => w.name.toLowerCase() === needle)
  return match?.slug ?? UNKNOWN_PROVIDER_SLUG
}
