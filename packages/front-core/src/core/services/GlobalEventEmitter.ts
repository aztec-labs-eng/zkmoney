import { EventEmitter } from "eventemitter3"

import type { TokenTransaction } from "../../types/transactions"

export interface GlobalEvents {
  incomingTransfer: (tx: TokenTransaction) => void
  /**
   * Fired once it is detected that a paylink has been claimed.
   */
  paylinkClaimed: (detail: { txHash: string }) => void
  /** Fired when a reorg demote flips a claimed paylink back to unclaimed. */
  paylinkClaimDemoted: (detail: { txHash: string }) => void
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

  public emitIncomingTransfer(tx: TokenTransaction): void {
    this.emit("incomingTransfer", tx)
  }

  public onIncomingTransfer(listener: (tx: TokenTransaction) => void): void {
    this.on("incomingTransfer", listener)
  }

  public offIncomingTransfer(listener: (tx: TokenTransaction) => void): void {
    this.off("incomingTransfer", listener)
  }

  public emitPaylinkClaimed(detail: { txHash: string }): void {
    this.emit("paylinkClaimed", detail)
  }

  public onPaylinkClaimed(listener: (detail: { txHash: string }) => void): void {
    this.on("paylinkClaimed", listener)
  }

  public offPaylinkClaimed(listener: (detail: { txHash: string }) => void): void {
    this.off("paylinkClaimed", listener)
  }

  public emitPaylinkClaimDemoted(detail: { txHash: string }): void {
    this.emit("paylinkClaimDemoted", detail)
  }

  public onPaylinkClaimDemoted(listener: (detail: { txHash: string }) => void): void {
    this.on("paylinkClaimDemoted", listener)
  }

  public offPaylinkClaimDemoted(listener: (detail: { txHash: string }) => void): void {
    this.off("paylinkClaimDemoted", listener)
  }

  public cleanup(): void {
    this.removeAllListeners()
  }
}

export const globalEventEmitter = GlobalEventEmitter.getInstance()
