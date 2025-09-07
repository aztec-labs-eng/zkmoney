import { ObsidionAccountWalletWithKey } from "@obsidion/sdk"
import { PXEService } from "@aztec/pxe/client/lazy"
import { PXE } from "@aztec/aztec.js"
import { UIManager } from "./UIManager"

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
  accountPromise: Promise<ObsidionAccountWalletWithKey>
}

export type ExtraSimulateTxParams = {
  account: ObsidionAccountWalletWithKey
  pxe: PXEService
}
