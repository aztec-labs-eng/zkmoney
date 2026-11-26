/**
 * The PXE store's names: `pxe_data_<rollup>` as upstream `@aztec-labs/wallets`'
 * BrowserEmbeddedWallet names it, plus `_<digest>` of the node endpoint when the node is not the
 * default, so a custom node never writes into the default node's store. `digest` is required,
 * `undefined` for the default node, so a caller cannot drop it by omission.
 */
export function pxeStoreNames(rollupAddress: string, digest: string | undefined) {
  const scope = digest === undefined ? rollupAddress : `${rollupAddress}_${digest}`
  return { dbName: `pxe_data_${scope}`, directory: `.aztec-kv-pxe-${scope}` }
}

/** What every wallet database's name starts with, before its rollup version. */
export const WALLET_DATABASE_PREFIX = "wallet_"

/** The wallet database of one rollup version. */
export const walletDatabaseName = (version: string) => `${WALLET_DATABASE_PREFIX}${version}`
