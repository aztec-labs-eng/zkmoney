import { ObsidionAccountWithSecretKey, ObsidionWallet } from "@obsidion/sdk"
import { PXE } from "@aztec/pxe/client/lazy"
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
  accountPromise: Promise<ObsidionAccountWithSecretKey>
}

export type ExtraSimulateTxParams = {
  account: ObsidionAccountWithSecretKey
  obsidionWallet: ObsidionWallet
  pxe: PXE
}
