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
      TransactionQueueService.instance = new TransactionQueueService();
    }
    return TransactionQueueService.instance;
  }

  public addToQueue(
    description: string,
    estimatedDuration?: number,
  ): string {
    const id = uuidv4()
    const item: TransactionQueueItem = {
      id,
      description,
      status: "pending",
      progress: 0,
      startTime: Date.now(),
      estimatedDuration,
    }

    this.queue.push(item)
    this.emit("queueUpdated", this.queue)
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
    if (!item) return

    item.status = status
    if (progress !== undefined) item.progress = progress
    if (error) item.error = error
    if (txHash) item.txHash = txHash

    if (status === "success" || status === "failed") {
      item.endTime = Date.now()
      this.emit("transactionComplete", {...item})
    }

    this.emit("queueUpdated", this.queue)
  }

  public getQueue(): TransactionQueueItem[] {
    return [...this.queue]
  }

  public removeFromQueue(id: string) {
    this.queue = this.queue.filter((item) => item.id !== id)
    this.emit("queueUpdated", this.queue)
  }

  public clearCompletedItems(id: string) {
    this.queue = this.queue.filter(item => item.id !== id)
    this.emit("queueUpdated", this.queue)
  }

  public onTransactionComplete(callback: (transaction: TransactionQueueItem) => void) {
    this.on("transactionComplete", callback)
    return () => {
      this.off("transactionComplete", callback)
    }
  }

  // public getItem(id: string): TransactionQueueItem | undefined {
  //   return this.queue.find((item) => item.id === id)
  // }
}