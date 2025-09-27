import { TxSimulationResult } from "@aztec/stdlib/tx"
import { EventEmitter } from "eventemitter3"
import { ObsidionAccountWalletWithKey } from "@obsidion/sdk"

export type UIState = {
  component:
    | "ConnectWallet"
    | "ConfirmTx"
    | "SignTx"
    | "AddToken"
    | "AccountNotFound"
    | "ConfirmAuthWit"
    | null
  params?: any // TODO: type this
  account?: ObsidionAccountWalletWithKey
}

export type LoadingStatus =
  | "proving"
  | "signing"
  | "simulating"
  | "proving"
  | "sending"
  | "rejecting"
  | "registering"
  | "loading"
  | null

export class UIManager extends EventEmitter {
  private autoSendEnabled = false

  constructor() {
    super()
  }

  async changeUI<T = boolean>(newState: UIState): Promise<T> {
    return new Promise((resolve) => {
      this.emit("stateChanged", newState)

      const handleConfirm = (value?: T) => {
        this.removeListener("confirm", handleConfirm)
        this.removeListener("reject", handleReject)
        resolve(value ?? (true as T))
      }

      const handleReject = () => {
        this.removeListener("confirm", handleConfirm)
        this.removeListener("reject", handleReject)
        resolve(false as T)
      }

      this.once("confirm", handleConfirm)
      this.once("reject", handleReject)
    })
  }

  async changeUIToSignTx(params: any & { autoSend?: boolean }): Promise<boolean> {
    console.log("changeUIToSignTx...")
    console.log("params: ", params)

    // Store auto-send preference
    this.autoSendEnabled = params.autoSend || false

    return this.changeUI({
      component: "SignTx",
      params: {
        ...params,
        uiManager: this,
      },
    })
  }

  async changeUIToConfirmTx(params: any): Promise<boolean> {
    console.log("changeUIToConfirmTx...", params)
    console.log("autoSendEnabled: ", this.autoSendEnabled)

    // If auto-send is enabled, automatically confirm without showing UI
    if (this.autoSendEnabled) {
      console.log("Auto-sending transaction...")
      // Reset auto-send for next transaction
      this.autoSendEnabled = false
      return true
    }

    return this.changeUI({
      component: "ConfirmTx",
      params: {
        ...params,
        uiManager: this,
      },
    })
  }

  async changeUIToConfirmAuthWit(params: any): Promise<boolean> {
    return this.changeUI({
      component: "ConfirmAuthWit",
      params: {
        ...params,
        uiManager: this,
      },
    })
  }

  async changeUIToAddToken(params: any): Promise<boolean> {
    return this.changeUI({
      component: "AddToken",
      params: {
        ...params,
        uiManager: this,
      },
    })
  }

  async changeUIToConnectWallet(params: any): Promise<{ approved: boolean; address?: string }> {
    return this.changeUI<{ approved: boolean; address?: string }>({
      component: "ConnectWallet",
      params: {
        ...params,
        uiManager: this,
      },
    })
  }

  async updateInitializationStatus(status: "registering" | "initializing" | null) {
    this.emit("initializationStatusChanged", status)
  }

  async confirm(value?: any) {
    // If value contains autoSend, store it for later use
    if (value && typeof value === "object" && "autoSend" in value) {
      this.autoSendEnabled = value.autoSend
    }
    this.emit("confirm", value)
  }

  async reject() {
    this.emit("reject")
  }

  async updateLoadingStatus(status: LoadingStatus) {
    this.emit("loadingStatusChanged", status)
  }

  async simulationCompleted(simulatedTx: TxSimulationResult) {
    this.emit("simulationCompleted", simulatedTx)
  }

  async feesEstimated({ daFees, l2Fees }: { daFees: number; l2Fees: number }) {
    this.emit("feesEstimated", { daFees, l2Fees })
  }
}
