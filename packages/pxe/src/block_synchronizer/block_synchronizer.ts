import { BlockNumber } from '@aztec/foundation/branded-types';
import { type Logger, type LoggerBindings, createLogger } from '@aztec/foundation/log';
import type { AztecAsyncKVStore } from '@aztec/kv-store';
import type { L2TipsKVStore } from '@aztec/kv-store/stores';
import { BlockHash, L2BlockStream, type L2BlockStreamEvent, type L2BlockStreamEventHandler } from '@aztec/stdlib/block';
import type { AztecNode } from '@aztec/stdlib/interfaces/client';
import type { BlockHeader } from '@aztec/stdlib/tx';

import type { BlockSynchronizerConfig } from '../config/index.js';
import type { ContractSyncService } from '../contract_sync/contract_sync_service.js';
import type { AnchorBlockStore } from '../storage/anchor_block_store/anchor_block_store.js';
import type { NoteStore } from '../storage/note_store/note_store.js';
import type { PrivateEventStore } from '../storage/private_event_store/private_event_store.js';

/**
 * The BlockSynchronizer class orchestrates synchronization between PXE and Aztec node, maintaining an up-to-date
 * view of the L2 chain state. It handles block header retrieval, chain reorganizations, and provides an interface
 * for querying sync status.
 */
export class BlockSynchronizer implements L2BlockStreamEventHandler {
  private log: Logger;
  private isSyncing: Promise<void> | undefined;
  protected readonly blockStream: L2BlockStream;

  constructor(
    private node: AztecNode,
    private store: AztecAsyncKVStore,
    private anchorBlockStore: AnchorBlockStore,
    private noteStore: NoteStore,
    private privateEventStore: PrivateEventStore,
    private l2TipsStore: L2TipsKVStore,
    private contractSyncService: ContractSyncService,
    private config: Partial<BlockSynchronizerConfig> = {},
    bindings?: LoggerBindings,
  ) {
    this.log = createLogger('pxe:block_synchronizer', bindings);
    this.blockStream = this.createBlockStream(config);
  }

  protected createBlockStream(config: Partial<BlockSynchronizerConfig>): L2BlockStream {
    return new L2BlockStream(
      this.node,
      this.l2TipsStore,
      this,
      createLogger('pxe:block_stream', this.log.getBindings()),
      {
        batchSize: config.l2BlockBatchSize,
        // Skipping finalized blocks makes us sync much faster - we only need to download blocks other than the latest one
        // in order to detect reorgs, and there can be no reorgs on finalized block, making this safe.
        skipFinalized: true,
      },
    );
  }

  /** Handle events emitted by the block stream. */
  public async handleBlockStreamEvent(event: L2BlockStreamEvent): Promise<void> {
    this.log.info(`[BLOCK_SYNC] Received event: ${event.type}`, {
      eventType: event.type,
      ...(event.type === 'blocks-added' && {
        blockCount: event.blocks.length,
        blockNumbers: event.blocks.map(b => b.number),
        firstBlock: event.blocks[0]?.number,
        lastBlock: event.blocks.at(-1)?.number,
      }),
      ...(event.type !== 'blocks-added' && {
        blockNumber: (event as any).block?.number,
        blockHash: (event as any).block?.hash,
        blockHashLength: (event as any).block?.hash?.length,
        blockHashFalsy: !(event as any).block?.hash,
      }),
    });

    // Log local tips BEFORE handling the event
    try {
      const tipsBefore = await this.l2TipsStore.getL2Tips();
      this.log.info(`[BLOCK_SYNC] Local tips BEFORE handling ${event.type}:`, {
        proposed: { number: tipsBefore.proposed.number, hash: tipsBefore.proposed.hash?.substring(0, 18) },
        proven: { number: tipsBefore.proven.block.number, hash: tipsBefore.proven.block.hash?.substring(0, 18) },
        finalized: { number: tipsBefore.finalized.block.number, hash: tipsBefore.finalized.block.hash?.substring(0, 18) },
        checkpointed: { number: tipsBefore.checkpointed.block.number, hash: tipsBefore.checkpointed.block.hash?.substring(0, 18) },
      });
    } catch (err: any) {
      this.log.error(`[BLOCK_SYNC] ERROR reading local tips BEFORE ${event.type}: ${err.message}`);
    }

    // Handle the event in the tips store
    try {
      await this.l2TipsStore.handleBlockStreamEvent(event);
    } catch (err: any) {
      this.log.error(`[BLOCK_SYNC] ERROR in l2TipsStore.handleBlockStreamEvent for ${event.type}: ${err.message}`);
      throw err;
    }

    // Log local tips AFTER handling the event
    try {
      const tipsAfter = await this.l2TipsStore.getL2Tips();
      this.log.info(`[BLOCK_SYNC] Local tips AFTER handling ${event.type}:`, {
        proposed: { number: tipsAfter.proposed.number, hash: tipsAfter.proposed.hash?.substring(0, 18) },
        proven: { number: tipsAfter.proven.block.number, hash: tipsAfter.proven.block.hash?.substring(0, 18) },
        finalized: { number: tipsAfter.finalized.block.number, hash: tipsAfter.finalized.block.hash?.substring(0, 18) },
        checkpointed: { number: tipsAfter.checkpointed.block.number, hash: tipsAfter.checkpointed.block.hash?.substring(0, 18) },
      });
    } catch (err: any) {
      this.log.error(`[BLOCK_SYNC] ERROR reading local tips AFTER ${event.type}: ${err.message}`);
      // This is the key error we're investigating — log everything we know
      this.log.error(`[BLOCK_SYNC] HASH MISSING after ${event.type}. Event details:`, {
        eventType: event.type,
        eventBlock: (event as any).block,
        eventBlockNumber: (event as any).block?.number,
        eventBlockHash: (event as any).block?.hash,
        eventBlockHashType: typeof (event as any).block?.hash,
        eventBlockHashFalsy: !(event as any).block?.hash,
      });

      // Try reading individual tips to identify which one fails
      for (const tag of ['proposed', 'proven', 'finalized', 'checkpointed'] as const) {
        try {
          const tipNumber = await (this.l2TipsStore as any).getTip?.(tag);
          const tipHash = tipNumber ? await (this.l2TipsStore as any).getStoredBlockHash?.(tipNumber) : 'N/A (no tip)';
          this.log.error(`[BLOCK_SYNC] Tip "${tag}": number=${tipNumber}, hash=${tipHash ? String(tipHash).substring(0, 18) : 'MISSING'}`);
        } catch {
          this.log.error(`[BLOCK_SYNC] Tip "${tag}": cannot read (methods not accessible)`);
        }
      }
    }

    switch (event.type) {
      case 'blocks-added': {
        if (this.config.syncChainTip === undefined || this.config.syncChainTip === 'proposed') {
          const lastBlock = event.blocks.at(-1)!;
          await this.updateAnchorBlockHeader(lastBlock.header);
        }
        break;
      }
      case 'chain-checkpointed': {
        if (this.config.syncChainTip === 'checkpointed') {
          // Get the last block header from the checkpoint
          const lastBlock = event.checkpoint.checkpoint.blocks.at(-1)!;
          await this.updateAnchorBlockHeader(lastBlock.header);
        }
        break;
      }
      case 'chain-proven': {
        if (this.config.syncChainTip === 'proven') {
          const blockHeader = await this.node.getBlockHeader(BlockNumber(event.block.number));
          if (blockHeader) {
            await this.updateAnchorBlockHeader(blockHeader);
          }
        }
        break;
      }
      case 'chain-finalized': {
        if (this.config.syncChainTip === 'finalized') {
          const blockHeader = await this.node.getBlockHeader(BlockNumber(event.block.number));
          if (blockHeader) {
            await this.updateAnchorBlockHeader(blockHeader);
          }
        }
        break;
      }
      case 'chain-pruned': {
        const currentAnchorBlockHeader = await this.anchorBlockStore.getBlockHeader();
        const currentAnchorBlockNumber = currentAnchorBlockHeader.getBlockNumber();
        if (currentAnchorBlockNumber <= event.block.number) {
          this.log.verbose(
            `Ignoring prune event to block ${event.block.number} greater than current anchor block ${currentAnchorBlockNumber}`,
            { pruneEvent: event, currentAnchorBlockHeader: currentAnchorBlockHeader.toInspect() },
          );
          return;
        }

        this.log.warn(`Pruning data after block ${event.block.number} due to reorg`);

        // Note that the following is not necessarily the anchor block that will be used in the transaction - if
        // the chain has already moved past the reorg, we'll also see blocks-added events that will push the anchor
        // forward.
        const newAnchorBlockHeader = await this.node.getBlockHeader(BlockHash.fromString(event.block.hash));

        if (!newAnchorBlockHeader) {
          throw new Error(
            `Block header for block number ${event.block.number} and hash ${event.block.hash} not found during chain prune. This likely indicates a bug in the node, as we receive block stream events and fetch block headers from the same node.`,
          );
        }

        // Operations are wrapped in a single transaction to ensure atomicity.
        await this.store.transactionAsync(async () => {
          await this.noteStore.rollback(event.block.number, currentAnchorBlockNumber);
          await this.privateEventStore.rollback(event.block.number, currentAnchorBlockNumber);
          await this.updateAnchorBlockHeader(newAnchorBlockHeader);
        });
        break;
      }
    }
  }

  /** Updates the anchor block header to the target block */
  private async updateAnchorBlockHeader(blockHeader: BlockHeader) {
    // Whenever the anchor block header is updated, we need to synchronize the private state of contracts again.
    // Therefore, we clear the contract synchronization cache here such that the sync is re-triggered upon new
    // execution.
    this.contractSyncService.wipe();
    this.log.verbose(`Updated pxe last block to ${blockHeader.getBlockNumber()}`, blockHeader.toInspect());
    await this.anchorBlockStore.setHeader(blockHeader);
  }

  /**
   * Syncs PXE and the node by downloading the metadata of the latest blocks, allowing simulations to use
   * recent data (e.g. notes), and handling any reorgs that might have occurred.
   *
   * Note this BlockSynchronizer is designed to let its users control when a synchronization is run,
   * so this component doesn't proactively stay up to date with the blockchain.
   *
   * We do this so PXE can ensure data consistency.
   */
  public async sync() {
    if (this.isSyncing !== undefined) {
      this.log.debug(`Waiting for the ongoing sync to finish`);
      await this.isSyncing;
      return;
    }

    this.log.debug(`Syncing PXE with the node`);
    const isSyncing = this.doSync();
    this.isSyncing = isSyncing;
    try {
      await isSyncing;
    } finally {
      this.isSyncing = undefined;
    }
  }

  private async doSync() {
    let currentHeader;

    try {
      currentHeader = await this.anchorBlockStore.getBlockHeader();
    } catch {
      this.log.debug('Header is not set, requesting from the node');
    }
    if (!currentHeader) {
      // REFACTOR: We should know the header of the genesis block without having to request it from the node.
      await this.anchorBlockStore.setHeader((await this.node.getBlockHeader(BlockNumber.ZERO))!);
    }

    // Log source tips before sync
    try {
      const sourceTips = await this.node.getL2Tips();
      this.log.info(`[BLOCK_SYNC] Source tips before sync:`, {
        proposed: { number: sourceTips.proposed.number, hash: sourceTips.proposed.hash?.substring(0, 18) },
        proven: { number: sourceTips.proven.block.number, hash: sourceTips.proven.block.hash?.substring(0, 18) },
        finalized: { number: sourceTips.finalized.block.number, hash: sourceTips.finalized.block.hash?.substring(0, 18) },
      });
    } catch (err: any) {
      this.log.error(`[BLOCK_SYNC] Failed to get source tips: ${err.message}`);
    }

    await this.blockStream.sync();
  }
}
