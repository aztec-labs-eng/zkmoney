import { TokenService, KernelAccountWalletWithKey } from "../index"
import { UIManager } from "./popupUIManager"
import { PXEService } from "@aztec/pxe/client/lazy"
import { PXE } from "@aztec/aztec.js"

export type ExtraParams =
  | ExtraSendTransactionParams
  | ExtraSimulateTxParams
  | ExtraRequestAccountsParams
  | ExtraAddTokenParams

export type ExtraRequestAccountsParams = {
  uiManager: UIManager
}

export type ExtraAddTokenParams = {
  tokenService: TokenService
  uiManager: UIManager
}

export type ExtraSendTransactionParams = {
  // account: KernelAccountWalletWithKey
  uiManager: UIManager
  // pxe: PXEService
  accountPromise: Promise<{ pxe: PXE; account: KernelAccountWalletWithKey }>
}

export type ExtraSimulateTxParams = {
  account: KernelAccountWalletWithKey
  pxe: PXEService
}
