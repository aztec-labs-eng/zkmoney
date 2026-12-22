import type { Address, Hex } from 'viem';

/** Days to keep behind the current day before pruning stale nonce counters. */
export const EXPIRATION_TIME_DAYS = 1;

/** A `ResolverSharedSecretSealed` of one account to one operator, at its place in the chain. */
export type IndexedHandover = {
  account: Address;
  handover: Hex;
  blockNumber: bigint;
  logIndex: number;
};

/** What the handover index holds for one account of a registry and operator. */
export type HandoverLookup = {
  /** The account's latest handover at or below `cursor`, if the index holds one. */
  handover?: IndexedHandover;
  /** The last block the index covers; undefined until the indexer's first run. */
  cursor?: bigint;
};

/**
 * The gateway's shared state: the per-(user, day) nonce counters and the handover index. Backed by LMDB
 * (single-process dev/e2e) or Postgres (prod, shared by the gateway fleet and the indexer) — see
 * {@link LmdbResolverStore} / {@link PgResolverStore}.
 */
export interface ResolverStore {
  /** Allocates the next nonce for `(userIdentifier, day)`, starting at 0. */
  nextNonce(userIdentifier: Hex, day: number): Promise<number>;

  /** Drops nonce counters from days outside the retention window. Returns the number dropped. */
  pruneNonces(currentDay: number): Promise<number>;

  /**
   * The account's indexed handover to `operator` in `registry`, and the cursor of that registry and operator. The
   * handover is at least as new as the cursor, so the blocks after the cursor hold every later handover.
   */
  readHandover(registry: Address, account: Address, operator: Address): Promise<HandoverLookup>;

  /** The last block the index of `registry` and `operator` covers; undefined until the indexer's first run. */
  readHandoverCursor(registry: Address, operator: Address): Promise<bigint | undefined>;

  /**
   * Keeps the latest handover of each account, by block and log index, among `handovers` and the indexed ones, and
   * moves the cursor up to `throughBlock`, in one transaction. The cursor never moves back.
   */
  writeHandovers(
    registry: Address,
    operator: Address,
    handovers: IndexedHandover[],
    throughBlock: bigint,
  ): Promise<void>;

  close(): Promise<void>;
}

/** Whether `a` comes after `b` in the chain. */
export function isLaterHandover(
  a: Pick<IndexedHandover, 'blockNumber' | 'logIndex'>,
  b: Pick<IndexedHandover, 'blockNumber' | 'logIndex'>,
): boolean {
  return a.blockNumber > b.blockNumber || (a.blockNumber === b.blockNumber && a.logIndex > b.logIndex);
}

/** The latest of `handovers` for each account, with lowercase addresses. */
export function latestHandovers(handovers: IndexedHandover[]): IndexedHandover[] {
  const latest = new Map<string, IndexedHandover>();
  for (const handover of handovers) {
    const account = handover.account.toLowerCase() as Address;
    const held = latest.get(account);
    if (held === undefined || isLaterHandover(handover, held)) {
      latest.set(account, { ...handover, account });
    }
  }
  return [...latest.values()];
}
