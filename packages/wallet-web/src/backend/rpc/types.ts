import { AccountTokenService, KernelAccountWalletWithKey } from "../index"
import { WCService } from "../services/WCService"

export type ExtraParams =
  | SendTransactionParams
  | SimulateTxParams
  | RequestAccountsParams
  | AddTokenParams

export type RequestAccountsParams = {
  reownUri: string
  wcService: WCService
}

export type AddTokenParams = {
  accountTokenService: AccountTokenService
}

export type SendTransactionParams = {
  account: KernelAccountWalletWithKey
}

export type SimulateTxParams = {
  account: KernelAccountWalletWithKey
}
