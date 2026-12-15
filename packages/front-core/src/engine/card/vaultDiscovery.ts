/**
 * Finds the account's Vaults from its secret. A Vault has the address of its index, so the wallet
 * walks the indexes and asks the chain whether each address holds a Vault. It stops after `gap`
 * indexes in a row with none: the wallet makes Vaults in order, so a longer gap means no more.
 */
export interface VaultDiscoveryDeps<V> {
  /** The Vault of one index: its address and what the wallet needs to open it. */
  at(index: number): Promise<{ address: string; vault: V }>
  /** Whether a Vault is deployed at the address. */
  exists(address: string, signal?: AbortSignal): Promise<boolean>
}

export interface FoundVault<V> {
  index: number
  address: string
  vault: V
}

/** Indexes with no Vault that end the walk. */
export const DISCOVERY_GAP = 3
/** The most indexes one walk reads: a fixed request budget. */
export const DISCOVERY_LIMIT = 50

export async function discoverVaults<V>(
  deps: VaultDiscoveryDeps<V>,
  opts: { gap?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<readonly FoundVault<V>[]> {
  const gap = opts.gap ?? DISCOVERY_GAP
  const limit = opts.limit ?? DISCOVERY_LIMIT
  const found: FoundVault<V>[] = []
  let empty = 0
  for (let index = 0; index < limit && empty < gap; index++) {
    opts.signal?.throwIfAborted()
    const { address, vault } = await deps.at(index)
    if (await deps.exists(address, opts.signal)) {
      found.push({ index, address, vault })
      empty = 0
    } else empty++
  }
  return found
}

/** The index a new Vault takes: one past the last found. */
export const nextVaultIndex = (found: readonly { index: number }[]): number =>
  found.reduce((next, v) => Math.max(next, v.index + 1), 0)
