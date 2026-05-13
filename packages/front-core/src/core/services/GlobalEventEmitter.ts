import { EventEmitter } from "eventemitter3"

import type { TokenTransaction } from "../../types/transactions"

export interface GlobalEvents {
  accountUpdated: (detail?: { accountId: string }) => void
  receiveWritten: (tx: TokenTransaction) => void
  transactionsUpdated: () => void
}

class GlobalEventEmitter extends EventEmitter<GlobalEvents> {
  private static instance: GlobalEventEmitter

  constructor() {
    super()
  }

  public static getInstance(): GlobalEventEmitter {
    if (!GlobalEventEmitter.instance) {
      GlobalEventEmitter.instance = new GlobalEventEmitter()
    }
    return GlobalEventEmitter.instance
  }

  public emitAccountUpdated(detail?: { accountId: string }): void {
    this.emit("accountUpdated", detail)
  }

  public onAccountUpdated(listener: (detail?: { accountId: string }) => void): void {
    this.on("accountUpdated", listener)
  }

  public offAccountUpdated(listener: (detail?: { accountId: string }) => void): void {
    this.off("accountUpdated", listener)
  }

  public emitTransactionsUpdated(): void {
    this.emit("transactionsUpdated")
  }

  public onTransactionsUpdated(listener: () => void): void {
    this.on("transactionsUpdated", listener)
  }

  public offTransactionsUpdated(listener: () => void): void {
    this.off("transactionsUpdated", listener)
  }

  public emitReceiveWritten(tx: TokenTransaction): void {
    this.emit("receiveWritten", tx)
  }

  public onReceiveWritten(listener: (tx: TokenTransaction) => void): void {
    this.on("receiveWritten", listener)
  }

  public offReceiveWritten(listener: (tx: TokenTransaction) => void): void {
    this.off("receiveWritten", listener)
  }

  public cleanup(): void {
    this.removeAllListeners()
  }
}

export const globalEventEmitter = GlobalEventEmitter.getInstance()
