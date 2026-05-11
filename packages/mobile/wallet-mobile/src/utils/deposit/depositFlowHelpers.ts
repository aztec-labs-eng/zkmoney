/**
 * Pure helpers for the deposit flow. No React, no side effects — everything
 * here is trivially testable in isolation. Imported by `useDepositFlow`.
 */

/**
 * Canonical Reown Coinbase wallet ID. Used to detect when the user picks
 * Coinbase from the wallet picker so we can route through the EIP-681
 * deeplink path instead of WalletConnect (Coinbase doesn't speak WC v2;
 * its MWP requires a Universal Link callback we don't have set up).
 *
 * Must match the `id` of the Coinbase entry in `src/wallet/wallets.ts`.
 */
export const COINBASE_WALLET_ID = "fd20dc426fb37566d803205b19bbc1d4096b248ac04548e3cfb6b3a38bd033aa"

export function truncateAddress(addr: string): string {
  if (addr.length <= 10) return addr
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`
}
