import type { Hex } from 'viem';

export const EXPIRATION_TIME_DAYS = 1;

export interface ResolverStore {
  nextNonce(userIdentifier: Hex, day: number): Promise<number>;

  pruneNonces(currentDay: number): Promise<number>;

  close(): Promise<void>;
}
