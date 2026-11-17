/**
 * The web wallet a passkey of the app's network signs in at, which upgrades an account on a retired
 * rollup. Staging's passkeys live under `staging.zk.money`, which its wallet shares.
 */
export const webWalletUrl = (network: string | undefined) =>
  network === "mainnet" ? "https://wallet.zk.money" : "https://wallet.staging.zk.money"
