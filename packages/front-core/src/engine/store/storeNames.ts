export function pxeStoreNames(rollupAddress: string, digest: string | undefined) {
  const scope = digest === undefined ? rollupAddress : `${rollupAddress}_${digest}`
  return { dbName: `pxe_data_${scope}`, directory: `.aztec-kv-pxe-${scope}` }
}

export const WALLET_DATABASE_PREFIX = "wallet_"

export const walletDatabaseName = (version: string) => `${WALLET_DATABASE_PREFIX}${version}`
