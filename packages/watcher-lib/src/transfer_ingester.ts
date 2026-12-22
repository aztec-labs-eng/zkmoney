import { EthAddress } from '@aztec-labs/foundation/eth-address';
import type { Logger } from '@aztec-labs/foundation/log';
import { createLogger } from '@aztec-labs/foundation/log';

import type { Hex, PublicClient } from 'viem';
import { parseAbiItem } from 'viem';

import { scanWindows } from './log_scan.js';
import { type CursorStore, ReorgSafeCursor } from './reorg_cursor.js';

const ERC20_TRANSFER_EVENT = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');

export interface TransferEvent {
  token: EthAddress;
  sender: EthAddress;
  recipient: EthAddress;
  value: bigint;
  block: bigint;
  txHash: Hex;
  logIndex: number;
}

export interface TransferIngesterOptions {
  publicClient: PublicClient;
  cursorStore: CursorStore;
  tokens: EthAddress[];
  window: bigint;
  maxReorgDepth?: bigint;
  requireCursor?: boolean;
  log?: Logger;
  onEvents: (events: TransferEvent[]) => Promise<void>;
  onReorg?: (from: bigint) => Promise<void>;
}

export class TransferIngester {
  private readonly cursor: ReorgSafeCursor;

  constructor(private readonly options: TransferIngesterOptions) {
    this.cursor = new ReorgSafeCursor({
      store: options.cursorStore,
      publicClient: options.publicClient,
      maxReorgDepth: options.maxReorgDepth,
      requireCursor: options.requireCursor,
      log: options.log ?? createLogger('watcher-lib:transfer-ingester'),
    });
  }

  async ingestUpTo(chainTip: bigint, chainTipHash: Hex): Promise<void> {
    const { from, rewound } = await this.cursor.getScanFrom(chainTip);
    if (rewound) {
      await this.options.onReorg?.(from);
    }

    if (from <= chainTip) {
      const range = { fromBlock: from, toBlock: chainTip, window: this.options.window };
      for await (const { logs: events } of scanWindows(range, (fromBlock, toBlock) =>
        this.#fetch(fromBlock, toBlock),
      )) {
        if (events.length > 0) {
          events.sort((a, b) => (a.block !== b.block ? Number(a.block - b.block) : a.logIndex - b.logIndex));
          await this.options.onEvents(events);
        }
      }
    }

    await this.cursor.advance(chainTip, chainTipHash);
  }

  async #fetch(fromBlock: bigint, toBlock: bigint): Promise<TransferEvent[]> {
    if (this.options.tokens.length === 0) {
      return [];
    }
    const logs = await this.options.publicClient.getLogs({
      address: this.options.tokens.map(token => token.toString()),
      event: ERC20_TRANSFER_EVENT,
      fromBlock,
      toBlock,
      strict: true,
    });
    return logs
      .filter(l => l.transactionHash !== null && l.blockNumber !== null && l.logIndex !== null)
      .map(l => ({
        token: EthAddress.fromString(l.address),
        sender: EthAddress.fromString(l.args.from),
        recipient: EthAddress.fromString(l.args.to),
        value: l.args.value,
        block: l.blockNumber!,
        txHash: l.transactionHash!,
        logIndex: l.logIndex!,
      }));
  }
}
