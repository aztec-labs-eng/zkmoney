import { AccountTokenService, KernelAccountWalletWithKey } from "../index"
import { WCService } from "../services/WCService"
import { UIManager } from "./popupUIManager"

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
  accountTokenService: AccountTokenService
  uiManager: UIManager
}

export type ExtraSendTransactionParams = {
  account: KernelAccountWalletWithKey
  uiManager: UIManager
}

export type ExtraSimulateTxParams = {
  account: KernelAccountWalletWithKey
}
