import { createLogger } from '../log/simple-logger.js';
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiYmF0Y2hfcXVldWUuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi9zcmMvcXVldWUvYmF0Y2hfcXVldWUudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEsT0FBTyxFQUFFLFlBQVksRUFBRSxNQUFNLHlCQUF5QixDQUFDO0FBQ3ZELE9BQU8sRUFBNkIsb0JBQW9CLEVBQUUsTUFBTSxxQkFBcUIsQ0FBQztBQUN0RixPQUFPLEVBQUUsZUFBZSxFQUFFLE1BQU0sd0JBQXdCLENBQUM7QUFTekQ7Ozs7Ozs7Ozs7Ozs7O0dBY0c7QUFDSCxNQUFNLE9BQU8sVUFBVTtJQU1YO0lBQ0E7SUFDQTtJQUNBO0lBUkYsU0FBUyxHQUFHLElBQUksZUFBZSxFQUFlLENBQUM7SUFDL0MsWUFBWSxDQUFlO0lBQzNCLGNBQWMsQ0FBaUI7SUFFdkMsWUFDVSxZQUErRCxFQUMvRCxZQUFvQixFQUNwQixnQkFBd0IsRUFDeEIsTUFBTSxZQUFZLENBQUMsd0JBQXdCLENBQUM7UUFINUMsaUJBQVksR0FBWixZQUFZLENBQW1EO1FBQy9ELGlCQUFZLEdBQVosWUFBWSxDQUFRO1FBQ3BCLHFCQUFnQixHQUFoQixnQkFBZ0IsQ0FBUTtRQUN4QixRQUFHLEdBQUgsR0FBRyxDQUF5QztJQUNuRCxDQUFDO0lBRUo7Ozs7O09BS0c7SUFDSSxHQUFHLENBQUMsSUFBTyxFQUFFLEdBQU07UUFDeEIsSUFBSSxDQUFDLElBQUksQ0FBQyxjQUFjLEVBQUUsQ0FBQztZQUN6QixPQUFPLE9BQU8sQ0FBQyxNQUFNLENBQUMsSUFBSSxLQUFLLENBQUMsMkJBQTJCLENBQUMsQ0FBQyxDQUFDO1FBQ2hFLENBQUM7UUFFRCxJQUFJLFlBQVksR0FBRyxJQUFJLENBQUMsWUFBWSxDQUFDO1FBQ3JDLElBQUksQ0FBQyxZQUFZLElBQUksWUFBWSxDQUFDLEdBQUcsS0FBSyxHQUFHLElBQUksWUFBWSxDQUFDLEtBQUssQ0FBQyxNQUFNLElBQUksSUFBSSxDQUFDLFlBQVksRUFBRSxDQUFDO1lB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