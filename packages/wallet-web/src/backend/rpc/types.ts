import { KernelAccountWalletWithKey } from "../index"
import { UIManager } from "./popupUIManager"
import { PXEService } from "@aztec/pxe/client/lazy"
import { AztecNode, PXE } from "@aztec/aztec.js"

export type ExtraParams =
  | ExtraSendTransactionParams
  | ExtraSimulateTxParams
  | ExtraRequestAccountsParams
  | ExtraAddTokenParams

export type ExtraRequestAccountsParams = {
  uiManager: UIManager
}

export type ExtraAddTokenParams = {
  uiManager: UIManager
}

export type ExtraSendTransactionParams = {
  uiManager: UIManager
  pxeInitPromise: Promise<PXE>
  accountPromise: Promise<KernelAccountWalletWithKey>
}

export type ExtraSimulateTxParams = {
  account: KernelAccountWalletWithKey
  pxe: PXEService
  aztecNode: AztecNode
}
