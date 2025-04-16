import { EventEmitter } from "events"
import { v4 as uuidv4 } from "uuid"

export type TransactionQueueItem = {
  id: string
  txHash?: string
  description: string
  status: "pending" | "signing" | "proving" | "simulating" | "sending" | "success" | "failed"
  progress: number
  error?: string
  startTime: number
  endTime?: number 
  estimatedDuration?: number
}

export class TransactionQueueService extends EventEmitter {
  private queue: TransactionQueueItem[] = []
  private static instance: TransactionQueueService;

  constructor() {
    super()
  }

  /**
   * Get the global singleton instance of TransactionQueueService
   */
  public static getInstance(): TransactionQueueService {
    if (!TransactionQueueService.instance) {
      console.log("[TransactionQueueService] Creating new instance")
      TransactionQueueService.instance = new TransactionQueueService();
    }
    return TransactionQueueService.instance;
  }

  public addToQueue(
    description: string,
    estimatedDuration?: number,
  ): string {
    const id = uuidv4()
    console.log("[TransactionQueueService] Adding item to queue:", id)
    const item: TransactionQueueItem = {
      id,
      description,
      status: "pending",
      progress: 0,
      startTime: Date.now(),
      estimatedDuration,
    }

    this.queue.push(item)
    console.log("[TransactionQueueService] Queue updated, emitting event. Queue size:", this.queue.length)
    this.emit("queueUpdated", this.queue)
    return id
  }

  public updateDescription(
    id: string,
    description: string
  ) {
    console.log("[TransactionQueueService] Updating description for item:", id, "description:", description)
    const item = this.queue.find((item) => item.id === id)
    if (!item) {
      console.log("[TransactionQueueService] Item not found in queue:", id)
      return
    }

    item.description = description
    this.emit("queueUpdated", this.queue)
  }

  public updateStatus(
    id: string,
    status: TransactionQueueItem["status"],
    progress?: number,
    error?: string,
    txHash?: string,
  ) {
    console.log("[TransactionQueueService] Updating status for item:", id, "status:", status)
    const item = this.queue.find((item) => item.id === id)
    if (!item) {
      console.log("[TransactionQueueService] Item not found in queue:", id)
      
      // If we're trying to mark an item as success but it doesn't exist in the queue,
      // create a synthetic record to track this transaction
      if (status === "success" && txHash) {
        console.log("[TransactionQueueService] Creating synthetic item for completed transaction:", txHash)
        const newId = id || `synthetic-${Date.now()}`;
        const syntheticItem: TransactionQueueItem = {
          id: newId,
          txHash,
          description: "Completed Transaction",
          status: "success",
          progress: 100,
          startTime: Date.now() - 5000, // Assume it started 5 seconds ago
          endTime: Date.now(),
        };
        
        this.queue.push(syntheticItem);
        this.emit("transactionComplete", {...syntheticItem});
        this.emit("queueUpdated", this.queue);
        
        // Remove the synthetic item after a short delay
        setTimeout(() => {
          this.removeFromQueue(newId);
        }, 2000);
      }
      
      return
    }

    item.status = status
    if (progress !== undefined) item.progress = progress
    if (error) item.error = error
    if (txHash) item.txHash = txHash

    if (status === "success" || status === "failed") {
      item.endTime = Date.now()
      console.log("[TransactionQueueService] Transaction complete, emitting event:", id)
      this.emit("transactionComplete", {...item})
    }

    console.log("[TransactionQueueService] Queue updated, emitting event. Queue size:", this.queue.length)
    this.emit("queueUpdated", this.queue)
  }

  public getQueue(): TransactionQueueItem[] {
    return [...this.queue]
  }

  public removeFromQueue(id: string) {
    console.log("[TransactionQueueService] Removing item from queue:", id)
    this.queue = this.queue.filter((item) => item.id !== id)
    console.log("[TransactionQueueService] Queue updated, emitting event. Queue size:", this.queue.length)
    this.emit("queueUpdated", this.queue)
  }

  public clearCompletedItems() {
    console.log("[TransactionQueueService] Clearing completed items from queue")
    const originalLength = this.queue.length;
    this.queue = this.queue.filter(item => 
      item.status !== "success" && item.status !== "failed"
    )
    const removed = originalLength - this.queue.length;
    console.log(`[TransactionQueueService] Removed ${removed} completed items. Queue size: ${this.queue.length}`)
    this.emit("queueUpdated", this.queue)
  }

  public onTransactionComplete(callback: (transaction: TransactionQueueItem) => void) {
    console.log("[TransactionQueueService] Adding transactionComplete listener")
    this.on("transactionComplete", callback)
    return () => {
      console.log("[TransactionQueueService] Removing transactionComplete listener")
      this.off("transactionComplete", callback)
    }
  }

  // public getItem(id: string): TransactionQueueItem | undefined {
  //   return this.queue.find((item) => item.id === id)
  // }

  // Method to remove specific listeners for our events and optionally all events
  public removeAllListeners(event?: string | symbol): this {
    console.log(`[TransactionQueueService] Removing listeners${event ? ` for ${String(event)}` : ''}`)
    if (event) {
      super.removeAllListeners(event)
    } else {
      // Remove listeners for our specific events
      super.removeAllListeners('queueUpdated')
      super.removeAllListeners('transactionComplete')
      super.removeAllListeners()
    }
    return this
  }

  // Method to clean up all listeners when no longer needed
  public cleanup(): void {
    console.log("[TransactionQueueService] Cleaning up all listeners")
    this.removeAllListeners('queueUpdated')
    this.removeAllListeners('transactionComplete')
  }
}