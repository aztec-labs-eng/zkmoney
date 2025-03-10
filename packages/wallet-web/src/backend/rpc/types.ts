import { AztecNode } from "@aztec/circuit-types"
import { TokenService, KernelAccountWalletWithKey } from "../index"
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
  tokenService: TokenService
  uiManager: UIManager
}

export type ExtraSendTransactionParams = {
  aztecNode: AztecNode
  account: KernelAccountWalletWithKey
  uiManager: UIManager
}

export type ExtraSimulateTxParams = {
  account: KernelAccountWalletWithKey
}
