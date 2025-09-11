import { createLogger } from '../log/pino-logger.js';
import { promiseWithResolvers } from '../promise/utils.js';
import { FifoMemoryQueue } from './fifo_memory_queue.js';
/**
 * A queue that groups items into batches based on a group key.
 *
 * The batching algorithm is greedy, meaning that as long as consecutive items have the same group key then they will
 * be batched together. As soon as an item with a different group key is encountered, the old batch is flushed to the
 * queue and a new batch is started.
 *
 * A batch can also be flushed to the queue if:
 * - it reaches the selected batch size limit
 * - or the batch duration limit is hit (in milliseconds)
 *
 * This ensures that batches don't grow too big and that they are flushed at a minimum rate of 1 batch every interval.
 *
 * The consumer side of this queue will process batches as quickly as possible.
 */
export class BatchQueue {
    processBatch;
    maxBatchSize;
    maxBatchDuration;
    log;
    container = new FifoMemoryQueue();
    currentBatch;
    runningPromise;
    constructor(processBatch, maxBatchSize, maxBatchDuration, log = createLogger('foundation:batch_queue')) {
        this.processBatch = processBatch;
        this.maxBatchSize = maxBatchSize;
        this.maxBatchDuration = maxBatchDuration;
        this.log = log;
    }
    /**
     * Put an item in the queue. It will be routed based on the given key
     * @param item - The item to add
     * @param key - The group key for this item
     * @returns A promise that resolves or rejects when the batch this item is part of is processed
     */
    put(item, key) {
        if (!this.runningPromise) {
            return Promise.reject(new Error('BatchQueue is not started'));
        }
        let currentBatch = this.currentBatch;
        if (!currentBatch || currentBatch.key !== key || currentBatch.items.length >= this.maxBatchSize) {
            this.flushCurrentBatch();
            this.log.trace('Creating new batch', { key });
            currentBatch = {
                items: [],
                key,
                deferred: promiseWithResolvers(),
                enqueueTimeout: setTimeout(this.flushCurrentBatch, this.maxBatchDuration),
            };
            this.currentBatch = currentBatch;
        }
        currentBatch.items.push(item);
        if (currentBatch.items.length >= this.maxBatchSize) {
            this.flushCurrentBatch();
        }
        return currentBatch.deferred.promise;
    }
    /**
     * Immediately flushes the current batch, starting a new one
     */
    flushCurrentBatch = () => {
        if (this.currentBatch) {
            this.log.trace('Flushing batch', { size: this.currentBatch.items.length, key: this.currentBatch.key });
            clearTimeout(this.currentBatch.enqueueTimeout);
            this.container.put(this.currentBatch);
            this.currentBatch = undefined;
        }
    };
    /**
     * Starts the queue.
     */
    start() {
        if (this.runningPromise) {
            return;
        }
        this.runningPromise = this.container.process(this.execProcessor);
    }
    /**
     * Stops the queue. Any items in the queue will continue to be processed but new items won't be accepted anymore
     * @returns A promise that resolves when the queue is drained completely
     */
    stop() {
        const runningPromise = this.runningPromise;
        this.runningPromise = undefined;
        if (!runningPromise) {
            return Promise.resolve();
        }
        this.container.end();
        return runningPromise;
    }
    execProcessor = async (batch) => {
        try {
            await this.processBatch(batch.items, batch.key);
            batch.deferred.resolve();
        }
        catch (err) {
            batch.deferred.reject(err);
        }
    };
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiYmF0Y2hfcXVldWUuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJiYXRjaF9xdWV1ZS50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSxPQUFPLEVBQUUsWUFBWSxFQUFFLE1BQU0sdUJBQXVCLENBQUM7QUFDckQsT0FBTyxFQUE2QixvQkFBb0IsRUFBRSxNQUFNLHFCQUFxQixDQUFDO0FBQ3RGLE9BQU8sRUFBRSxlQUFlLEVBQUUsTUFBTSx3QkFBd0IsQ0FBQztBQVN6RDs7Ozs7Ozs7Ozs7Ozs7R0FjRztBQUNILE1BQU0sT0FBTyxVQUFVO0lBTVg7SUFDQTtJQUNBO0lBQ0E7SUFSRixTQUFTLEdBQUcsSUFBSSxlQUFlLEVBQWUsQ0FBQztJQUMvQyxZQUFZLENBQWU7SUFDM0IsY0FBYyxDQUFpQjtJQUV2QyxZQUNVLFlBQStELEVBQy9ELFlBQW9CLEVBQ3BCLGdCQUF3QixFQUN4QixNQUFNLFlBQVksQ0FBQyx3QkFBd0IsQ0FBQztRQUg1QyxpQkFBWSxHQUFaLFlBQVksQ0FBbUQ7UUFDL0QsaUJBQVksR0FBWixZQUFZLENBQVE7UUFDcEIscUJBQWdCLEdBQWhCLGdCQUFnQixDQUFRO1FBQ3hCLFFBQUcsR0FBSCxHQUFHLENBQXlDO0lBQ25ELENBQUM7SUFFSjs7Ozs7T0FLRztJQUNJLEdBQUcsQ0FBQyxJQUFPLEVBQUUsR0FBTTtRQUN4QixJQUFJLENBQUMsSUFBSSxDQUFDLGNBQWMsRUFBRSxDQUFDO1lBQ3pCLE9BQU8sT0FBTyxDQUFDLE1BQU0sQ0FBQyxJQUFJLEtBQUssQ0FBQywyQkFBMkIsQ0FBQyxDQUFDLENBQUM7UUFDaEUsQ0FBQztRQUVELElBQUksWUFBWSxHQUFHLElBQUksQ0FBQyxZQUFZLENBQUM7UUFDckMsSUFBSSxDQUFDLFlBQVksSUFBSSxZQUFZLENBQUMsR0FBRyxLQUFLLEdBQUcsSUFBSSxZQUFZLENBQUMsS0FBSyxDQUFDLE1BQU0sSUFBSSxJQUFJLENBQUMsWUFBWSxFQUFFLENBQUM7WUFDaEcsSUFBSSxDQUFDLGlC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