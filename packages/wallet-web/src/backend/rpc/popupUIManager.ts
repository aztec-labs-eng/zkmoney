import { TxSimulationResult } from "@aztec/stdlib/tx"
import { EventEmitter } from "events"
import { KernelAccountWalletWithKey } from "src/backend"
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
  account?: KernelAccountWalletWithKey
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
  private currentState: UIState = { component: null }
  constructor() {
    super()
  }

  async changeUI<T = boolean>(newState: UIState): Promise<T> {
    return new Promise((resolve) => {
      this.currentState = newState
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

  // async changeUIToSignTx(params: any, account: KernelAccountWalletWithKey): Promise<boolean> {
  async changeUIToSignTx(params: any): Promise<boolean> {
    console.log("changeUIToSignTx...")
    console.log("params: ", params)
    // console.log("account: ", account)
    return this.changeUI({
      component: "SignTx",
      params: {
        ...params,
        uiManager: this,
      },
      // account,
    })
  }

  // async changeUIToConfirmTx(params: any, account: KernelAccountWalletWithKey): Promise<boolean> {
  async changeUIToConfirmTx(params: any): Promise<boolean> {
    console.log("changeUIToConfirmTx...")
    console.log("params: ", params)
    // console.log("account: ", account)
    return this.changeUI({
      component: "ConfirmTx",
      params: {
        ...params,
        uiManager: this,
      },
      // account,
    })
  }

  async changeUIToConfirmAuthWit(
    params: any,
    // account: KernelAccountWalletWithKey,
  ): Promise<boolean> {
    return this.changeUI({
      component: "ConfirmAuthWit",
      params: {
        ...params,
        uiManager: this,
      },
      // account,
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
