import { TokenService, KernelAccountWalletWithKey } from "../index"
import { WCService } from "../services/WCService"
import { UIManager } from "./popupUIManager"
import { PXEService } from "@aztec/pxe/client/lazy"
import { TransactionQueueService } from "../services/TransactionQueueService"

export type ExtraParams =
  | ExtraSendTransactionParams
  | ExtraSimulateTxParams
  | ExtraRequestAccountsParams
  | ExtraAddTokenParams

export type ExtraRequestAccountsParams = {
  reownUri: string
  wcService: WCService
  sendWCLoadReq: () => Promise<void>
  uiManager: UIManager
}

export type ExtraAddTokenParams = {
  tokenService: TokenService
  uiManager: UIManager
}

export type ExtraSendTransactionParams = {
  account: KernelAccountWalletWithKey
  uiManager: UIManager
  pxe: PXEService
  transactionQueueService: TransactionQueueService
}

export type ExtraSimulateTxParams = {
  account: KernelAccountWalletWithKey
  pxe: PXEService
}
