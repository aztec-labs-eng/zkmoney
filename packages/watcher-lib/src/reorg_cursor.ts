import type { Logger } from '@aztec-labs/foundation/log';
import { createLogger } from '@aztec-labs/foundation/log';

import type { Hex, PublicClient } from 'viem';

export interface BlockRef {
  block: bigint;
  hash: Hex;
}

export interface CursorStore {
  get(): Promise<BlockRef | undefined>;
  set(ref: BlockRef): Promise<void>;
}

export interface ReorgSafeCursorOptions {
  store: CursorStore;
  publicClient: PublicClient;
  maxReorgDepth?: bigint;
  requireCursor?: boolean;
  log?: Logger;
}

export interface ScanFrom {
  from: bigint;
  rewound: boolean;
}

export const DEFAULT_MAX_REORG_DEPTH = 64n;

export class ReorgSafeCursor {
  private readonly maxReorgDepth: bigint;
  private readonly log: Logger;

  constructor(private readonly options: ReorgSafeCursorOptions) {
    this.maxReorgDepth = options.maxReorgDepth ?? DEFAULT_MAX_REORG_DEPTH;
    this.log = options.log ?? createLogger('watcher-lib:reorg-cursor');
  }

  async getScanFrom(chainTip: bigint): Promise<ScanFrom> {
    const { store, publicClient } = this.options;
    const cursor = await store.get();
    if (!cursor) {
      if (this.options.requireCursor) {
        throw new Error('scan cursor missing; seed it before the first poll');
      }
      return { from: chainTip > this.maxReorgDepth ? chainTip - this.maxReorgDepth : 0n, rewound: false };
    }
    const { block: lastScannedBlock, hash: lastScannedHash } = cursor;
    if (chainTip + this.maxReorgDepth < lastScannedBlock) {
      throw new Error(
        `chain tip ${chainTip} is over ${this.maxReorgDepth} blocks behind the scan cursor ${lastScannedBlock}`,
      );
    }
    const reorged =
      lastScannedBlock > chainTip ||
      (await publicClient.getBlock({ blockNumber: lastScannedBlock })).hash !== lastScannedHash;
    if (!reorged) {
      return { from: lastScannedBlock + 1n, rewound: false };
    }

    const rewound = lastScannedBlock > this.maxReorgDepth ? lastScannedBlock - this.maxReorgDepth : 0n;
    this.log.warn(`L1 reorg: rewound scan cursor ${lastScannedBlock} -> ${rewound}`);
    return { from: rewound + 1n, rewound: true };
  }

  advance(block: bigint, hash: Hex): Promise<void> {
    return this.options.store.set({ block, hash });
  }
}
