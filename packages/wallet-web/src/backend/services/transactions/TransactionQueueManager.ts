import { QueueStatus } from "@obsidion/sdk"
import { EventEmitter } from "eventemitter3"
import { TransactionType } from "src/types"
import { v4 as uuidv4 } from "uuid"

export type TransactionQueueItem = {
  id: string
  txHash?: string
  description: string
  status: QueueStatus
  progress: number
  error?: string
  startTime: number
  endTime?: number
  estimatedDuration?: number
  type?: TransactionType
}

export const IS_ANYTHING_IN_QUEUE_KEY = "obsidion_is_anything_in_queue"

const QUEUE_UPDATE_EVENT = "queueUpdated"
const TRUE = "true"
const FALSE = "false"
const TRANSACTION_COMPLETE = "transactionComplete"

export class TransactionQueueManager extends EventEmitter {
  private queue: TransactionQueueItem[] = []
  private static instance: TransactionQueueManager

  constructor() {
    super()
  }

  /**
   * Get the global singleton instance of TransactionQueueManager
   */
  public static getInstance(): TransactionQueueManager {
    if (!TransactionQueueManager.instance) {
      TransactionQueueManager.instance = new TransactionQueueManager()
    }
    return TransactionQueueManager.instance
  }

  public addToQueue(description: string, estimatedDuration?: number): string {
    const id = uuidv4()
    const item: TransactionQueueItem = {
      id,
      description,
      status: QueueStatus.PENDING,
      progress: 0,
      startTime: Date.now(),
      estimatedDuration,
    }

    this.queue.push(item)
    localStorage.setItem(IS_ANYTHING_IN_QUEUE_KEY, TRUE)
    this.emit(QUEUE_UPDATE_EVENT, this.queue)
    return id
  }

  public updateStatus(
    id: string,
    status: TransactionQueueItem["status"],
    progress?: number,
    error?: string,
    txHash?: string,
  ) {
    const item = this.queue.find((item) => item.id === id)
    if (!item) {
      return
    }

    item.status = status
    if (progress !== undefined) item.progress = progress
    if (error) item.error = error
    if (txHash) item.txHash = txHash

    if (status === QueueStatus.SUCCESS || status === QueueStatus.FAILED) {
      item.endTime = Date.now()
      this.emit("transactionComplete", { ...item })
    }

    this.emit(QUEUE_UPDATE_EVENT, this.queue)
  }

  public getQueue(): TransactionQueueItem[] {
    return [...this.queue]
  }

  public removeFromQueue(id: string) {
    this.queue = this.queue.filter((item) => item.id !== id)
    this.emit(QUEUE_UPDATE_EVENT, this.queue)
    localStorage.setItem(IS_ANYTHING_IN_QUEUE_KEY, FALSE)
  }

  public clearCompletedItems() {
    this.queue = this.queue.filter(
      (item) => item.status !== QueueStatus.SUCCESS && item.status !== QueueStatus.FAILED,
    )
    this.emit(QUEUE_UPDATE_EVENT, this.queue)
    localStorage.setItem(IS_ANYTHING_IN_QUEUE_KEY, FALSE)
  }

  public onTransactionComplete(callback: (transaction: TransactionQueueItem) => void) {
    this.on(TRANSACTION_COMPLETE, callback)
    return () => {
      this.off(TRANSACTION_COMPLETE, callback)
      localStorage.setItem(IS_ANYTHING_IN_QUEUE_KEY, FALSE)
    }
  }

  public updateDescription(id: string, description: string) {
    const item = this.queue.find((item) => item.id === id)
    if (!item) {
      return
    }

    item.description = description
    this.emit(QUEUE_UPDATE_EVENT, this.queue)
  }

  // Method to remove specific listeners for our events and optionally all events
  public removeAllListeners(event?: string | symbol): this {
    if (event) {
      super.removeAllListeners(event)
    } else {
      // Remove listeners for our specific events
      super.removeAllListeners(QUEUE_UPDATE_EVENT)
      super.removeAllListeners(TRANSACTION_COMPLETE)
      super.removeAllListeners()
    }
    return this
  }

  // Method to clean up all listeners when no longer needed
  public cleanup(): void {
    this.removeAllListeners(QUEUE_UPDATE_EVENT)
    this.removeAllListeners(TRANSACTION_COMPLETE)
  }
}
