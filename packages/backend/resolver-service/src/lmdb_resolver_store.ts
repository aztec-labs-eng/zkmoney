import type { AztecAsyncMap } from '@aztec-labs/kv-store';
import { type AztecLMDBStoreV2, openStoreAt, openTmpStore } from '@aztec-labs/kv-store/lmdb-v2';

import { MAX_NONCE } from '@obsidion/core/constants';

import type { Address, Hex } from 'viem';

import {
  EXPIRATION_TIME_DAYS,
  type HandoverLookup,
  type IndexedHandover,
  type ResolverStore,
  isLaterHandover,
  latestHandovers,
} from './resolver_store.js';

/** An {@link IndexedHandover} as LMDB holds it: the block number as a decimal string. */
type StoredHandover = { handover: Hex; blockNumber: string; logIndex: number };

const indexKey = (...addresses: Address[]) => addresses.map(address => address.toLowerCase()).join(':');

/** LMDB-backed {@link ResolverStore}: single-process state for dev and e2e. */
export class LmdbResolverStore implements ResolverStore {
  private constructor(
    private readonly store: AztecLMDBStoreV2,
    private readonly nonces: AztecAsyncMap<string, number>,
    private readonly handovers: AztecAsyncMap<string, StoredHandover>,
    private readonly cursors: AztecAsyncMap<string, string>,
  ) {}

  static async open(dataDir: string): Promise<LmdbResolverStore> {
    return LmdbResolverStore.#withMaps(await openStoreAt(dataDir));
  }

  /** Ephemeral store for tests. */
  static async openEphemeral(): Promise<LmdbResolverStore> {
    return LmdbResolverStore.#withMaps(await openTmpStore('resolver-service', true));
  }

  static #withMaps(store: AztecLMDBStoreV2): LmdbResolverStore {
    return new LmdbResolverStore(
      store,
      store.openMap('nonces'),
      store.openMap('handovers'),
      store.openMap('handover_cursors'),
    );
  }

  nextNonce(userIdentifier: Hex, day: number): Promise<number> {
    const key = `${userIdentifier}:${day}`;
    // The read-modify-write runs in one store transaction so concurrent gateway requests for the same key can't be
    // handed the same nonce — duplicates would derive the same SIPA, colliding two resolutions on one SIPA
    // and breaking unlinkability.
    return this.store.transactionAsync(async () => {
      const current = (await this.nonces.getAsync(key)) ?? 0;
      if (current >= MAX_NONCE) {
        throw new Error(`nonce space exhausted for ${key}`);
      }
      await this.nonces.set(key, current + 1);
      return current;
    });
  }

  async close(): Promise<void> {
    await this.store.close();
  }

  async pruneNonces(currentDay: number): Promise<number> {
    const threshold = currentDay - EXPIRATION_TIME_DAYS;
    let dropped = 0;
    for await (const key of this.nonces.keysAsync()) {
      if (Number(key.slice(key.lastIndexOf(':') + 1)) < threshold) {
        await this.nonces.delete(key);
        dropped++;
      }
    }
    return dropped;
  }

  async readHandover(registry: Address, account: Address, operator: Address): Promise<HandoverLookup> {
    // The cursor first: a handover read after it is at least as new.
    const cursor = await this.readHandoverCursor(registry, operator);
    const stored = await this.handovers.getAsync(indexKey(registry, operator, account));
    return {
      cursor,
      handover: stored && {
        account: account.toLowerCase() as Address,
        handover: stored.handover,
        blockNumber: BigInt(stored.blockNumber),
        logIndex: stored.logIndex,
      },
    };
  }

  async readHandoverCursor(registry: Address, operator: Address): Promise<bigint | undefined> {
    const cursor = await this.cursors.getAsync(indexKey(registry, operator));
    return cursor === undefined ? undefined : BigInt(cursor);
  }

  writeHandovers(
    registry: Address,
    operator: Address,
    handovers: IndexedHandover[],
    throughBlock: bigint,
  ): Promise<void> {
    return this.store.transactionAsync(async () => {
      for (const handover of latestHandovers(handovers)) {
        const handoverKey = indexKey(registry, operator, handover.account);
        const stored = await this.handovers.getAsync(handoverKey);
        if (
          stored === undefined ||
          isLaterHandover(handover, { blockNumber: BigInt(stored.blockNumber), logIndex: stored.logIndex })
        ) {
          await this.handovers.set(handoverKey, {
            handover: handover.handover,
            blockNumber: handover.blockNumber.toString(),
            logIndex: handover.logIndex,
          });
        }
      }
      const cursor = await this.readHandoverCursor(registry, operator);
      if (cursor === undefined || throughBlock > cursor) {
        await this.cursors.set(indexKey(registry, operator), throughBlock.toString());
      }
    });
  }
}
