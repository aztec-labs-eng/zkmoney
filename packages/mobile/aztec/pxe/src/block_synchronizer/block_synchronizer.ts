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
    const _evtStart = Date.now();
    const eventDetail = event.type === 'blocks-added'
      ? `blocks=${event.blocks.length}, range=[${event.blocks[0]?.number}..${event.blocks.at(-1)?.number}]`
      : event.type === 'chain-checkpointed'
        ? `checkpoint=${event.checkpoint.checkpoint.number}`
        : event.type === 'chain-pruned'
          ? `pruneToBlock=${event.block.number}`
          : `block=${(event as any).block?.number}`;
    console.log(`[BlockSynchronizer.handleBlockStreamEvent] type=${event.type} ${eventDetail}`);

    const _tTips = Date.now();
    await this.l2TipsStore.handleBlockStreamEvent(event);
    console.log(`[BlockSynchronizer.handleBlockStreamEvent] l2TipsStore.handleBlockStreamEvent done in ${Date.now() - _tTips}ms`);

    switch (event.type) {
      case 'blocks-added': {
        if (this.config.syncChainTip === undefined || this.config.syncChainTip === 'proposed') {
          const lastBlock = event.blocks.at(-1)!;
          const blockNum = lastBlock.header.getBlockNumber();
          console.log(`[BlockSynchronizer.handleBlockStreamEvent] blocks-added: updating anchor to block ${blockNum}...`);
          const _t = Date.now();
          await this.updateAnchorBlockHeader(lastBlock.header);
          console.log(`[BlockSynchronizer.handleBlockStreamEvent] blocks-added: anchor updated in ${Date.now() - _t}ms`);
        }
        break;
      }
      case 'chain-checkpointed': {
        if (this.config.syncChainTip === 'checkpointed') {
          const lastBlock = event.checkpoint.checkpoint.blocks.at(-1)!;
          console.log(`[BlockSynchronizer.handleBlockStreamEvent] chain-checkpointed: updating anchor...`);
          const _t = Date.now();
          await this.updateAnchorBlockHeader(lastBlock.header);
          console.log(`[BlockSynchronizer.handleBlockStreamEvent] chain-checkpointed: anchor updated in ${Date.now() - _t}ms`);
        } else {
          console.log(`[BlockSynchronizer.handleBlockStreamEvent] chain-checkpointed: SKIPPED (syncChainTip=${this.config.syncChainTip})`);
        }
        break;
      }
      case 'chain-proven': {
        if (this.config.syncChainTip === 'proven') {
          console.log(`[BlockSynchronizer.handleBlockStreamEvent] chain-proven: fetching block header ${event.block.number}...`);
          const _t = Date.now();
          const blockHeader = await this.node.getBlockHeader(BlockNumber(event.block.number));
          console.log(`[BlockSynchronizer.handleBlockStreamEvent] chain-proven: getBlockHeader done in ${Date.now() - _t}ms`);
          if (blockHeader) {
            await this.updateAnchorBlockHeader(blockHeader);
          }
        }
        break;
      }
      case 'chain-finalized': {
        if (this.config.syncChainTip === 'finalized') {
          console.log(`[BlockSynchronizer.handleBlockStreamEvent] chain-finalized: fetching block header ${event.block.number}...`);
          const _t = Date.now();
          const blockHeader = await this.node.getBlockHeader(BlockNumber(event.block.number));
          console.log(`[BlockSynchronizer.handleBlockStreamEvent] chain-finalized: getBlockHeader done in ${Date.now() - _t}ms`);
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

        const newAnchorBlockHeader = await this.node.getBlockHeader(BlockHash.fromString(event.block.hash));

        if (!newAnchorBlockHeader) {
          throw new Error(
            `Block header for block number ${event.block.number} and hash ${event.block.hash} not found during chain prune.`,
          );
        }

        await this.store.transactionAsync(async () => {
          await this.noteStore.rollback(event.block.number, currentAnchorBlockNumber);
          await this.privateEventStore.rollback(event.block.number, currentAnchorBlockNumber);
          await this.updateAnchorBlockHeader(newAnchorBlockHeader);
        });
        break;
      }
    }
    console.log(`[BlockSynchronizer.handleBlockStreamEvent] type=${event.type} DONE in ${Date.now() - _evtStart}ms`);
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
      console.log(`[BlockSynchronizer.sync] already syncing, waiting...`);
      await this.isSyncing;
      console.log(`[BlockSynchronizer.sync] waited for existing sync to finish`);
      return;
    }

    console.log(`[BlockSynchronizer.sync] START`);
    const _t0 = Date.now();
    const isSyncing = this.doSync();
    this.isSyncing = isSyncing;
    try {
      await isSyncing;
      console.log(`[BlockSynchronizer.sync] DONE in ${Date.now() - _t0}ms`);
    } catch (err: any) {
      console.log(`[BlockSynchronizer.sync] FAILED in ${Date.now() - _t0}ms:`, err?.message || err);
      throw err;
    } finally {
      this.isSyncing = undefined;
    }
  }

  private async doSync() {
    let currentHeader;

    try {
      currentHeader = await this.anchorBlockStore.getBlockHeader();
      console.log(`[BlockSynchronizer.doSync] currentHeader block=${currentHeader?.getBlockNumber?.()}`);
    } catch {
      console.log('[BlockSynchronizer.doSync] Header is not set, requesting from the node');
    }
    if (!currentHeader) {
      console.log('[BlockSynchronizer.doSync] fetching genesis block header from node...');
      const _t = Date.now();
      await this.anchorBlockStore.setHeader((await this.node.getBlockHeader(BlockNumber.ZERO))!);
      console.log(`[BlockSynchronizer.doSync] genesis header fetched in ${Date.now() - _t}ms`);
    }
    console.log('[BlockSynchronizer.doSync] calling blockStream.sync()...');
    const _t2 = Date.now();
    await this.blockStream.sync();
    console.log(`[BlockSynchronizer.doSync] blockStream.sync() done in ${Date.now() - _t2}ms`);
  }
}
